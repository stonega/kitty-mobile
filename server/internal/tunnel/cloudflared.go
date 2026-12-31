package tunnel

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	mathrand "math/rand/v2"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"go.yaml.in/yaml/v3"
)

var (
	tryCloudflareURLRe        = regexp.MustCompile(`https://[a-zA-Z0-9-]+\.trycloudflare\.com`)
	quickTunnelStartupTimeout = 45 * time.Second
	errQuickTunnelTimeout     = errors.New("timed out waiting for cloudflared quick tunnel URL")
	ErrCloudflaredDNSExists   = errors.New("a DNS record for this hostname already exists")
	proxyEnvVars              = []string{
		"HTTP_PROXY", "HTTPS_PROXY",
		"http_proxy", "https_proxy",
		"ALL_PROXY", "all_proxy",
	}
)

// Tunnel represents a running tunnel subprocess.
type Tunnel struct {
	URL string

	cmd      *exec.Cmd
	cancel   context.CancelFunc
	done     chan struct{}
	stopOnce sync.Once
}

// Done closes when the tunnel subprocess exits.
func (t *Tunnel) Done() <-chan struct{} {
	return t.done
}

// Stop terminates the tunnel process and waits for it to exit.
func (t *Tunnel) Stop() error {
	if t == nil {
		return nil
	}
	t.stopOnce.Do(func() {
		if t.cancel != nil {
			t.cancel()
		}
		if t.done != nil {
			<-t.done
		}
	})
	return nil
}

// ExtractTryCloudflareURL extracts a trycloudflare.com HTTPS URL from a log line.
// It returns an empty string if no matching URL is present.
func ExtractTryCloudflareURL(line string) string {
	return tryCloudflareURLRe.FindString(line)
}

// FindCloudflared locates the cloudflared binary in PATH or ~/.local/bin/cloudflared.
func FindCloudflared() (string, error) {
	if p, err := exec.LookPath("cloudflared"); err == nil {
		return p, nil
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		candidate := filepath.Join(home, ".local", "bin", "cloudflared")
		if info, statErr := os.Stat(candidate); statErr == nil && !info.IsDir() && info.Mode()&0o111 != 0 {
			return candidate, nil
		}
	}
	return "", errors.New("cloudflared binary not found in PATH or ~/.local/bin/cloudflared")
}

type cloudflaredConfig struct {
	Tunnel          string
	CredentialsFile string `yaml:"credentials-file"`
	Ingress         []struct {
		Hostname string
		Path     string
		Service  string
	}
}

func readCloudflaredConfig(path string) (cloudflaredConfig, error) {
	if strings.HasPrefix(path, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return cloudflaredConfig{}, err
		}
		path = filepath.Join(home, path[2:])
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return cloudflaredConfig{}, err
	}
	var cfg cloudflaredConfig
	err = yaml.Unmarshal(data, &cfg)
	return cfg, err
}

// DetectCloudflaredConfig preserves the first-hostname behavior of -tunnel.
func DetectCloudflaredConfig(path string) (tunnelRef string, hostname string, ok bool) {
	cfg, err := readCloudflaredConfig(strings.TrimSpace(path))
	if err == nil && cfg.Tunnel != "" {
		for _, rule := range cfg.Ingress {
			if rule.Hostname != "" {
				return cfg.Tunnel, rule.Hostname, true
			}
		}
	}
	return "", "", false
}

// NamedRoute pins the picker to the same config file and hostname the user reviewed.
type NamedRoute struct {
	ConfigPath string
	Name       string
	Hostname   string
}

// Check the file explicitly referenced by this config without reading secrets.
// When no path is configured, cloudflared locates its own credentials.
func (r NamedRoute) CheckCredentials() error {
	cfg, err := readCloudflaredConfig(r.ConfigPath)
	if err != nil || cfg.CredentialsFile == "" {
		return err
	}
	path := cfg.CredentialsFile
	if strings.HasPrefix(path, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return err
		}
		path = filepath.Join(home, path[2:])
	}
	if info, err := os.Stat(path); err != nil || !info.Mode().IsRegular() {
		return errors.New("check credentials-file in the Cloudflare tunnel config")
	}
	return nil
}

