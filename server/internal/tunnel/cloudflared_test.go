package tunnel

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestExtractTryCloudflareURL(t *testing.T) {
	tests := []struct {
		name string
		line string
		want string
	}{
		{
			name: "cloudflared banner line",
			line: "2026-04-01T12:00:00Z INF |  https://gentle-forest-42.trycloudflare.com  |",
			want: "https://gentle-forest-42.trycloudflare.com",
		},
		{
			name: "plain URL",
			line: "https://abc123-xyz.trycloudflare.com",
			want: "https://abc123-xyz.trycloudflare.com",
		},
		{
			name: "embedded in prose",
			line: "Visit it at https://Quick-Tunnel-99.trycloudflare.com/api/health (ready)",
			want: "https://Quick-Tunnel-99.trycloudflare.com",
		},
		{
			name: "http not https",
			line: "http://insecure-123.trycloudflare.com",
			want: "",
		},
		{
			name: "different domain",
			line: "https://kitty.example.com",
			want: "",
		},
		{
			name: "bare domain without subdomain",
			line: "https://trycloudflare.com",
			want: "",
		},
		{
			name: "empty line",
			line: "",
			want: "",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ExtractTryCloudflareURL(tc.line)
			if got != tc.want {
				t.Fatalf("ExtractTryCloudflareURL(%q) = %q, want %q", tc.line, got, tc.want)
			}
		})
	}
}

func TestMissingBinary(t *testing.T) {
	emptyDir := t.TempDir()
	t.Setenv("PATH", emptyDir)
	t.Setenv("HOME", emptyDir)

	if _, err := FindCloudflared(); err == nil || !strings.Contains(err.Error(), "cloudflared") {
		t.Fatalf("FindCloudflared() err = %v, want missing cloudflared error", err)
	}

	if _, err := StartQuickTunnel(context.Background(), "8787"); err == nil || !strings.Contains(err.Error(), "cloudflared") {
		t.Fatalf("StartQuickTunnel() err = %v, want missing cloudflared error", err)
	}

	if _, err := StartNamedTunnel(context.Background(), "my-tunnel"); err == nil || !strings.Contains(err.Error(), "cloudflared") {
		t.Fatalf("StartNamedTunnel() err = %v, want missing cloudflared error", err)
	}
}

func TestStartValidation(t *testing.T) {
	if _, err := StartQuickTunnel(context.Background(), "  "); err == nil {
		t.Fatal("StartQuickTunnel with blank port should fail")
	}
	if _, err := StartNamedTunnel(context.Background(), "  "); err == nil {
		t.Fatal("StartNamedTunnel with blank name should fail")
	}
	var nilTunnel *Tunnel
	if err := nilTunnel.Stop(); err != nil {
		t.Fatalf("nil Tunnel.Stop() returned error: %v", err)
	}
}

func writeFakeCloudflared(t *testing.T, dir, script string) string {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", dir, err)
	}
	p := filepath.Join(dir, "cloudflared")
	if err := os.WriteFile(p, []byte(script), 0o755); err != nil {
		t.Fatalf("write fake cloudflared: %v", err)
	}
	return p
}

func TestStartQuickTunnelFromLocalBinAndStop(t *testing.T) {
	homeDir := t.TempDir()
	emptyPath := t.TempDir()
	argsFile := filepath.Join(homeDir, "args.txt")

	script := `#!/bin/sh
echo "$@" > "` + argsFile + `"
echo "2026-04-01T00:00:00Z INF +----------------------------------------------------------------+" >&2
echo "2026-04-01T00:00:00Z INF |  https://unit-test-123.trycloudflare.com                    |" >&2
echo "2026-04-01T00:00:00Z INF +----------------------------------------------------------------+" >&2
trap 'exit 0' TERM INT
while true; do sleep 1; done
`
	writeFakeCloudflared(t, filepath.Join(homeDir, ".local", "bin"), script)

	t.Setenv("PATH", emptyPath)
	t.Setenv("HOME", homeDir)

	tun, err := StartQuickTunnel(context.Background(), "8787")
	if err != nil {
		t.Fatalf("StartQuickTunnel() error = %v", err)
	}
	defer tun.Stop()

	if tun.URL != "https://unit-test-123.trycloudflare.com" {
		t.Fatalf("tun.URL = %q, want %q", tun.URL, "https://unit-test-123.trycloudflare.com")
	}

	gotArgsBytes, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatalf("read args file: %v", err)
	}
	gotArgs := strings.TrimSpace(string(gotArgsBytes))
	wantArgs := "tunnel --url http://127.0.0.1:8787 --no-autoupdate"
	if gotArgs != wantArgs {
		t.Fatalf("cloudflared args = %q, want %q", gotArgs, wantArgs)
	}

	if err := tun.Stop(); err != nil {
		t.Fatalf("Stop() error = %v", err)
	}
	// Stop should be idempotent.
	if err := tun.Stop(); err != nil {
		t.Fatalf("second Stop() error = %v", err)
	}
}

func TestStartQuickTunnelEarlyExit(t *testing.T) {
	binDir := t.TempDir()
	script := `#!/bin/sh
echo "failed to connect to edge" >&2
exit 1
`
	writeFakeCloudflared(t, binDir, script)
	t.Setenv("PATH", binDir)
	t.Setenv("HOME", t.TempDir())

	_, err := StartQuickTunnel(context.Background(), "8787")
	if err == nil {
		t.Fatal("expected error when cloudflared exits early")
	}
	if !strings.Contains(err.Error(), "failed to connect to edge") {
		t.Fatalf("error = %q, want stderr detail", err.Error())
	}
}

func TestStartQuickTunnelTimeout(t *testing.T) {
	binDir := t.TempDir()
	script := `#!/bin/sh
trap 'exit 0' TERM INT
while true; do sleep 1; done
`
	writeFakeCloudflared(t, binDir, script)
	t.Setenv("PATH", binDir)
	t.Setenv("HOME", t.TempDir())

	prev := quickTunnelStartupTimeout
	quickTunnelStartupTimeout = 150 * time.Millisecond
	t.Cleanup(func() { quickTunnelStartupTimeout = prev })

	_, err := StartQuickTunnel(context.Background(), "8787")
	if err == nil || !strings.Contains(err.Error(), "timed out") {
		t.Fatalf("StartQuickTunnel() err = %v, want timeout error", err)
	}
}

func TestStartNamedTunnelAndStop(t *testing.T) {
	binDir := t.TempDir()
	argsFile := filepath.Join(binDir, "named-args.txt")
	script := `#!/bin/sh
echo "$@" > "` + argsFile + `"
trap 'exit 0' TERM INT
while true; do sleep 1; done
`
	writeFakeCloudflared(t, binDir, script)
	t.Setenv("PATH", binDir)
	t.Setenv("HOME", t.TempDir())

	tun, err := StartNamedTunnel(context.Background(), "kitty-home")
	if err != nil {
		t.Fatalf("StartNamedTunnel() error = %v", err)
	}
	defer tun.Stop()

	// Wait briefly for the shell script to write argsFile.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if b, err := os.ReadFile(argsFile); err == nil && strings.TrimSpace(string(b)) != "" {
			got := strings.TrimSpace(string(b))
			want := "tunnel --no-autoupdate run kitty-home"
			if got != want {
				t.Fatalf("named tunnel args = %q, want %q", got, want)
			}
			break
		}
		time.Sleep(20 * time.Millisecond)
	}

	if err := tun.Stop(); err != nil {
		t.Fatalf("Stop() error = %v", err)
	}
}
