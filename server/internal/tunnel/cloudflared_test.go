package tunnel

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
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
[ -z "$TUNNEL_TOKEN" ] || exit 1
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
	t.Setenv("TUNNEL_TOKEN", "do-not-inherit")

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
	wantArgs := "tunnel --config /dev/null --protocol http2 --url http://127.0.0.1:8787 --no-autoupdate"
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
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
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
	clearAllProxyEnvs(t)
	binDir := t.TempDir()
	script := `#!/bin/sh
echo "2026-04-01T00:00:00Z INF Requesting new quick Tunnel on trycloudflare.com..." >&2
trap 'exit 0' TERM INT
while true; do sleep 1; done
`
	writeFakeCloudflared(t, binDir, script)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("HOME", t.TempDir())

	prev := quickTunnelStartupTimeout
	quickTunnelStartupTimeout = 150 * time.Millisecond
	t.Cleanup(func() { quickTunnelStartupTimeout = prev })

	_, err := StartQuickTunnel(context.Background(), "8787")
	if err == nil || !strings.Contains(err.Error(), "timed out") || !strings.Contains(err.Error(), "Requesting new quick Tunnel") {
		t.Fatalf("StartQuickTunnel() err = %v, want timeout error with recent logs", err)
	}
}

func TestStartQuickTunnelTimeoutProxyBypassRetry(t *testing.T) {
	clearAllProxyEnvs(t)
	binDir := t.TempDir()
	attemptsFile := filepath.Join(binDir, "attempts.txt")

	script := `#!/bin/sh
echo "attempt" >> "` + attemptsFile + `"
if [ -n "$HTTPS_PROXY" ] || [ -n "$https_proxy" ] || [ -n "$HTTP_PROXY" ] || [ -n "$http_proxy" ] || [ -n "$ALL_PROXY" ] || [ -n "$all_proxy" ]; then
  trap 'exit 0' TERM INT
  while true; do sleep 1; done
fi
echo "2026-04-01T00:00:00Z INF |  https://timeout-direct-42.trycloudflare.com  |" >&2
trap 'exit 0' TERM INT
while true; do sleep 1; done
`
	writeFakeCloudflared(t, binDir, script)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("HOME", t.TempDir())
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:7890")

	prev := quickTunnelStartupTimeout
	quickTunnelStartupTimeout = 150 * time.Millisecond
	t.Cleanup(func() { quickTunnelStartupTimeout = prev })

	tun, err := StartQuickTunnel(context.Background(), "8787")
	if err != nil {
		t.Fatalf("StartQuickTunnel() error = %v, want direct retry success", err)
	}
	defer tun.Stop()

	if tun.URL != "https://timeout-direct-42.trycloudflare.com" {
		t.Fatalf("tun.URL = %q, want %q", tun.URL, "https://timeout-direct-42.trycloudflare.com")
	}
	b, err := os.ReadFile(attemptsFile)
	if err != nil {
		t.Fatalf("read attempts: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 attempts (initial timeout + proxy-bypass retry), got %d", len(lines))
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
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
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

func TestFindNamedRoute(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	dir = filepath.Join(dir, ".cloudflared")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "config.yaml")
	for _, tc := range []struct{ name, rules, want string }{
		{"service first", "- service: 'http://localhost:8787'\n  hostname: KITTY.example.com", "kitty.example.com"},
		{"wrong port", "- hostname: wrong.test\n  service: http://127.0.0.1:8788", ""},
		{"other machine", "- hostname: wrong.test\n  service: http://other:8787", ""},
		{"wildcard", "- hostname: '*.example.com'\n  service: http://localhost:8787", ""},
		{"invalid hostname", "- hostname: user@other.test\n  service: http://localhost:8787", ""},
		{"path rule", "- hostname: part.test\n  path: /sub\n  service: http://localhost:8787", ""},
		{"earlier wildcard", "- hostname: '*.test'\n  service: http://localhost:80\n- hostname: other.test\n  service: http://localhost:8787", ""},
		{"broken YAML", "- hostname: [broken\n  service: http://localhost:8787", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := os.WriteFile(path, []byte("tunnel: my-tunnel\ningress:\n"+tc.rules+"\n"), 0600); err != nil {
				t.Fatal(err)
			}
			got := FindNamedRoute("8787")
			want := NamedRoute{}
			if tc.want != "" {
				want = NamedRoute{ConfigPath: path, Name: "my-tunnel", Hostname: tc.want}
			}
			if got != want {
				t.Fatalf("route = %+v, want %+v", got, want)
			}
		})
	}
}

