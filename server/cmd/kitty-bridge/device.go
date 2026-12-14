package main

import (
	"cmp"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"golang.org/x/sys/unix"
)

// One signing identity per user configuration. Tokens can rotate independently.
type device struct {
	routeRegistry
	key             ed25519.PrivateKey
	id, name, token string
}

// Listing routes doesn't need access to the signing key.
type routeRegistry struct {
	dir, prefix, choicesPath string
}

func registryFor(token string) (routeRegistry, error) {
	path, err := tokenFilePath()
	if err != nil {
		return routeRegistry{}, err
	}
	scope := sha256.Sum256([]byte(token))
	dir := filepath.Dir(path)
	return routeRegistry{
		dir:         dir,
		prefix:      fmt.Sprintf(".routes-%x-", scope[:16]),
		choicesPath: filepath.Join(dir, fmt.Sprintf("setup-%x.json", scope[:16])),
	}, nil
}

// Publish a complete file once, even when two bridge processes first start
// simultaneously. The losing writer reads the winner's bytes.
func createOnce(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".init-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, writeErr := tmp.Write(data)
	closeErr := tmp.Close()
	if writeErr != nil {
		return writeErr
	}
	if closeErr != nil {
		return closeErr
	}
	if err := os.Link(tmp.Name(), path); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	return nil
}

func openDevice(token string) (*device, error) {
	return loadDevice(token, true)
}

func loadDevice(token string, create bool) (*device, error) {
	registry, err := registryFor(token)
	if err != nil {
		return nil, err
	}
	keyPath := filepath.Join(registry.dir, "device.key")
	seed, err := os.ReadFile(keyPath)
	if create && errors.Is(err, os.ErrNotExist) {
		buf := make([]byte, ed25519.SeedSize)
		if _, err := rand.Read(buf); err != nil {
			return nil, err
		}
		if err := createOnce(keyPath, buf); err != nil {
			return nil, err
		}
		seed, err = os.ReadFile(keyPath)
	}
	if err != nil {
		return nil, err
	}
	if len(seed) != ed25519.SeedSize {
		return nil, errors.New("invalid device.key length")
	}
	key := ed25519.NewKeyFromSeed(seed)
	name, _ := os.Hostname()
	if len(name) > 64 {
		name = ""
	}
	return &device{
		key: key, id: hex.EncodeToString(key.Public().(ed25519.PublicKey)), name: name,
		routeRegistry: registry, token: token,
	}, nil
}

type advertisedRoutes struct {
	Remote          string
	Local           string
	Listener        string
	Background      bool
	CloudflareNamed bool `json:",omitempty"`
}

func (a advertisedRoutes) addresses() []string {
	if a.Listener != "" {
		a.Local = deriveLANURL(a.Listener, getOutboundIP)
	}
	return []string{a.Remote, a.Local}
}

// Publish only addresses. File locks vanish on process exit, including a crash.
// Separate tokens never share a discovery list, even on the same computer.
func (d *device) publish(pair pairingPayload, addr string) (func(), error) {
	_, release, err := d.register(pair, addr, false)
	return release, err
}

func (d *device) register(pair pairingPayload, addr string, background bool) (string, func(), error) {
	f, err := os.CreateTemp(d.dir, d.prefix)
	if err != nil {
		return "", nil, err
	}
	release := func() { os.Remove(f.Name()); f.Close() }
	routes := advertisedRoutes{Remote: pair.URL, Local: pair.LocalURL, Listener: addr, Background: background}
	routes.CloudflareNamed = slices.Contains(pair.CloudflareNamed, pair.URL)
	if pair.LocalURL == pair.URL {
		routes.Remote = ""
	}
	if err := json.NewEncoder(f).Encode(routes); err != nil {
		release()
		return "", nil, err
	}
	if err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		release()
		return "", nil, err
	}
	return f.Name(), release, nil
}

func validEndpoint(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && len(raw) <= 512 && u.Hostname() != "" && u.User == nil &&
		(u.Scheme == "http" || u.Scheme == "https") && u.Path == "" && u.RawQuery == "" && u.Fragment == ""
}

type liveRoute struct {
	url, lock, listener string
	mode                connection
	background          bool
}

// Keep the setup shortcuts, QR primary and stored choices stable. The phone
// chooses LAN first independently of the primary used for public consent.
var connectionOrder = []connection{tailnet, namedTunnel, quickTunnel, lan}

func phonePriority(mode connection) int {
	if mode == lan {
		return -1
	}
	return routePriority(mode)
}

func routePriority(mode connection) int {
	if mode == remoteURL {
		mode = namedTunnel
	}
	return slices.Index(connectionOrder, mode)
}

func (r liveRoute) servePort() string {
	u, err := url.Parse(r.url)
	if err != nil {
		return ""
	}
	if u.Port() == "" {
		return "443"
	}
	return u.Port()
}

