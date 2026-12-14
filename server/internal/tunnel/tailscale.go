package tunnel

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
	"time"
)

var tailscaleHostname = regexp.MustCompile(`^([a-zA-Z0-9-]+\.)+ts\.net$`)

var ErrTailscaleDisconnected = errors.New("Tailscale is not connected")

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

// CheckTailscale checks login and DNS without starting Serve. A running
// bridge already owns its Serve port, so only check a new port for conflicts.
func CheckTailscale(port string, running bool) error {
	bin, err := FindTailscale()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if running {
		_, err = tailscaleHost(ctx, bin, io.Discard)
	} else {
		_, err = tailscaleEndpoint(ctx, bin, port, io.Discard)
	}
	return err
}

// ConnectTailscale is only called when the user selects the sign-in action.
func ConnectTailscale(out io.Writer) error {
	bin, err := FindTailscale()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	cmd := tailscaleCommand(ctx, bin, out, "up")
	cmd.Stdout = out
	return cmd.Run()
}

func tailscaleHost(ctx context.Context, bin string, progress io.Writer) (string, error) {
	var status struct {
		BackendState string
		Self         struct{ DNSName string }
	}
	if err := tailscaleJSON(ctx, bin, progress, &status, "status", "--json", "--peers=false"); err != nil {
		return "", err
	}
	if status.BackendState != "Running" {
		return "", fmt.Errorf("%w (%s). Sign in on both devices and connect to the same tailnet", ErrTailscaleDisconnected, status.BackendState)
	}
	host := strings.TrimSuffix(status.Self.DNSName, ".")
	if !tailscaleHostname.MatchString(host) {
		return "", errors.New("no Tailscale DNS name found. Check MagicDNS and HTTPS in your tailnet")
	}
	return host, nil
}

func tailscaleEndpoint(ctx context.Context, bin, port string, progress io.Writer) (string, error) {
	host, err := tailscaleHost(ctx, bin, progress)
	if err != nil {
		return "", err
	}
	// A node can already have both persistent and foreground port mappings.
	type serveConfig struct {
		TCP        map[string]json.RawMessage
		Foreground map[string]serveConfig
	}
	var config serveConfig
	if err := tailscaleJSON(ctx, bin, progress, &config, "serve", "status", "--json"); err != nil {
		return "", err
	}
	busy := config.TCP[port] != nil
	for _, session := range config.Foreground {
		busy = busy || session.TCP[port] != nil
	}
	if busy {
		return "", fmt.Errorf("Tailscale Serve or Funnel already uses port %s. Check 'tailscale serve status' and choose another -addr 127.0.0.1:PORT", port)
	}
	if port != "443" {
		host = net.JoinHostPort(host, port)
	}
	return "https://" + host, nil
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
	cmd := tailscaleCommand(ctx, bin, progress, args...)
	out, err := cmd.Output()
	if err == nil {
		err = json.Unmarshal(out, dst)
	}
	if err != nil {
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
