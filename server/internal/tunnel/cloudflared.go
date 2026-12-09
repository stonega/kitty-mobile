package tunnel

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"
)

var (
	tryCloudflareURLRe        = regexp.MustCompile(`https://[a-zA-Z0-9-]+\.trycloudflare\.com`)
	quickTunnelStartupTimeout = 25 * time.Second
)

// Tunnel represents a running cloudflared tunnel subprocess.
type Tunnel struct {
	URL string

	cmd      *exec.Cmd
	cancel   context.CancelFunc
	done     chan struct{}
	stopOnce sync.Once
}

// Stop gracefully terminates the cloudflared process and waits for it to exit.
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

// StartQuickTunnel launches an ephemeral Cloudflare Quick Tunnel pointing to
// http://127.0.0.1:<localPort> and waits up to 25 seconds for the live
// trycloudflare.com URL to appear in cloudflared output.
func StartQuickTunnel(ctx context.Context, localPort string) (*Tunnel, error) {
	localPort = strings.TrimSpace(localPort)
	if localPort == "" {
		return nil, errors.New("local port is required")
	}

	bin, err := FindCloudflared()
	if err != nil {
		return nil, err
	}

	runCtx, cancel := context.WithCancel(ctx)
	targetURL := fmt.Sprintf("http://127.0.0.1:%s", localPort)
	cmd := exec.CommandContext(runCtx, bin, "tunnel", "--url", targetURL, "--no-autoupdate")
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
		return nil, fmt.Errorf("timed out after %s waiting for cloudflared quick tunnel URL", quickTunnelStartupTimeout)
	case <-ctx.Done():
		cancel()
		<-done
		return nil, ctx.Err()
	}
}

// StartNamedTunnel launches a pre-configured named Cloudflare Tunnel via
// `cloudflared tunnel --no-autoupdate run <name>`.
func StartNamedTunnel(ctx context.Context, name string) (*Tunnel, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, errors.New("tunnel name is required")
	}

	bin, err := FindCloudflared()
	if err != nil {
		return nil, err
	}

	runCtx, cancel := context.WithCancel(ctx)
	cmd := exec.CommandContext(runCtx, bin, "tunnel", "--no-autoupdate", "run", name)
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