func TestDetectCloudflaredConfig(t *testing.T) {
	t.Run("standard config.yml", func(t *testing.T) {
		dir := t.TempDir()
		cfgPath := filepath.Join(dir, "config.yml")
		content := `tunnel: 6ff42ae2-765d-4adf-8112-31c55c1551ef
credentials-file: /home/user/.cloudflared/6ff42ae2-765d-4adf-8112-31c55c1551ef.json

ingress:
  - hostname: kitty.example.com
    service: http://127.0.0.1:8787
  - hostname: other.example.com
    service: http://127.0.0.1:9999
  - service: http_status:404
`
		if err := os.WriteFile(cfgPath, []byte(content), 0o600); err != nil {
			t.Fatalf("write config: %v", err)
		}

		ref, host, ok := DetectCloudflaredConfig(cfgPath)
		if !ok {
			t.Fatal("expected ok=true")
		}
		if ref != "6ff42ae2-765d-4adf-8112-31c55c1551ef" {
			t.Fatalf("tunnelRef = %q", ref)
		}
		if host != "kitty.example.com" {
			t.Fatalf("hostname = %q, want kitty.example.com", host)
		}
	})

	t.Run("quotes, comments, and service-first ingress entry", func(t *testing.T) {
		dir := t.TempDir()
		cfgPath := filepath.Join(dir, "config.yml")
		content := `# cloudflared config
tunnel: "my-kitty-tunnel" # primary tunnel
ingress:
- service: http://127.0.0.1:8787
  hostname: 'term.example.org' # exposed host
- service: http_status:404
`
		if err := os.WriteFile(cfgPath, []byte(content), 0o600); err != nil {
			t.Fatalf("write config: %v", err)
		}

		ref, host, ok := DetectCloudflaredConfig(cfgPath)
		if !ok || ref != "my-kitty-tunnel" || host != "term.example.org" {
			t.Fatalf("got (%q, %q, %v), want (my-kitty-tunnel, term.example.org, true)", ref, host, ok)
		}
	})

	t.Run("tilde expansion uses HOME", func(t *testing.T) {
		home := t.TempDir()
		t.Setenv("HOME", home)
		cfDir := filepath.Join(home, ".cloudflared")
		if err := os.MkdirAll(cfDir, 0o700); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		content := "tunnel: home-tun\ningress:\n  - hostname: home.example.com\n    service: http://127.0.0.1:8787\n"
		if err := os.WriteFile(filepath.Join(cfDir, "config.yml"), []byte(content), 0o600); err != nil {
			t.Fatalf("write: %v", err)
		}

		ref, host, ok := DetectCloudflaredConfig("~/.cloudflared/config.yml")
		if !ok || ref != "home-tun" || host != "home.example.com" {
			t.Fatalf("got (%q, %q, %v)", ref, host, ok)
		}
	})

	t.Run("missing tunnel or hostname returns false", func(t *testing.T) {
		dir := t.TempDir()
		noHost := filepath.Join(dir, "no-host.yml")
		_ = os.WriteFile(noHost, []byte("tunnel: only-tunnel\ningress:\n  - service: http_status:404\n"), 0o600)
		if _, _, ok := DetectCloudflaredConfig(noHost); ok {
			t.Fatal("expected ok=false when hostname is missing")
		}

		noTunnel := filepath.Join(dir, "no-tunnel.yml")
		_ = os.WriteFile(noTunnel, []byte("ingress:\n  - hostname: a.example.com\n    service: http://127.0.0.1:8787\n"), 0o600)
		if _, _, ok := DetectCloudflaredConfig(noTunnel); ok {
			t.Fatal("expected ok=false when tunnel is missing")
		}

		if _, _, ok := DetectCloudflaredConfig(filepath.Join(dir, "does-not-exist.yml")); ok {
			t.Fatal("expected ok=false for missing file")
		}
	})
}

func clearAllProxyEnvs(t *testing.T) {
	t.Helper()
	for _, k := range proxyEnvVars {
		t.Setenv(k, "")
	}
}

