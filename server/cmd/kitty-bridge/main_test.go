package main

import (
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/stonega/kitty-mobile/server/internal/service"
)

// TestMain redirects HOME/XDG dirs to a temporary directory for the entire test
// binary as a safety net so no test can ever overwrite the developer's real
// ~/Library/Application Support/kitty-mobile/ files on macOS or ~/.config on Linux.
func TestMain(m *testing.M) {
	os.Exit(runTestMain(m))
}

func runTestMain(m *testing.M) int {
	tmpHome, err := os.MkdirTemp("", "kitty-bridge-test-home-*")
	if err != nil {
		panic(err)
	}
	defer os.RemoveAll(tmpHome)
	_ = os.Setenv("HOME", tmpHome)
	_ = os.Setenv("XDG_CONFIG_HOME", filepath.Join(tmpHome, ".config"))
	_ = os.Setenv("XDG_CACHE_HOME", filepath.Join(tmpHome, ".cache"))
	_ = os.Setenv("KITTY_CONF", "")
	_ = os.Setenv("KITTY_CONFIG_DIRECTORY", "")
	_ = os.Setenv("KITTY_BRIDGE_TOKEN", "")
	_ = os.Setenv("KITTY_BRIDGE_GHOSTTY_SOCK_DIR", "")
	return m.Run()
}

// isolateTestHome redirects HOME, XDG_CONFIG_HOME, XDG_CACHE_HOME, and bridge
// path overrides to a fresh per-test temp dir. On macOS, os.UserConfigDir()
// ignores XDG_CONFIG_HOME and writes to $HOME/Library/Application Support, so
// isolating HOME is mandatory for every test touching config or token files.
func isolateTestHome(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	t.Setenv("XDG_CACHE_HOME", filepath.Join(home, ".cache"))
	t.Setenv("KITTY_CONF", "")
	t.Setenv("KITTY_CONFIG_DIRECTORY", "")
	t.Setenv("KITTY_BRIDGE_TOKEN", "")
	t.Setenv("KITTY_BRIDGE_GHOSTTY_SOCK_DIR", "")
	if tokPath, err := tokenFilePath(); err != nil || !strings.HasPrefix(tokPath, home+string(os.PathSeparator)) {
		t.Fatalf("tokenFilePath() = %q (err=%v), expected path inside temp home %q", tokPath, err, home)
	}
	return home
}