var hostnamePattern = regexp.MustCompile(`^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$`)

// ValidHostname excludes wildcards and paths from phone pairing routes.
func ValidHostname(host string) bool {
	return len(host) <= 253 && hostnamePattern.MatchString(host)
}

// FindNamedRoute selects a concrete hostname pointing at the bridge's HTTP
// listener. An unrelated first ingress must never receive a phone's token.
func FindNamedRoute(port string) NamedRoute {
	home, err := os.UserHomeDir()
	if err != nil {
		return NamedRoute{}
	}
	for _, file := range []string{"config.yml", "config.yaml"} {
		path := filepath.Join(home, ".cloudflared", file)
		cfg, err := readCloudflaredConfig(path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil || cfg.Tunnel == "" || strings.HasPrefix(cfg.Tunnel, "-") {
			break
		}
		route, _ := cfg.namedRoute(path, port)
		return route
	}
	return NamedRoute{}
}

func (cfg cloudflaredConfig) namedRoute(path, port string) (NamedRoute, int) {
	for i, rule := range cfg.Ingress {
		host := strings.ToLower(rule.Hostname)
		origin := strings.TrimSuffix(rule.Service, "/")
		if rule.Path != "" || !ValidHostname(host) ||
			(origin != "http://127.0.0.1:"+port && origin != "http://localhost:"+port) {
			continue
		}
		// Cloudflared uses the first match. Avoid ambiguous path or wildcard routes.
		shadowed := false
		for _, prior := range cfg.Ingress[:i] {
			h := strings.ToLower(prior.Hostname)
			if h == "" || h == "*" || h == host || (strings.HasPrefix(h, "*.") && strings.HasSuffix(host, h[1:])) {
				shadowed = true
				break
			}
		}
		if !shadowed {
			return NamedRoute{ConfigPath: path, Name: cfg.Tunnel, Hostname: host}, i
		}
	}
	return NamedRoute{}, -1
}

func isProxyEnvKey(key string) bool {
	for _, k := range proxyEnvVars {
		if key == k {
			return true
		}
	}
	return false
}

func hasProxyEnv(environ []string) bool {
	for _, kv := range environ {
		k, v, ok := strings.Cut(kv, "=")
		if ok && isProxyEnvKey(k) && strings.TrimSpace(v) != "" {
			return true
		}
	}
	return false
}

func stripProxyEnv(environ []string) []string {
	out := make([]string, 0, len(environ))
	for _, kv := range environ {
		k, _, ok := strings.Cut(kv, "=")
		if ok && isProxyEnvKey(k) {
			continue
		}
		out = append(out, kv)
	}
	return out
}

func isRateLimitError(err error) bool {
	return err != nil && strings.Contains(err.Error(), "429")
}

func isTimeoutError(err error) bool {
	return errors.Is(err, errQuickTunnelTimeout)
}

// StartQuickTunnel launches an ephemeral Cloudflare Quick Tunnel pointing to
// http://127.0.0.1:<localPort> and waits up to 45 seconds for the live
// trycloudflare.com URL to appear in cloudflared output. If cloudflared fails
// with HTTP 429 or times out while proxy environment variables are set, it
// retries once with proxy environment variables stripped.
func StartQuickTunnel(ctx context.Context, localPort string) (*Tunnel, error) {
	localPort = strings.TrimSpace(localPort)
	if localPort == "" {
		return nil, errors.New("local port is required")
	}

	bin, err := FindCloudflared()
	if err != nil {
		return nil, err
	}

	tun, err := startQuickTunnelOnce(ctx, bin, localPort, nil)
	if err != nil && ctx.Err() == nil && hasProxyEnv(os.Environ()) {
		if isRateLimitError(err) {
			log.Printf("cloudflared quick tunnel failed with 429 while proxy env is set; retrying once without proxy env vars")
			return startQuickTunnelOnce(ctx, bin, localPort, stripProxyEnv(os.Environ()))
		}
		if isTimeoutError(err) {
			log.Printf("cloudflared quick tunnel timed out while proxy env is set; retrying once without proxy env vars")
			return startQuickTunnelOnce(ctx, bin, localPort, stripProxyEnv(os.Environ()))
		}
	}
	return tun, err
}

func startQuickTunnelOnce(ctx context.Context, bin, localPort string, env []string) (*Tunnel, error) {
	runCtx, cancel := context.WithCancel(ctx)
	targetURL := fmt.Sprintf("http://127.0.0.1:%s", localPort)
	// A Quick Tunnel must never reuse a named tunnel's ingress or credentials.
	// Prefer HTTP/2 over QUIC so slow or UDP-unfriendly networks do not stall on UDP fallback.
	cmd := exec.CommandContext(runCtx, bin, "tunnel", "--config", os.DevNull, "--protocol", "http2", "--url", targetURL, "--no-autoupdate")
	if env == nil {
		env = os.Environ()
	}
	for _, entry := range env {
		if !strings.HasPrefix(entry, "TUNNEL_") {
			cmd.Env = append(cmd.Env, entry)
		}
	}
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return cmd.Process.Signal(syscall.SIGTERM)
	}
	cmd.WaitDelay = 3 * time.Second

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		return nil, fmt.Errorf("cloudflared stdout pipe: %w", err)
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		cancel()
		return nil, fmt.Errorf("cloudflared stderr pipe: %w", err)
	}

	if err := cmd.Start(); err != nil {
		cancel()
		return nil, fmt.Errorf("start cloudflared: %w", err)
	}

	urlCh := make(chan string, 1)
	var urlOnce sync.Once

	var logMu sync.Mutex
	var recentLogs []string
	recordLine := func(line string) {
		line = strings.TrimSpace(line)
		if line == "" {
			return
		}
		logMu.Lock()
		defer logMu.Unlock()
		recentLogs = append(recentLogs, line)
		if len(recentLogs) > 10 {
			recentLogs = recentLogs[len(recentLogs)-10:]
		}
	}
	getRecentLogs := func() string {
		logMu.Lock()
		defer logMu.Unlock()
		return strings.Join(recentLogs, "\n")
	}

	var readWG sync.WaitGroup
	scanPipe := func(r io.Reader) {
		defer readWG.Done()
		sc := bufio.NewScanner(r)
		// Allow long log lines up to 256 KiB.
		sc.Buffer(make([]byte, 0, 64*1024), 256*1024)
		for sc.Scan() {
			line := sc.Text()
			recordLine(line)
			if u := ExtractTryCloudflareURL(line); u != "" {
				urlOnce.Do(func() {
					urlCh <- u
				})
			}
		}
	}

	readWG.Add(2)
	go scanPipe(stdout)
	go scanPipe(stderr)

	done := make(chan struct{})
	exitErrCh := make(chan error, 1)
	go func() {
		readWG.Wait()
		exitErrCh <- cmd.Wait()
		close(done)
	}()

	timer := time.NewTimer(quickTunnelStartupTimeout)
	defer timer.Stop()

	select {
	case u := <-urlCh:
		return &Tunnel{
			URL:    u,
			cmd:    cmd,
			cancel: cancel,
			done:   done,
		}, nil
	case waitErr := <-exitErrCh:
		cancel()
		<-done
		detail := getRecentLogs()
		if detail != "" {
			return nil, fmt.Errorf("cloudflared exited before publishing tunnel URL (%v): %s", waitErr, detail)
		}
		return nil, fmt.Errorf("cloudflared exited before publishing tunnel URL: %w", waitErr)
	case <-timer.C:
		cancel()
		<-done
		detail := getRecentLogs()
		if detail != "" {
			return nil, fmt.Errorf("%w after %s: %s", errQuickTunnelTimeout, quickTunnelStartupTimeout, detail)
		}
		return nil, fmt.Errorf("%w after %s", errQuickTunnelTimeout, quickTunnelStartupTimeout)
	case <-ctx.Done():
		cancel()
		<-done
		return nil, ctx.Err()
	}
}

