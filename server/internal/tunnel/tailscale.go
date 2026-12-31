package tunnel

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

var tailscaleHostname = regexp.MustCompile(`^([a-zA-Z0-9-]+\.)+ts\.net$`)

var (
	ErrTailscaleDisconnected = errors.New("Tailscale is not connected")
	ErrTailscaleNoDNS        = errors.New("no Tailscale DNS name found")
	ErrTailscalePortBusy     = errors.New("Tailscale Serve port already in use")
	ErrTailscalePermission   = errors.New("Tailscale permission required")
)

// TailscaleStatus summarizes local Tailscale or self-hosted Headscale readiness.
type TailscaleStatus struct {
	Installed     bool
	Connected     bool
	SelfHosted    bool
	DirectIP      string // Non-empty when serving directly over the WireGuard 100.64.0.0/10 IP (e.g. Headscale without HTTPS certs)
	BackendState  string
	Hostname      string
	URL           string
	SuggestedPort string
	Err           error
}

// IsTailscaleIP reports whether host is an IPv4 address in RFC 6598 (100.64.0.0/10),
// used by Tailscale and Headscale WireGuard interfaces.
func IsTailscaleIP(host string) bool {
	ip := net.ParseIP(strings.TrimSpace(host))
	if ip == nil {
		return false
	}
	ip4 := ip.To4()
	return ip4 != nil && ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127
}