func TestResolveListenAddr(t *testing.T) {
	tests := []struct {
		name         string
		addr         string
		addrExplicit bool
		enableTunnel bool
		tunnelName   string
		want         string
	}{
		{
			name:         "default without tunnel stays loopback",
			addr:         "127.0.0.1:8787",
			addrExplicit: false,
			enableTunnel: false,
			want:         "127.0.0.1:8787",
		},
		{
			name:         "quick tunnel without explicit addr uses 0.0.0.0:8787",
			addr:         "127.0.0.1:8787",
			addrExplicit: false,
			enableTunnel: true,
			want:         "0.0.0.0:8787",
		},
		{
			name:         "named tunnel without explicit addr uses 0.0.0.0:8787",
			addr:         "127.0.0.1:8787",
			addrExplicit: false,
			tunnelName:   "my-kitty",
			want:         "0.0.0.0:8787",
		},
		{
			name:         "quick tunnel respects explicit addr",
			addr:         "127.0.0.1:9999",
			addrExplicit: true,
			enableTunnel: true,
			want:         "127.0.0.1:9999",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := resolveListenAddr(tc.addr, tc.addrExplicit, tc.enableTunnel, tc.tunnelName)
			if got != tc.want {
				t.Fatalf("resolveListenAddr() = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestSelectLANIPAfterWifiChange(t *testing.T) {
	interfaces := []net.Interface{
		{Name: "docker0", Flags: net.FlagUp},
		{Name: "wlan0"}, // Old network
		{Name: "wlo1", Flags: net.FlagUp},
		{Name: "en0", Flags: net.FlagUp},
	}
	ips := map[string]string{
		"docker0": "172.17.0.1", "wlan0": "192.168.50.42", "wlo1": "192.168.60.55", "en0": "10.0.0.5",
	}
	addrs := func(iface *net.Interface) ([]net.Addr, error) {
		return []net.Addr{&net.IPNet{IP: net.ParseIP(ips[iface.Name])}}, nil
	}
	for _, tc := range []struct{ route, want string }{
		{"", "192.168.60.55"},
		{"100.64.0.10", "192.168.60.55"},
		{"10.8.0.3", "192.168.60.55"},
		{"10.0.0.5", "10.0.0.5"},
	} {
		if got := selectLANIP(net.ParseIP(tc.route), interfaces, addrs); got != tc.want {
			t.Errorf("default route %q got %q, want %q", tc.route, got, tc.want)
		}
	}
	if got := selectLANIP(nil, interfaces[:2], addrs); got != "" {
		t.Fatalf("lost Wi-Fi but still advertising %q", got)
	}
}

func TestBuildPairingPayload(t *testing.T) {
	fakeIP := func() string { return "192.168.1.42" }

	t.Run("tunnel + 0.0.0.0 includes both url and local_url", func(t *testing.T) {
		p := buildPairingPayload("0.0.0.0:8787", "https://abc-123.trycloudflare.com/", "tok123", fakeIP)
		if p.URL != "https://abc-123.trycloudflare.com" {
			t.Fatalf("URL = %q", p.URL)
		}
		if p.LocalURL != "http://192.168.1.42:8787" {
			t.Fatalf("LocalURL = %q", p.LocalURL)
		}
		if p.Token != "tok123" {
			t.Fatalf("Token = %q", p.Token)
		}

		b, err := json.Marshal(p)
		if err != nil {
			t.Fatalf("marshal: %v", err)
		}
		var m map[string]string
		if err := json.Unmarshal(b, &m); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if m["url"] != "https://abc-123.trycloudflare.com" || m["local_url"] != "http://192.168.1.42:8787" || m["token"] != "tok123" {
			t.Fatalf("unexpected json map: %#v", m)
		}
	})

	t.Run("public-url + loopback omits local_url", func(t *testing.T) {
		p := buildPairingPayload("127.0.0.1:8787", "https://kitty.example.com", "tok123", fakeIP)
		if p.URL != "https://kitty.example.com" {
			t.Fatalf("URL = %q", p.URL)
		}
		if p.LocalURL != "" {
			t.Fatalf("LocalURL = %q, want empty", p.LocalURL)
		}
		b, _ := json.Marshal(p)
		var m map[string]string
		_ = json.Unmarshal(b, &m)
		if _, exists := m["local_url"]; exists {
			t.Fatalf("local_url should be omitted for loopback listener: %s", string(b))
		}
	})

	t.Run("0.0.0.0 without public-url sets both url and local_url to LAN URL", func(t *testing.T) {
		p := buildPairingPayload("0.0.0.0:8787", "", "tok123", fakeIP)
		if p.URL != "http://192.168.1.42:8787" || p.LocalURL != "http://192.168.1.42:8787" {
			t.Fatalf("got %+v", p)
		}
	})

	t.Run("explicit non-loopback IP sets local_url", func(t *testing.T) {
		p := buildPairingPayload("10.0.0.5:8787", "https://kitty.example.com", "tok123", fakeIP)
		if p.URL != "https://kitty.example.com" || p.LocalURL != "http://10.0.0.5:8787" {
			t.Fatalf("got %+v", p)
		}
	})

	t.Run("loopback without public-url keeps legacy url and omits local_url", func(t *testing.T) {
		p := buildPairingPayload("127.0.0.1:8787", "", "tok123", fakeIP)
		if p.URL != "http://192.168.1.42:8787" || p.LocalURL != "" {
			t.Fatalf("got %+v", p)
		}
	})
}

func TestEnvBool(t *testing.T) {
	t.Setenv("TEST_BOOL_TRUE", "true")
	t.Setenv("TEST_BOOL_ONE", "1")
	t.Setenv("TEST_BOOL_YES", "yes")
	t.Setenv("TEST_BOOL_FALSE", "false")
	t.Setenv("TEST_BOOL_INVALID", "maybe")

	if !envBool("TEST_BOOL_TRUE", false) {
		t.Fatal("expected true for 'true'")
	}
	if !envBool("TEST_BOOL_ONE", false) {
		t.Fatal("expected true for '1'")
	}
	if !envBool("TEST_BOOL_YES", false) {
		t.Fatal("expected true for 'yes'")
	}
	if envBool("TEST_BOOL_FALSE", true) {
		t.Fatal("expected false for 'false'")
	}
	if !envBool("TEST_BOOL_INVALID", true) {
		t.Fatal("expected fallback true for invalid value")
	}
	if envBool("TEST_BOOL_UNSET", false) {
		t.Fatal("expected fallback false for unset value")
	}
}

func TestResolveTunnelConfig(t *testing.T) {
	detected := func(path string) (string, string, bool) {
		if path != "~/.cloudflared/config.yml" {
			t.Errorf("unexpected detect path: %q", path)
		}
		return "my-tunnel-uuid", "kitty.example.com", true
	}
	notDetected := func(string) (string, string, bool) {
		return "", "", false
	}

	t.Run("auto-detects named tunnel and public URL when -tunnel is true", func(t *testing.T) {
		name, pub, auto := resolveTunnelConfig(true, "", "", detected)
		if !auto || name != "my-tunnel-uuid" || pub != "https://kitty.example.com" {
			t.Fatalf("got (%q, %q, %v), want (my-tunnel-uuid, https://kitty.example.com, true)", name, pub, auto)
		}
	})

	t.Run("preserves explicit -public-url when auto-detecting", func(t *testing.T) {
		name, pub, auto := resolveTunnelConfig(true, "", "https://custom.example.com/", detected)
		if !auto || name != "my-tunnel-uuid" || pub != "https://custom.example.com" {
			t.Fatalf("got (%q, %q, %v)", name, pub, auto)
		}
	})

	t.Run("explicit -tunnel-name skips auto-detect", func(t *testing.T) {
		called := false
		name, pub, auto := resolveTunnelConfig(true, "explicit-tun", "", func(string) (string, string, bool) {
			called = true
			return "other", "other.example.com", true
		})
		if called {
			t.Fatal("detectFn should not be called when -tunnel-name is set")
		}
		if auto || name != "explicit-tun" || pub != "" {
			t.Fatalf("got (%q, %q, %v)", name, pub, auto)
		}
	})

	t.Run("-tunnel=false skips auto-detect", func(t *testing.T) {
		called := false
		name, pub, auto := resolveTunnelConfig(false, "", "", func(string) (string, string, bool) {
			called = true
			return "other", "other.example.com", true
		})
		if called {
			t.Fatal("detectFn should not be called when -tunnel is false")
		}
		if auto || name != "" || pub != "" {
			t.Fatalf("got (%q, %q, %v)", name, pub, auto)
		}
	})

	t.Run("falls back to quick tunnel when no config detected", func(t *testing.T) {
		name, pub, auto := resolveTunnelConfig(true, "", "", notDetected)
		if auto || name != "" || pub != "" {
			t.Fatalf("got (%q, %q, %v), want empty/false", name, pub, auto)
		}
	})
}

func TestTailscalePort(t *testing.T) {
	if port, err := tailscalePort("127.0.0.1:9999", false, "", ""); err != nil || port != 9999 {
		t.Fatalf("wrong port %d: %v", port, err)
	}
	for _, tc := range []struct {
		addr            string
		tunnel          bool
		name, publicURL string
	}{
		{"0.0.0.0:8787", false, "", ""},
		{"[::]:8787", false, "", ""},
		{"127.0.0.1:8787", true, "", ""},
		{"127.0.0.1:8787", false, "cloudflare", ""},
		{"127.0.0.1:8787", false, "", "https://old.example.com"},
	} {
		if _, err := tailscalePort(tc.addr, tc.tunnel, tc.name, tc.publicURL); err == nil {
			t.Errorf("accepted conflicting Tailscale settings: %+v", tc)
		}
	}
}

func TestRotateAuthTokenServiceLifecycle(t *testing.T) {
	for _, state := range []service.State{service.Running, service.Loaded} {
		t.Run("restarts active service after rotating and migrates saved setup", func(t *testing.T) {
			isolateTestHome(t)
			oldTokenPath, err := tokenFilePath()
			if err != nil {
				t.Fatal(err)
			}
			if err := saveToken(oldTokenPath, "old-token-value"); err != nil {
				t.Fatal(err)
			}
			saved := []setupChoice{{Mode: lan, Port: "8787"}}
			if err := saveConnections("old-token-value", saved); err != nil {
				t.Fatal(err)
			}
			oldReg, err := registryFor("old-token-value")
			if err != nil {
				t.Fatal(err)
			}

			origInspect := inspectServiceFn
			origControl := controlServiceFn
			origStopBridges := stopSetupBridgesFn
			origGenerate := generateTokenFn
			t.Cleanup(func() {
				inspectServiceFn = origInspect
				controlServiceFn = origControl
				stopSetupBridgesFn = origStopBridges
				generateTokenFn = origGenerate
			})

			var events []string
			inspectServiceFn = func() service.State { return state }
			controlServiceFn = func(action string) error {
				events = append(events, "service:"+action)
				if action == startCommand {
					// Token and saved setup must already be updated before the service restarts.
					if got := existingToken(""); got == "old-token-value" || got == "" {
						t.Fatalf("service started before token was rotated: got %q", got)
					}
					migrated, err := savedConnections(existingToken(""))
					if err != nil || !reflect.DeepEqual(migrated, saved) {
						t.Fatalf("saved connections not migrated before service start: %+v (err=%v)", migrated, err)
					}
				}
				return nil
			}
			stopSetupBridgesFn = func(tok string) error {
				events = append(events, "stop-bridges:"+tok)
				return nil
			}
			generateTokenFn = func() (string, error) {
				events = append(events, "rotate")
				return generateToken()
			}

			newTok, err := rotateAuthToken()
			if err != nil {
				t.Fatalf("rotateAuthToken() error = %v", err)
			}
			if newTok == "" || newTok == "old-token-value" {
				t.Fatalf("unexpected rotated token %q", newTok)
			}
			wantEvents := []string{"service:stop", "stop-bridges:old-token-value", "rotate", "service:start"}
			if !reflect.DeepEqual(events, wantEvents) {
				t.Fatalf("events = %v, want %v", events, wantEvents)
			}
			if _, err := os.Stat(oldReg.choicesPath); !os.IsNotExist(err) {
				t.Fatalf("old saved connections file was not removed: err=%v", err)
			}
		})
	}

	t.Run("does not start stopped or uninstalled service", func(t *testing.T) {
		for _, state := range []service.State{service.Stopped, service.NotInstalled} {
			isolateTestHome(t)
			origInspect := inspectServiceFn
			origControl := controlServiceFn
			origStopBridges := stopSetupBridgesFn
			origGenerate := generateTokenFn
			t.Cleanup(func() {
				inspectServiceFn = origInspect
				controlServiceFn = origControl
				stopSetupBridgesFn = origStopBridges
				generateTokenFn = origGenerate
			})

			inspectServiceFn = func() service.State { return state }
			controlServiceFn = func(action string) error {
				t.Fatalf("unexpected service.Control(%q) for state %v", action, state)
				return nil
			}
			stopSetupBridgesFn = func(string) error { return nil }
			generateTokenFn = generateToken

			if tok, err := rotateAuthToken(); err != nil || tok == "" {
				t.Fatalf("rotateAuthToken() = (%q, %v)", tok, err)
			}
		}
	})

	t.Run("aborts rotation if stopping active service fails", func(t *testing.T) {
		isolateTestHome(t)
		origInspect := inspectServiceFn
		origControl := controlServiceFn
		origStopBridges := stopSetupBridgesFn
		origGenerate := generateTokenFn
		t.Cleanup(func() {
			inspectServiceFn = origInspect
			controlServiceFn = origControl
			stopSetupBridgesFn = origStopBridges
			generateTokenFn = origGenerate
		})

		stopErr := errors.New("launchctl bootout failed")
		inspectServiceFn = func() service.State { return service.Loaded }
		controlServiceFn = func(string) error { return stopErr }
		stopSetupBridgesFn = func(string) error {
			t.Fatal("stopSetupBridges should not run when service stop fails")
			return nil
		}
		generateTokenFn = func() (string, error) {
			t.Fatal("generateToken should not run when service stop fails")
			return "", nil
		}

		if _, err := rotateAuthToken(); !errors.Is(err, stopErr) {
			t.Fatalf("rotateAuthToken() error = %v, want %v", err, stopErr)
		}
	})
}

func TestRotateAuthTokenRecovery(t *testing.T) {
	origInspect, origControl := inspectServiceFn, controlServiceFn
	origStop, origGenerate := stopSetupBridgesFn, generateTokenFn
	t.Cleanup(func() {
		inspectServiceFn, controlServiceFn = origInspect, origControl
		stopSetupBridgesFn, generateTokenFn = origStop, origGenerate
	})

	for _, failure := range []string{"stop bridges", "generate", "migrate", "restart after failure"} {
		t.Run(failure, func(t *testing.T) {
			isolateTestHome(t)
			tokenPath, err := tokenFilePath()
			if err != nil {
				t.Fatal(err)
			}
			if err := saveToken(tokenPath, "old"); err != nil {
				t.Fatal(err)
			}
			saved := []setupChoice{{Mode: lan, Port: "8787"}}
			if err := saveConnections("old", saved); err != nil {
				t.Fatal(err)
			}
			if failure == "migrate" {
				// A directory at the destination prevents publishing the new setup.
				reg, err := registryFor("new")
				if err != nil {
					t.Fatal(err)
				}
				if err := os.Mkdir(reg.choicesPath, 0o700); err != nil {
					t.Fatal(err)
				}
			}

			cause, restartErr := errors.New("rotation failed"), errors.New("restart failed")
			var actions []string
			inspectServiceFn = func() service.State { return service.Loaded }
			controlServiceFn = func(action string) error {
				actions = append(actions, action)
				if action == startCommand {
					got, err := savedConnections(existingToken(""))
					if existingToken("") != "old" || err != nil || !reflect.DeepEqual(got, saved) {
						t.Fatalf("inconsistent setup on restart: %+v, %v", got, err)
					}
					if failure == "restart after failure" {
						return restartErr
					}
				}
				return nil
			}
			stopSetupBridgesFn = func(string) error {
				if failure == "stop bridges" || failure == "restart after failure" {
					return cause
				}
				return nil
			}
			generateTokenFn = func() (string, error) {
				if failure == "generate" {
					return "", cause
				}
				return "new", nil
			}
			token, err := rotateAuthToken()
			if token != "" || err == nil || (failure != "migrate" && !errors.Is(err, cause)) {
				t.Fatalf("unexpected rotation result: %q, %v", token, err)
			}
			if !reflect.DeepEqual(actions, []string{stopCommand, startCommand}) {
				t.Fatalf("service actions = %v", actions)
			}
			if failure == "restart after failure" && !errors.Is(err, restartErr) {
				t.Fatalf("missing restart error: %v", err)
			}
		})
	}
}