// StartNamedTunnel launches a pre-configured named Cloudflare Tunnel via
// `cloudflared tunnel --no-autoupdate run <name>`.
func StartNamedTunnel(ctx context.Context, name string) (*Tunnel, error) {
	return startNamedTunnel(ctx, name, "")
}

func (r NamedRoute) Start(ctx context.Context) (*Tunnel, error) {
	return startNamedTunnel(ctx, r.Name, r.ConfigPath)
}

func startNamedTunnel(ctx context.Context, name, configPath string) (*Tunnel, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, errors.New("tunnel name is required")
	}

	bin, err := FindCloudflared()
	if err != nil {
		return nil, err
	}

	runCtx, cancel := context.WithCancel(ctx)
	args := []string{"tunnel"}
	if configPath != "" {
		args = append(args, "--config", configPath)
	}
	cmd := exec.CommandContext(runCtx, bin, append(args, "--no-autoupdate", "run", name)...)
	cmd.Stdout = io.Discard
	cmd.Stderr = io.Discard
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return cmd.Process.Signal(syscall.SIGTERM)
	}
	cmd.WaitDelay = 3 * time.Second

	if err := cmd.Start(); err != nil {
		cancel()
		return nil, fmt.Errorf("start cloudflared named tunnel %q: %w", name, err)
	}

	done := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(done)
	}()

	return &Tunnel{
		cmd:    cmd,
		cancel: cancel,
		done:   done,
	}, nil
}

