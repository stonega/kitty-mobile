package tunnel

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const testServeURL = "https://kitty.example.ts.net:8787"

func fakeTailscale(t *testing.T, serveScript string) string {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "tailscale")
	script := `#!/bin/sh
case "$*" in
  'status --json --peers=false') echo "$FAKE_STATUS" ;;
  'serve status --json') echo "$FAKE_CONFIG" ;;
  'serve --https=8787 http://127.0.0.1:8787')
    ` + serveScript + `
    ;;
  *) exit 1 ;;
esac
`
	if err := os.WriteFile(path, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("FAKE_STATUS", `{"BackendState":"Running","Self":{"DNSName":"kitty.example.ts.net."}}`)
	t.Setenv("FAKE_CONFIG", `{"TCP":{"443":{"HTTPS":true}}}`)
	return path
}

func TestTailscaleServe(t *testing.T) {
	fakeTailscale(t, `
    echo 'https://login.tailscale.com/enable'
    echo 'Available within your tailnet:'
    echo 'https://kitty.example.ts.net:8787/'
    exec sleep 30`)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	tun, err := StartTailscale(ctx, "8787", "8787", io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	defer tun.Stop()
	if tun.URL != testServeURL {
		t.Fatalf("wrong pairing URL %q", tun.URL)
	}
	select {
	case <-tun.Done():
		t.Fatal("foreground Serve exited early")
	default:
	}
	cancel()
	select {
	case <-tun.Done():
	case <-time.After(4 * time.Second):
		t.Fatal("foreground Serve survived cancellation")
	}
}

func TestTailscalePreflight(t *testing.T) {
	bin := fakeTailscale(t, "exit 1")
	for _, tc := range []struct{ name, key, data, want string }{
		{"login", "FAKE_STATUS", `{"BackendState":"NeedsLogin"}`, "NeedsLogin"},
		{"no DNS", "FAKE_STATUS", `{"BackendState":"Running"}`, "MagicDNS"},
		{"untrusted host", "FAKE_STATUS", `{"BackendState":"Running","Self":{"DNSName":"bad.example/kitty.ts.net"}}`, "MagicDNS"},
		{"invalid config", "FAKE_CONFIG", "not JSON", "serve status"},
		{"background collision", "FAKE_CONFIG", `{"TCP":{"8787":{"HTTPS":true}}}`, "already uses"},
		{"foreground collision", "FAKE_CONFIG", `{"Foreground":{"other":{"TCP":{"8787":{"HTTP":true}}}}}`, "already uses"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(tc.key, tc.data)
			_, err := tailscaleEndpoint(t.Context(), bin, "8787", io.Discard)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("expected %q, got %v", tc.want, err)
			}
		})
	}
	t.Setenv("FAKE_CONFIG", "{}")
	if got, err := tailscaleEndpoint(t.Context(), bin, "443", io.Discard); err != nil || got != "https://kitty.example.ts.net" {
		t.Fatalf("unexpected default HTTPS URL %q: %v", got, err)
	}
}

func TestTailscaleRequiresMatchingServeURL(t *testing.T) {
	bin := fakeTailscale(t, `
    echo 'https://login.tailscale.com/enable'
    echo 'https://other.example.ts.net:8787/'
    echo 'https://kitty.example.ts.net:8787/other'
    exit 1`)
	if _, err := runServe(t.Context(), bin, "8787", "8787", testServeURL, time.Second, io.Discard); err == nil || !strings.Contains(err.Error(), "exited") {
		t.Fatalf("expected early exit, got %v", err)
	}
}

func TestTailscaleApprovalTimeout(t *testing.T) {
	bin := fakeTailscale(t, "exec sleep 30")
	if _, err := runServe(t.Context(), bin, "8787", "8787", testServeURL, 100*time.Millisecond, io.Discard); err == nil || !strings.Contains(err.Error(), "timed out") {
		t.Fatalf("expected timeout, got %v", err)
	}
}