func TestStartQuickTunnel429ProxyBypassRetry(t *testing.T) {
	clearAllProxyEnvs(t)
	binDir := t.TempDir()
	attemptsFile := filepath.Join(binDir, "attempts.txt")

	script := `#!/bin/sh
echo "attempt" >> "` + attemptsFile + `"
if [ -n "$HTTPS_PROXY" ] || [ -n "$https_proxy" ] || [ -n "$HTTP_PROXY" ] || [ -n "$http_proxy" ] || [ -n "$ALL_PROXY" ] || [ -n "$all_proxy" ]; then
  echo "failed to request quick Tunnel: status code: 429 Too Many Requests" >&2
  exit 1
fi
echo "2026-04-01T00:00:00Z INF |  https://retry-direct-42.trycloudflare.com  |" >&2
trap 'exit 0' TERM INT
while true; do sleep 1; done
`
	writeFakeCloudflared(t, binDir, script)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("HOME", t.TempDir())
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:7890")
	t.Setenv("http_proxy", "http://127.0.0.1:7890")

	tun, err := StartQuickTunnel(context.Background(), "8787")
	if err != nil {
		t.Fatalf("StartQuickTunnel() error = %v, want retry success", err)
	}
	defer tun.Stop()

	if tun.URL != "https://retry-direct-42.trycloudflare.com" {
		t.Fatalf("tun.URL = %q, want %q", tun.URL, "https://retry-direct-42.trycloudflare.com")
	}

	b, err := os.ReadFile(attemptsFile)
	if err != nil {
		t.Fatalf("read attempts: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 attempts (initial + proxy-bypass retry), got %d", len(lines))
	}
}