var cloudflaredUUIDRe = regexp.MustCompile(`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`)

// CloudflaredTunnel describes a locally available Cloudflare named tunnel.
type CloudflaredTunnel struct {
	ID              string
	Name            string
	CredentialsPath string
}

// CloudflaredDir returns ~/.cloudflared.
func CloudflaredDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".cloudflared"), nil
}

// HasCloudflaredCert reports whether cloudflared tunnel login has created cert.pem.
func HasCloudflaredCert() bool {
	dir, err := CloudflaredDir()
	if err != nil {
		return false
	}
	info, err := os.Stat(filepath.Join(dir, "cert.pem"))
	return err == nil && info.Mode().IsRegular()
}

// LocalCloudflaredTunnels discovers local <uuid>.json tunnel credential files in
// ~/.cloudflared and enriches them with tunnel names when cloudflared is signed in.
func LocalCloudflaredTunnels() []CloudflaredTunnel {
	dir, err := CloudflaredDir()
	if err != nil {
		return nil
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var tunnels []CloudflaredTunnel
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		id := strings.TrimSuffix(entry.Name(), ".json")
		if cloudflaredUUIDRe.FindString(id) != id {
			continue
		}
		full := filepath.Join(dir, entry.Name())
		info, err := os.Stat(full)
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		tunnels = append(tunnels, CloudflaredTunnel{
			ID:              id,
			CredentialsPath: full,
		})
	}
	if len(tunnels) == 0 {
		return nil
	}
	sort.Slice(tunnels, func(i, j int) bool {
		return tunnels[i].ID < tunnels[j].ID
	})
	if HasCloudflaredCert() {
		names := listCloudflaredTunnelNames()
		for i := range tunnels {
			if name := names[tunnels[i].ID]; name != "" {
				tunnels[i].Name = name
			}
		}
	}
	return tunnels
}

func listCloudflaredTunnelNames() map[string]string {
	bin, err := FindCloudflared()
	if err != nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, bin, "tunnel", "--no-autoupdate", "list", "--output", "json").Output()
	if err != nil {
		return nil
	}
	var items []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	if err := json.Unmarshal(out, &items); err != nil {
		return nil
	}
	names := make(map[string]string, len(items))
	for _, item := range items {
		if item.ID != "" && item.Name != "" {
			names[strings.ToLower(item.ID)] = item.Name
		}
	}
	return names
}

