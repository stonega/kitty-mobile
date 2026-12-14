package main

import (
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
	key                          ed25519.PrivateKey
	id, name, dir, prefix, token string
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
	path, err := tokenFilePath()
	if err != nil {
		return nil, err
	}
	dir := filepath.Dir(path)
	keyPath := filepath.Join(dir, "device.key")
	seed, err := os.ReadFile(keyPath)
	if errors.Is(err, os.ErrNotExist) {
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
	scope := sha256.Sum256([]byte(token))
	return &device{
		key: key, id: hex.EncodeToString(key.Public().(ed25519.PublicKey)), name: name,
		dir: dir, prefix: fmt.Sprintf(".routes-%x-", scope[:16]), token: token,
	}, nil
}

type advertisedRoutes struct {
	Remote   string
	Local    string
	Listener string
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
	f, err := os.CreateTemp(d.dir, d.prefix)
	if err != nil {
		return nil, err
	}
	release := func() { os.Remove(f.Name()); f.Close() }
	routes := advertisedRoutes{Remote: pair.URL, Local: pair.LocalURL, Listener: addr}
	if pair.LocalURL == pair.URL {
		routes.Remote = ""
	}
	if err := json.NewEncoder(f).Encode(routes); err != nil {
		release()
		return nil, err
	}
	if err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		release()
		return nil, err
	}
	return release, nil
}

func validEndpoint(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && len(raw) <= 512 && u.Hostname() != "" && u.User == nil &&
		(u.Scheme == "http" || u.Scheme == "https") && u.Path == "" && u.RawQuery == "" && u.Fragment == ""
}

func (d *device) endpoints() []string {
	files, _ := os.ReadDir(d.dir)
	var urls []string
	for _, file := range files {
		if !strings.HasPrefix(file.Name(), d.prefix) || !file.Type().IsRegular() {
			continue
		}
		path := filepath.Join(d.dir, file.Name())
		if !sessionLockHeld(path) {
			continue
		}
		data, err := os.ReadFile(path)
		var routes advertisedRoutes
		if err != nil || json.Unmarshal(data, &routes) != nil {
			continue
		}
		for _, addr := range routes.addresses() {
			if validEndpoint(addr) && !slices.Contains(urls, addr) && len(urls) < 16 {
				urls = append(urls, addr)
			}
		}
	}
	slices.Sort(urls)
	return urls
}

func (d *device) enrich(pair pairingPayload) pairingPayload {
	if d == nil || pair.URL == "" {
		return pair
	}
	urls := d.endpoints()
	if !slices.Contains(urls, pair.URL) {
		return pair
	}
	pair.Version, pair.DeviceID, pair.Name = 2, d.id, d.name
	pair.Endpoints = nil
	for _, addr := range urls {
		if addr != pair.URL && addr != pair.LocalURL {
			pair.Endpoints = append(pair.Endpoints, addr)
		}
	}
	return pair
}

// In a short terminal, bootstrap from one address and fetch the signed list
// there. Keep the public key and the new credential even if all old URLs died.
func compactPairing(pair pairingPayload) string {
	key, err := hex.DecodeString(pair.DeviceID)
	if err != nil || len(key) != ed25519.PublicKeySize {
		return ""
	}
	token, err := hex.DecodeString(pair.Token)
	if err != nil || len(token) != 24 || hex.EncodeToString(token) != pair.Token {
		return ""
	}
	return "km2:" + base64.RawURLEncoding.EncodeToString(append(key, token...)) + ":" + pair.URL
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
	urls := d.endpoints()
	if !slices.Contains(urls, req.Origin) {
		http.Error(w, "unknown address", http.StatusNotFound)
		return
	}
	payload, _ := json.Marshal(map[string]any{"nonce": req.Nonce, "origin": req.Origin, "name": d.name, "endpoints": urls})
	sig := ed25519.Sign(d.key, payload)
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"payload": string(payload), "signature": hex.EncodeToString(sig)})
}
