package main

import (
	"encoding/json"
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
