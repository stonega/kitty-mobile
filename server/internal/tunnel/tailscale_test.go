package tunnel

import (
	"context"
	"errors"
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

func TestInspectTailscale(t *testing.T) {
	fakeTailscale(t, "exit 1")

	// Ready state returns hostname and URL.
	st := InspectTailscale("8787")
	if !st.Installed || !st.Connected || st.Err != nil || st.Hostname != "kitty.example.ts.net" || st.URL != testServeURL {
		t.Fatalf("expected ready Tailscale status, got %+v", st)
	}

	// Disconnected state returns ErrTailscaleDisconnected.
	t.Setenv("FAKE_STATUS", `{"BackendState":"NeedsLogin"}`)
	st = InspectTailscale("8787")
	if !st.Installed || st.Connected || !errors.Is(st.Err, ErrTailscaleDisconnected) || st.BackendState != "NeedsLogin" {
		t.Fatalf("expected disconnected Tailscale status, got %+v", st)
	}

	// Missing MagicDNS returns ErrTailscaleNoDNS.
	t.Setenv("FAKE_STATUS", `{"BackendState":"Running"}`)
	st = InspectTailscale("8787")
	if !st.Connected || !errors.Is(st.Err, ErrTailscaleNoDNS) {
		t.Fatalf("expected ErrTailscaleNoDNS, got %+v", st)
	}

	// Busy port returns ErrTailscalePortBusy and suggests next free port.
	t.Setenv("FAKE_STATUS", `{"BackendState":"Running","Self":{"DNSName":"kitty.example.ts.net."}}`)
	t.Setenv("FAKE_CONFIG", `{"TCP":{"8787":{"HTTPS":true},"8788":{"HTTPS":true}}}`)
	st = InspectTailscale("8787")
	if !errors.Is(st.Err, ErrTailscalePortBusy) || st.SuggestedPort != "8789" {
		t.Fatalf("expected ErrTailscalePortBusy with suggested 8789, got %+v", st)
	}

	// Self-hosted Headscale without HTTPS certs falls back to direct WireGuard 100.64.0.0/10 IP.
	t.Setenv("FAKE_STATUS", `{"BackendState":"Running","Self":{"DNSName":"moon.tail.example.com.","TailscaleIPs":["100.64.0.5"]}}`)
	st = InspectTailscale("8787")
	if !st.Connected || !st.SelfHosted || st.Err != nil || st.DirectIP != "100.64.0.5" || st.URL != "http://100.64.0.5:8787" {
		t.Fatalf("expected Headscale direct IP status, got %+v", st)
	}

	// Self-hosted Headscale with HTTPS CertDomains uses Tailscale Serve HTTPS.
	t.Setenv("FAKE_STATUS", `{"BackendState":"Running","CertDomains":["moon.tail.example.com"],"Self":{"DNSName":"moon.tail.example.com.","TailscaleIPs":["100.64.0.5"]}}`)
	t.Setenv("FAKE_CONFIG", `{}`)
	st = InspectTailscale("8787")
	if !st.Connected || !st.SelfHosted || st.Err != nil || st.DirectIP != "" || st.URL != "https://moon.tail.example.com:8787" {
		t.Fatalf("expected Headscale Serve HTTPS status, got %+v", st)
	}

	// IsTailscaleIP and ValidLoginServer edge cases.
	if !IsTailscaleIP("100.64.0.1") || !IsTailscaleIP("100.127.255.254") || IsTailscaleIP("100.63.0.1") || IsTailscaleIP("100.128.0.1") {
		t.Fatal("unexpected IsTailscaleIP result")
	}
	if !ValidLoginServer("https://hs.example.com") || ValidLoginServer("--flag") || ValidLoginServer("ftp://hs.example.com") {
		t.Fatal("unexpected ValidLoginServer result")
	}
}