// LoginCloudflared runs `cloudflared tunnel login` so the user can authorize a domain in the browser.
func LoginCloudflared(out io.Writer) error {
	bin, err := FindCloudflared()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "tunnel", "--no-autoupdate", "login")
	cmd.Stdout = out
	cmd.Stderr = out
	return cmd.Run()
}

// DefaultTunnelName picks a cat breed once per creation prompt.
func DefaultTunnelName() string {
	breeds := [...]string{
		"abyssinian", "bengal", "birman", "bombay", "burmese", "chartreux", "korat", "maine-coon",
		"manx", "persian", "ragdoll", "siamese", "siberian", "somali", "sphynx", "tonkinese",
	}
	return "kitte-" + breeds[mathrand.IntN(len(breeds))]
}

// CreateCloudflaredTunnel runs `cloudflared tunnel create` and returns the new tunnel's UUID and credentials path.
// If the base name already exists in Cloudflare, it retries once with a unique suffix.
func CreateCloudflaredTunnel(baseName string, out io.Writer) (CloudflaredTunnel, error) {
	bin, err := FindCloudflared()
	if err != nil {
		return CloudflaredTunnel{}, err
	}
	dir, err := CloudflaredDir()
	if err != nil {
		return CloudflaredTunnel{}, err
	}
	name := strings.TrimSpace(baseName)
	if name == "" {
		name = DefaultTunnelName()
	}
	before := make(map[string]bool)
	for _, t := range LocalCloudflaredTunnels() {
		before[t.ID] = true
	}

	runCreate := func(tunnelName string) (string, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		var buf bytes.Buffer
		cmd := exec.CommandContext(ctx, bin, "tunnel", "--no-autoupdate", "create", tunnelName)
		cmd.Stdout = io.MultiWriter(out, &buf)
		cmd.Stderr = io.MultiWriter(out, &buf)
		err := cmd.Run()
		return buf.String(), err
	}

	output, err := runCreate(name)
	if err != nil && strings.Contains(strings.ToLower(output), "already exists") {
		name = uniqueTunnelName(name)
		output, err = runCreate(name)
	}
	if err != nil {
		return CloudflaredTunnel{}, fmt.Errorf("cloudflared tunnel create: %w", err)
	}

	id := cloudflaredUUIDRe.FindString(strings.ToLower(output))
	if id == "" {
		for _, t := range LocalCloudflaredTunnels() {
			if !before[t.ID] {
				id = t.ID
				break
			}
		}
	}
	if id == "" {
		return CloudflaredTunnel{}, errors.New("could not determine the new tunnel UUID")
	}
	cred := filepath.Join(dir, id+".json")
	if info, statErr := os.Stat(cred); statErr != nil || !info.Mode().IsRegular() {
		return CloudflaredTunnel{}, fmt.Errorf("missing tunnel credentials file %s", cred)
	}
	return CloudflaredTunnel{ID: id, Name: name, CredentialsPath: cred}, nil
}

func uniqueTunnelName(base string) string {
	var b [2]byte
	_, _ = rand.Read(b[:])
	return fmt.Sprintf("%s-%s", base, hex.EncodeToString(b[:]))
}

// RouteCloudflaredDNS creates the CNAME DNS record pointing hostname at tunnelID.
func RouteCloudflaredDNS(tunnelID, hostname string, out io.Writer) error {
	return routeCloudflaredDNS(tunnelID, hostname, false, out)
}

// RouteCloudflaredDNSOverwrite creates or replaces the CNAME DNS record using --overwrite-dns.
func RouteCloudflaredDNSOverwrite(tunnelID, hostname string, out io.Writer) error {
	return routeCloudflaredDNS(tunnelID, hostname, true, out)
}

