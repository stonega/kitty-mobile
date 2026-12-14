package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/stonega/kitty-mobile/server/internal/api"
)

func TestStableDeviceAcrossConcurrentLaunchAndRotation(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", home)
	var wg sync.WaitGroup
	ids := make(chan string, 8)
	for i := 0; i < 8; i++ {
		wg.Go(func() {
			d, err := openDevice("initial")
			if err != nil {
				t.Error(err)
				return
			}
			ids <- d.id
		})
	}
	wg.Wait()
	close(ids)
	d, err := openDevice("rotated")
	if err != nil {
		t.Fatal(err)
	}
	for id := range ids {
		if id != d.id {
			t.Fatal("identity changed")
		}
	}
	key := filepath.Join(d.dir, "device.key")
	info, err := os.Stat(key)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("key permissions")
	}
	if err := os.WriteFile(key, []byte("broken"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := openDevice("rotated"); err == nil {
		t.Fatal("corrupt identity silently replaced")
	}
}

func TestLiveDeviceRouteSnapshot(t *testing.T) {
	m := testModel(t)
	open := func(token string) *device {
		d, err := openDevice(token)
		if err != nil {
			t.Fatal(err)
		}
		return d
	}
	a, b, unrelated := open(m.base.Token), open(m.base.Token), open("different")
	lan := "http://192.168.1.20:8787"
	named := "https://bridge.example.com"
	ts := "https://laptop.example.ts.net:9876"
	pair := pairingPayload{URL: named, LocalURL: lan, Token: m.base.Token, CloudflareNamed: []string{named}}
	ra, err := a.publish(pair, "")
	if err != nil {
		t.Fatal(err)
	}
	defer ra()
	rb, err := b.publish(pairingPayload{URL: ts}, "")
	if err != nil {
		t.Fatal(err)
	}
	defer rb()
	qr := a.enrich(pair)
	if fromTS := b.enrich(pairingPayload{URL: ts}); !slices.Equal(fromTS.CloudflareNamed, []string{named}) {
		t.Fatal("a named tunnel should be identified even when paired from Tailscale")
	}
	if qr.DeviceID != a.id || qr.Version != 2 || !slices.Equal(qr.Endpoints, []string{ts}) {
		t.Fatal("missing live pairing routes")
	}
	if len(unrelated.endpoints()) != 0 {
		t.Fatal("mixed tokens")
	}
	compact := compactPairing(qr)
	parts := strings.SplitN(compact, ":", 3)
	if len(parts) != 3 || parts[0] != "km2" || parts[2] != named+"|"+ts+"|"+lan {
		t.Fatal("compact bootstrap URL missing")
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil || hex.EncodeToString(raw) != qr.DeviceID+qr.Token {
		t.Fatal("compact identity does not round trip")
	}

	s := api.NewServer(api.Config{Token: m.base.Token, Connections: a})
	defer s.ClosePreviews()
	nonce := strings.Repeat("a", 64)
	challenge := func(origin, token string) *httptest.ResponseRecorder {
		mac := hmac.New(sha256.New, []byte(token))
		fmt.Fprintf(mac, "kitty-routes-v2\n%s\n%s", nonce, origin)
		body, _ := json.Marshal(routeChallenge{nonce, origin, hex.EncodeToString(mac.Sum(nil))})
		req := httptest.NewRequest("POST", "/api/connections", bytes.NewReader(body))
		rec := httptest.NewRecorder()
		s.ServeHTTP(rec, req)
		return rec
	}
	if r := challenge(lan, "different"); r.Code != http.StatusUnauthorized || strings.Contains(r.Body.String(), ts) {
		t.Fatal("unauthorized endpoint discovery")
	}
	if r := challenge("https://unknown.test", m.base.Token); r.Code != http.StatusNotFound {
		t.Fatal("signed an unrelated route")
	}
	r := challenge(lan, m.base.Token)
	var envelope struct{ Payload, Signature string }
	if r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &envelope) != nil || strings.Contains(r.Body.String(), m.base.Token) {
		t.Fatal("invalid snapshot")
	}
	sig, _ := hex.DecodeString(envelope.Signature)
	var snapshot struct {
		Named []string `json:"cloudflare_named"`
	}
	if json.Unmarshal([]byte(envelope.Payload), &snapshot) != nil || !slices.Equal(snapshot.Named, []string{named}) {
		t.Fatal("the signed snapshot should only identify the named tunnel")
	}
	pub, _ := hex.DecodeString(qr.DeviceID)
	if !ed25519.Verify(pub, []byte(envelope.Payload), sig) || !strings.Contains(envelope.Payload, ts) || !strings.Contains(envelope.Payload, nonce) {
		t.Fatal("incorrect signed routes")
	}
	rb()
	if slices.Contains(a.endpoints(), ts) || len(a.enrich(qr).Endpoints) != 0 {
		t.Fatal("dead tunnel still advertised")
	}
}
