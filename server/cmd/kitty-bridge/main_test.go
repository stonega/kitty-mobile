package main

import (
	"encoding/json"
	"net"
	"testing"
)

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