func TestStartQuickTunnel429WithoutProxyNoRetry(t *testing.T) {
	clearAllProxyEnvs(t)
	binDir := t.TempDir()
	attemptsFile := filepath.Join(binDir, "attempts.txt")

	script := `#!/bin/sh
echo "attempt" >> "` + attemptsFile + `"
echo "429 Too Many Requests" >&2
exit 1
`
	writeFakeCloudflared(t, binDir, script)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("HOME", t.TempDir())

	_, err := StartQuickTunnel(context.Background(), "8787")
	if err == nil || !strings.Contains(err.Error(), "429") {
		t.Fatalf("expected 429 error, got %v", err)
	}
	b, err := os.ReadFile(attemptsFile)
	if err != nil {
		t.Fatalf("read attempts: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	if len(lines) != 1 {
		t.Fatalf("expected 1 attempt without proxy env, got %d", len(lines))
	}
}

func TestStartQuickTunnelNon429WithProxyNoRetry(t *testing.T) {
	clearAllProxyEnvs(t)
	binDir := t.TempDir()
	attemptsFile := filepath.Join(binDir, "attempts.txt")

	script := `#!/bin/sh
echo "attempt" >> "` + attemptsFile + `"
echo "500 Internal Server Error" >&2
exit 1
`
	writeFakeCloudflared(t, binDir, script)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("HOME", t.TempDir())
	t.Setenv("ALL_PROXY", "socks5://127.0.0.1:1080")

	_, err := StartQuickTunnel(context.Background(), "8787")
	if err == nil || !strings.Contains(err.Error(), "500") {
		t.Fatalf("expected 500 error, got %v", err)
	}
	b, err := os.ReadFile(attemptsFile)
	if err != nil {
		t.Fatalf("read attempts: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(string(b)), "\n")
	if len(lines) != 1 {
		t.Fatalf("expected 1 attempt for non-429 error, got %d", len(lines))
	}
}

func TestInstallCloudflaredLinuxAndDarwin(t *testing.T) {
	var tgzBuf bytes.Buffer
	gz := gzip.NewWriter(&tgzBuf)
	tw := tar.NewWriter(gz)
	darwinBin := []byte("#!/bin/sh\necho darwin-cf\n")
	if err := tw.WriteHeader(&tar.Header{Name: "cloudflared", Mode: 0o755, Size: int64(len(darwinBin))}); err != nil {
		t.Fatal(err)
	}
	if _, err := tw.Write(darwinBin); err != nil {
		t.Fatal(err)
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}

	linuxBin := []byte("#!/bin/sh\necho linux-cf\n")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/cloudflared-linux-amd64":
			_, _ = w.Write(linuxBin)
		case "/cloudflared-darwin-arm64.tgz":
			_, _ = w.Write(tgzBuf.Bytes())
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	prev := cloudflaredDownloadBaseURL
	cloudflaredDownloadBaseURL = srv.URL
	t.Cleanup(func() { cloudflaredDownloadBaseURL = prev })

	for _, tc := range []struct {
		goos, goarch string
		want         []byte
	}{
		{"linux", "amd64", linuxBin},
		{"darwin", "arm64", darwinBin},
	} {
		t.Run(tc.goos+"_"+tc.goarch, func(t *testing.T) {
			home := t.TempDir()
			t.Setenv("HOME", home)
			t.Setenv("PATH", home)
			gotPath, err := installCloudflaredFor(context.Background(), tc.goos, tc.goarch, io.Discard)
			if err != nil {
				t.Fatalf("installCloudflaredFor() error = %v", err)
			}
			wantPath := filepath.Join(home, ".local", "bin", "cloudflared")
			if gotPath != wantPath {
				t.Fatalf("installed path = %q, want %q", gotPath, wantPath)
			}
			data, err := os.ReadFile(gotPath)
			if err != nil || !bytes.Equal(data, tc.want) {
				t.Fatalf("installed content = %q (%v), want %q", data, err, tc.want)
			}
			if found, err := FindCloudflared(); err != nil || found != wantPath {
				t.Fatalf("FindCloudflared() = %q, %v", found, err)
			}
		})
	}
}

func TestEditNamedRouteProtectsSharedConfig(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	dir, err := CloudflaredDir()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "config.yml")
	const shared = `tunnel: example
ingress:
  - hostname: web.example.test
    service: http://localhost:3000
  - hostname: old.example.test
    service: http://127.0.0.1:8787
  - service: http_status:404
`
	if err := os.WriteFile(path, []byte(shared), 0600); err != nil {
		t.Fatal(err)
	}
	route := FindNamedRoute("8787")
	if route.CanSwitchTunnel() {
		t.Fatal("offered to switch a shared tunnel")
	}
	if _, err := route.Edit("8787", "8787", "web.example.test", CloudflaredTunnel{}); err == nil {
		t.Fatal("accepted duplicate hostname")
	}
	if _, err := route.Edit("8787", "8787", "new.example.test", CloudflaredTunnel{ID: "other"}); err == nil {
		t.Fatal("moved unrelated services to a different tunnel")
	}
	edit, err := route.Edit("8787", "8787", "new.example.test", CloudflaredTunnel{})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(shared+"# external edit\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := edit.Apply(); err == nil {
		t.Fatal("accepted config change since preview")
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != shared+"# external edit\n" {
		t.Fatal("lost an external change", err)
	}
	edit, err = route.Edit("8787", "8921", "new.example.test", CloudflaredTunnel{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := edit.Apply(); err != nil {
		t.Fatal(err)
	}
	if FindNamedRoute("3000").Hostname != "web.example.test" || FindNamedRoute("8921").Hostname != "new.example.test" || FindNamedRoute("8787").Name != "" {
		t.Fatal("expected only the selected ingress to change")
	}
}

func TestCreateCloudflaredTunnelDefaultAndCollision(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("PATH", home)
	if err := os.Mkdir(filepath.Join(home, ".cloudflared"), 0700); err != nil {
		t.Fatal(err)
	}
	const id = "00000000-1111-2222-3333-444444444444"
	const script = `#!/bin/sh
[ "$3" = create ] || exit 99
if [ ! -e "$HOME/name" ]; then
  printf '%s' "$4" > "$HOME/name"
  echo 'tunnel already exists' >&2
  exit 1
fi
: > "$HOME/.cloudflared/` + id + `.json"
echo "Created tunnel $4 with id ` + id + `"
`
	if err := os.WriteFile(filepath.Join(home, "cloudflared"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	got, err := CreateCloudflaredTunnel("", io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	name, err := os.ReadFile(filepath.Join(home, "name"))
	if err != nil || !strings.HasPrefix(string(name), "kitty-") || !strings.HasPrefix(got.Name, string(name)+"-") || got.ID != id {
		t.Fatalf("expected a cat breed with a collision suffix, got %q -> %+v, %v", name, got, err)
	}
}