func routeCloudflaredDNS(tunnelID, hostname string, overwrite bool, out io.Writer) error {
	bin, err := FindCloudflared()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	args := []string{"tunnel", "--no-autoupdate", "route", "dns"}
	if overwrite {
		args = append(args, "--overwrite-dns")
	}
	args = append(args, tunnelID, hostname)
	var buf bytes.Buffer
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Stdout = io.MultiWriter(out, &buf)
	cmd.Stderr = io.MultiWriter(out, &buf)
	if err := cmd.Run(); err != nil {
		if !overwrite && strings.Contains(strings.ToLower(buf.String()), "already exists") {
			return fmt.Errorf("%w: %v", ErrCloudflaredDNSExists, err)
		}
		return err
	}
	return nil
}

var cloudflaredDownloadBaseURL = "https://github.com/cloudflare/cloudflared/releases/latest/download"

func cloudflaredAssetName(goos, goarch string) (string, bool, error) {
	switch goos {
	case "linux":
		switch goarch {
		case "amd64", "arm64":
			return "cloudflared-linux-" + goarch, false, nil
		}
	case "darwin":
		switch goarch {
		case "amd64", "arm64":
			return "cloudflared-darwin-" + goarch + ".tgz", true, nil
		}
	}
	return "", false, fmt.Errorf("unsupported platform %s/%s for automatic cloudflared install", goos, goarch)
}

// InstallCloudflared downloads the official cloudflared binary for this platform
// into ~/.local/bin/cloudflared on demand.
func InstallCloudflared(ctx context.Context, out io.Writer) (string, error) {
	return installCloudflaredFor(ctx, runtime.GOOS, runtime.GOARCH, out)
}

func installCloudflaredFor(ctx context.Context, goos, goarch string, out io.Writer) (string, error) {
	if existing, err := FindCloudflared(); err == nil {
		return existing, nil
	}
	asset, isTarGz, err := cloudflaredAssetName(goos, goarch)
	if err != nil {
		return "", err
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return "", errors.New("could not determine home directory")
	}
	installDir := filepath.Join(home, ".local", "bin")
	if err := os.MkdirAll(installDir, 0o755); err != nil {
		return "", err
	}
	target := filepath.Join(installDir, "cloudflared")

	dlCtx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	url := strings.TrimRight(cloudflaredDownloadBaseURL, "/") + "/" + asset
	if out != nil {
		fmt.Fprintf(out, "Downloading %s...\n", asset)
	}
	req, err := http.NewRequestWithContext(dlCtx, http.MethodGet, url, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "kitty-bridge")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("download %s: %w", asset, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("download %s: HTTP %d", asset, resp.StatusCode)
	}

	tmp, err := os.CreateTemp(installDir, ".cloudflared-*")
	if err != nil {
		return "", err
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)

	const maxBinarySize = 256 << 20
	var written int64
	if isTarGz {
		written, err = extractCloudflaredTarGz(io.LimitReader(resp.Body, maxBinarySize), tmp, maxBinarySize)
	} else {
		written, err = io.Copy(tmp, io.LimitReader(resp.Body, maxBinarySize))
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return "", fmt.Errorf("install %s: %w", asset, err)
	}
	if written == 0 {
		return "", fmt.Errorf("downloaded %s is empty", asset)
	}
	if err := os.Chmod(tmpPath, 0o755); err != nil {
		return "", err
	}
	if err := os.Rename(tmpPath, target); err != nil {
		return "", err
	}
	if out != nil {
		fmt.Fprintf(out, "Installed cloudflared to %s\n", target)
	}
	return target, nil
}

func extractCloudflaredTarGz(r io.Reader, dst io.Writer, maxSize int64) (int64, error) {
	gz, err := gzip.NewReader(r)
	if err != nil {
		return 0, err
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return 0, err
		}
		if hdr.Typeflag != tar.TypeReg {
			continue
		}
		if filepath.Base(hdr.Name) == "cloudflared" {
			return io.Copy(dst, io.LimitReader(tr, maxSize))
		}
	}
	return 0, errors.New("cloudflared binary not found in archive")
}
