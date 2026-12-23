package tunnel

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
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
				return NamedRoute{ConfigPath: path, Name: cfg.Tunnel, Hostname: host}
			}
		}
		break
	}
	return NamedRoute{}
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