// Only locked records for this token belong to running bridge processes.
func (d routeRegistry) liveRoutes() (routes []liveRoute) {
	if d.dir == "" {
		return nil
	}
	files, _ := os.ReadDir(d.dir)
	seen := make(map[string]bool)
	for _, file := range files {
		if !strings.HasPrefix(file.Name(), d.prefix) || !file.Type().IsRegular() {
			continue
		}
		path := filepath.Join(d.dir, file.Name())
		if !sessionLockHeld(path) {
			continue
		}
		data, err := os.ReadFile(path)
		var record advertisedRoutes
		if err != nil || json.Unmarshal(data, &record) != nil {
			continue
		}
		addresses := record.addresses()
		if record.Background && addresses[0] == "" && addresses[1] == "" {
			// Keep a Wi-Fi bridge manageable while the network is down.
			routes = append(routes, liveRoute{lock: path, listener: record.Listener, mode: lan, background: true})
		}
		for i, addr := range addresses {
			if !validEndpoint(addr) || seen[addr] || len(routes) >= 16 {
				continue
			}
			u, _ := url.Parse(addr)
			host := strings.ToLower(u.Hostname())
			if isLoopbackHost(host) {
				continue
			}
			mode := remoteURL
			switch {
			case i == 1:
				mode = lan
			case strings.HasSuffix(host, ".trycloudflare.com"):
				mode = quickTunnel
			case strings.HasSuffix(host, ".ts.net"):
				mode = tailnet
			case record.CloudflareNamed:
				mode = namedTunnel
			}
			seen[addr] = true
			routes = append(routes, liveRoute{url: addr, lock: path, listener: record.Listener, mode: mode, background: record.Background})
		}
	}
	slices.SortFunc(routes, func(a, b liveRoute) int {
		if (a.url == "") != (b.url == "") {
			return cmp.Compare(len(b.url), len(a.url))
		}
		if a.mode != b.mode {
			return cmp.Compare(routePriority(a.mode), routePriority(b.mode))
		}
		return strings.Compare(a.url, b.url)
	})
	return routes
}

func routesForToken(token string) []liveRoute {
	if token == "" {
		return nil
	}
	registry, _ := registryFor(token)
	return registry.liveRoutes()
}

func routeSnapshot(routes []liveRoute) (urls, named []string, local string) {
	for _, route := range routes {
		if route.url != "" {
			urls = append(urls, route.url)
			if route.mode == namedTunnel {
				named = append(named, route.url)
			}
			if route.mode == lan && local == "" {
				local = route.url
			}
		}
	}
	return urls, named, local
}

func (d *device) endpoints() []string {
	urls, _, _ := routeSnapshot(d.liveRoutes())
	return urls
}

func (d *device) enrich(pair pairingPayload) pairingPayload {
	if d == nil || pair.URL == "" {
		return pair
	}
	return d.enrichFromRoutes(pair, d.liveRoutes())
}

func (d *device) enrichFromRoutes(pair pairingPayload, routes []liveRoute) pairingPayload {
	urls, named, local := routeSnapshot(routes)
	if !slices.Contains(urls, pair.URL) {
		return pair
	}
	pair.Version, pair.DeviceID, pair.Name = 2, d.id, d.name
	// The default QR can be requested from a different process than the
	// LAN worker. Include its current URL in the dedicated field as well.
	if local != pair.URL {
		pair.LocalURL = local
	}
	pair.CloudflareNamed = named
	pair.Endpoints = nil
	for _, addr := range urls {
		if addr != pair.URL && addr != pair.LocalURL {
			pair.Endpoints = append(pair.Endpoints, addr)
		}
	}
	return pair
}

// A phone may be unable to reach the first address. Carry every origin even
// in a compact QR. The separator is not valid in an HTTP origin.
func compactPairing(pair pairingPayload) string {
	key, err := hex.DecodeString(pair.DeviceID)
	if err != nil || len(key) != ed25519.PublicKeySize {
		return ""
	}
	token, err := hex.DecodeString(pair.Token)
	if err != nil || len(token) != 24 || hex.EncodeToString(token) != pair.Token {
		return ""
	}
	urls := append([]string{pair.URL}, pair.Endpoints...)
	if pair.LocalURL != "" && !slices.Contains(urls, pair.LocalURL) {
		urls = append(urls, pair.LocalURL)
	}
	// Keep a Quick Tunnel plus a LAN address within a 24-row text QR.
	if len(urls) > 1 {
		for i, origin := range urls {
			if host, ok := strings.CutPrefix(origin, "https://"); ok {
				if slug, ok := strings.CutSuffix(host, ".trycloudflare.com"); ok {
					urls[i] = "~" + slug
				}
			}
		}
	}
	return "km2:" + base64.RawURLEncoding.EncodeToString(append(key, token...)) + ":" + strings.Join(urls, "|")
}

type routeChallenge struct {
	Nonce  string `json:"nonce"`
	Origin string `json:"origin"`
	Proof  string `json:"proof"`
}

// Probing a stale URL must not give its new owner a bearer token. A proof is
// bound to one URL and nonce. The phone pins the Ed25519 key from the QR.
func (d *device) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req routeChallenge
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&req) != nil || len(req.Nonce) != 64 || !validEndpoint(req.Origin) {
		http.Error(w, "invalid challenge", http.StatusBadRequest)
		return
	}
	proof, err := hex.DecodeString(req.Proof)
	mac := hmac.New(sha256.New, []byte(d.token))
	fmt.Fprintf(mac, "kitty-routes-v2\n%s\n%s", req.Nonce, req.Origin)
	if err != nil || !hmac.Equal(mac.Sum(nil), proof) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	urls, named, _ := routeSnapshot(d.liveRoutes())
	if !slices.Contains(urls, req.Origin) {
		http.Error(w, "unknown address", http.StatusNotFound)
		return
	}
	snapshot := map[string]any{"nonce": req.Nonce, "origin": req.Origin, "name": d.name, "endpoints": urls}
	if len(named) > 0 {
		snapshot["cloudflare_named"] = named
	}
	payload, _ := json.Marshal(snapshot)
	sig := ed25519.Sign(d.key, payload)
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"payload": string(payload), "signature": hex.EncodeToString(sig)})
}