// ValidLoginServer validates a self-hosted Headscale control server URL.
func ValidLoginServer(raw string) bool {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 512 || strings.HasPrefix(raw, "-") {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil {
		return false
	}
	return u.RawQuery == "" && u.Fragment == ""
}

// FindTailscale locates the CLI without starting the app or logging in.
func FindTailscale() (string, error) {
	bin, err := exec.LookPath("tailscale")
	if err != nil && runtime.GOOS == "darwin" {
		bin, err = exec.LookPath("/Applications/Tailscale.app/Contents/MacOS/Tailscale")
	}
	if err != nil {
		return "", errors.New("install Tailscale and make its CLI available (https://tailscale.com/download)")
	}

	return bin, nil
}

// StartTailscale runs a foreground Serve session. Only this session disappears
// on exit, leaving unrelated Serve and Funnel configuration alone.
func StartTailscale(ctx context.Context, port, localPort string, progress io.Writer) (*Tunnel, error) {
	bin, err := FindTailscale()
	if err != nil {
		return nil, err
	}
	checkCtx, cancelCheck := context.WithTimeout(ctx, 10*time.Second)
	defer cancelCheck()
	endpoint, err := tailscaleEndpoint(checkCtx, bin, port, progress)
	if err != nil {
		return nil, err
	}
	return runServe(ctx, bin, port, localPort, endpoint, 3*time.Minute, progress)
}

// CheckTailscale checks login and DNS/IP readiness without starting Serve.
// A running bridge already owns its port, so only check a new port for conflicts.
func CheckTailscale(port string, running bool) error {
	st := InspectTailscale(port)
	if running && st.Connected && (st.Hostname != "" || st.DirectIP != "") &&
		(st.Err == nil || errors.Is(st.Err, ErrTailscalePortBusy)) {
		return nil
	}
	return st.Err
}

// ConnectTailscale is only called when the user selects the sign-in action.
func ConnectTailscale(out io.Writer) error {
	return ConnectTailscaleWithServer("", out)
}

var tailscaleInstallScriptURL = "https://tailscale.com/install.sh"

// InstallTailscaleLinux runs Tailscale's official Linux installer script
// (`curl -fsSL https://tailscale.com/install.sh | sh`) with interactive stdin
// attached so sudo can prompt when needed.
func InstallTailscaleLinux(ctx context.Context, in io.Reader, out io.Writer) error {
	if runtime.GOOS != "linux" {
		return errors.New("automatic Tailscale install is only supported on Linux; download from https://tailscale.com/download")
	}
	scriptCmd := "curl -fsSL " + tailscaleInstallScriptURL + " | sh"
	if _, err := exec.LookPath("curl"); err != nil {
		if _, werr := exec.LookPath("wget"); werr == nil {
			scriptCmd = "wget -qO- " + tailscaleInstallScriptURL + " | sh"
		} else {
			return errors.New("curl or wget is required to run the Tailscale installer")
		}
	}
	installCtx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(installCtx, "sh", "-c", scriptCmd)
	cmd.Stdin = in
	cmd.Stdout = out
	cmd.Stderr = out
	return cmd.Run()
}

// ConnectTailscaleWithServer connects Tailscale to the default control server
// or a self-hosted Headscale --login-server URL.
func ConnectTailscaleWithServer(loginServer string, out io.Writer) error {
	return signInTailscale("up", loginServer, out)
}

// LoginTailscale prompts for a new account even when a profile is already active.
func LoginTailscale(loginServer string, out io.Writer) error {
	return signInTailscale("login", loginServer, out)
}

func signInTailscale(command, loginServer string, out io.Writer) error {
	bin, err := FindTailscale()
	if err != nil {
		return err
	}
	args := []string{command}
	if server := strings.TrimSpace(loginServer); server != "" {
		if !ValidLoginServer(server) {
			return errors.New("invalid Headscale server URL (expected https://...)")
		}
		args = append(args, "--login-server="+server)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	var stderr bytes.Buffer
	cmd := tailscaleCommand(ctx, bin, io.MultiWriter(out, &stderr), args...)
	cmd.Stdout = out
	if err := cmd.Run(); err != nil {
		if isTailscalePermError(stderr.String()) {
			return fmt.Errorf("%w: %v", ErrTailscalePermission, err)
		}
		return err
	}
	return nil
}

type tailscaleJSONStatus struct {
	BackendState string
	CertDomains  []string
	Self         struct {
		DNSName      string
		TailscaleIPs []string
	}
}

func containsFold(list []string, target string) bool {
	for _, item := range list {
		if strings.EqualFold(strings.TrimSuffix(item, "."), target) {
			return true
		}
	}
	return false
}

func firstTailscaleIPv4(ips []string) string {
	for _, raw := range ips {
		ip := strings.TrimSpace(raw)
		if IsTailscaleIP(ip) {
			return ip
		}
	}
	return ""
}

// InspectTailscale probes local Tailscale or self-hosted Headscale state, DNS
// hostname, WireGuard IP, and Serve port availability without starting Serve.
func InspectTailscale(port string) TailscaleStatus {
	bin, err := FindTailscale()
	if err != nil {
		return TailscaleStatus{Err: err}
	}
	st := TailscaleStatus{Installed: true}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	var status tailscaleJSONStatus
	if err := tailscaleJSON(ctx, bin, io.Discard, &status, "status", "--json", "--peers=false"); err != nil {
		st.Err = err
		return st
	}
	st.BackendState = status.BackendState
	if status.BackendState != "Running" {
		st.Err = fmt.Errorf("%w (%s). Sign in on both devices and connect to the same tailnet", ErrTailscaleDisconnected, status.BackendState)
		return st
	}
	st.Connected = true
	host := strings.TrimSuffix(status.Self.DNSName, ".")
	isOfficial := tailscaleHostname.MatchString(host)
	hasCertDomain := ValidHostname(host) && containsFold(status.CertDomains, host)
	directIP := firstTailscaleIPv4(status.Self.TailscaleIPs)

	if isOfficial || hasCertDomain {
		st.SelfHosted = !isOfficial
		st.Hostname = host
		st.URL = formatTailscaleURL(host, port)
		busy, err := tailscaleServePorts(ctx, bin, io.Discard)
		if err != nil {
			st.Err = err
			return st
		}
		if busy[port] {
			st.SuggestedPort = nextFreePort(port, busy)
			st.Err = fmt.Errorf("%w (%s). Check 'tailscale serve status' and choose another port", ErrTailscalePortBusy, port)
			return st
		}
		return st
	}

	// Self-hosted Headscale without Serve HTTPS certs: listen directly on the
	// WireGuard-encrypted tailnet IP (100.64.0.0/10).
	if directIP != "" {
		st.SelfHosted = true
		st.DirectIP = directIP
		if ValidHostname(host) {
			st.Hostname = host
		}
		if port == "" {
			port = "8787"
		}
		st.URL = "http://" + net.JoinHostPort(directIP, port)
		return st
	}

	st.Err = fmt.Errorf("%w. Check MagicDNS and HTTPS in your tailnet", ErrTailscaleNoDNS)
	return st
}

func formatTailscaleURL(host, port string) string {
	if host == "" {
		return ""
	}
	if port != "" && port != "443" {
		return "https://" + net.JoinHostPort(host, port)
	}
	return "https://" + host
}

func isTailscalePermError(text string) bool {
	lower := strings.ToLower(text)
	return strings.Contains(lower, "access denied") || strings.Contains(lower, "operator") || strings.Contains(lower, "permission denied")
}

func nextFreePort(port string, busy map[string]bool) string {
	start, err := strconv.Atoi(port)
	if err != nil || start <= 0 || start >= 65535 {
		start = 8787
	}
	for p := start + 1; p <= 65535; p++ {
		s := strconv.Itoa(p)
		if !busy[s] {
			return s
		}
	}
	return ""
}

func tailscaleHost(ctx context.Context, bin string, progress io.Writer) (string, error) {
	var status tailscaleJSONStatus
	if err := tailscaleJSON(ctx, bin, progress, &status, "status", "--json", "--peers=false"); err != nil {
		return "", err
	}
	if status.BackendState != "Running" {
		return "", fmt.Errorf("%w (%s). Sign in on both devices and connect to the same tailnet", ErrTailscaleDisconnected, status.BackendState)
	}
	host := strings.TrimSuffix(status.Self.DNSName, ".")
	if !tailscaleHostname.MatchString(host) && !(ValidHostname(host) && containsFold(status.CertDomains, host)) {
		return "", fmt.Errorf("%w. Check MagicDNS and HTTPS in your tailnet", ErrTailscaleNoDNS)
	}
	return host, nil
}

func tailscaleServePorts(ctx context.Context, bin string, progress io.Writer) (map[string]bool, error) {
	// A node can already have both persistent and foreground port mappings.
	type serveConfig struct {
		TCP        map[string]json.RawMessage
		Foreground map[string]serveConfig
	}
	var config serveConfig
	if err := tailscaleJSON(ctx, bin, progress, &config, "serve", "status", "--json"); err != nil {
		return nil, err
	}
	busy := make(map[string]bool, len(config.TCP))
	for p := range config.TCP {
		busy[p] = true
	}
	for _, session := range config.Foreground {
		for p := range session.TCP {
			busy[p] = true
		}
	}
	return busy, nil
}

func tailscaleEndpoint(ctx context.Context, bin, port string, progress io.Writer) (string, error) {
	host, err := tailscaleHost(ctx, bin, progress)
	if err != nil {
		return "", err
	}
	busy, err := tailscaleServePorts(ctx, bin, progress)
	if err != nil {
		return "", err
	}
	if busy[port] {
		return "", fmt.Errorf("%w: Tailscale Serve or Funnel already uses port %s. Check 'tailscale serve status' and choose another -addr 127.0.0.1:PORT", ErrTailscalePortBusy, port)
	}
	return formatTailscaleURL(host, port), nil
}

func tailscaleCommand(ctx context.Context, bin string, progress io.Writer, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, bin, args...)
	if runtime.GOOS == "darwin" {
		// Without a terminal the bundled executable may open the GUI instead.
		cmd.Env = append(cmd.Environ(), "TAILSCALE_BE_CLI=1")
	}
	cmd.Stderr = progress
	return cmd
}

func tailscaleJSON(ctx context.Context, bin string, progress io.Writer, dst any, args ...string) error {
	var stderr bytes.Buffer
	cmd := tailscaleCommand(ctx, bin, io.MultiWriter(progress, &stderr), args...)
	out, err := cmd.Output()
	if err == nil {
		err = json.Unmarshal(out, dst)
	}
	if err != nil {
		if isTailscalePermError(stderr.String()) {
			return fmt.Errorf("%w: tailscale %s: %v", ErrTailscalePermission, strings.Join(args, " "), err)
		}
		return fmt.Errorf("tailscale %s: %w", strings.Join(args, " "), err)
	}
	return nil
}

func runServe(ctx context.Context, bin, port, localPort, endpoint string, timeout time.Duration, progress io.Writer) (*Tunnel, error) {
	runCtx, cancel := context.WithCancel(ctx)
	cmd := tailscaleCommand(runCtx, bin, progress, "serve", "--https="+port, "http://127.0.0.1:"+localPort)
	cmd.Cancel = func() error { return cmd.Process.Signal(os.Interrupt) }
	cmd.WaitDelay = 3 * time.Second
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		cancel()
		return nil, err
	}

	t := &Tunnel{URL: endpoint, cmd: cmd, cancel: cancel, done: make(chan struct{})}
	ready := make(chan struct{})
	go func() {
		defer close(t.done)
		scanner := bufio.NewScanner(stdout)
		reported := false
		for scanner.Scan() {
			line := scanner.Text()
			// Show first-use HTTPS approval instructions. Never pair with a
			// login link or any URL other than this node's exact Serve URL.
			fmt.Fprintln(progress, line)
			if !reported && strings.TrimSuffix(strings.TrimSpace(line), "/") == endpoint {
				reported = true
				close(ready)
			}
		}
		if scanner.Err() != nil {
			cancel()
		}
		_ = cmd.Wait()
	}()

	select {
	case <-ready:
		return t, nil
	case <-t.done:
		cancel()
		return nil, errors.New("tailscale serve exited before publishing the HTTPS address. Check Serve permissions and HTTPS settings")
	case <-time.After(timeout):
		_ = t.Stop()
		return nil, errors.New("timed out waiting for Tailscale Serve. Check MagicDNS and approve HTTPS in your tailnet")
	case <-ctx.Done():
		_ = t.Stop()
		return nil, ctx.Err()
	}
}
