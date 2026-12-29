package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/stonega/kitty-mobile/server/internal/backend"
	"github.com/stonega/kitty-mobile/server/internal/kitty"
)

type fakeTmuxProvider struct {
	mu           sync.Mutex
	socketKey    string
	screen       string
	scrollback   string
	sentTexts    []string
	sentKeys     [][]string
	colorCalls   int
	graphicCalls int
}

func (f *fakeTmuxProvider) Name() string                       { return "tmux" }
func (f *fakeTmuxProvider) Capabilities() backend.Capabilities { return backend.TmuxCapabilities() }
func (f *fakeTmuxProvider) Discover(_ context.Context) ([]string, error) {
	return []string{f.socketKey}, nil
}
func (f *fakeTmuxProvider) ValidateTarget(socket string) bool { return socket == f.socketKey }
func (f *fakeTmuxProvider) ListInstances(_ context.Context) ([]backend.Instance, error) {
	caps := backend.TmuxCapabilities()
	return []backend.Instance{{
		Socket:       f.socketKey,
		Name:         "tmux-default",
		Backend:      "tmux",
		Capabilities: &caps,
		OSWindows: []backend.OSWindow{{
			ID:        1,
			IsActive:  true,
			IsFocused: true,
			Tabs: []backend.Tab{{
				ID:        1,
				Title:     "ghostty",
				IsActive:  true,
				IsFocused: true,
				Windows: []backend.Window{{
					ID:                1,
					Title:             "codex",
					Cwd:               "/tmp/demo",
					Columns:           100,
					Lines:             30,
					PID:               4242,
					IsActive:          true,
					IsFocused:         true,
					InAlternateScreen: false,
				}},
			}},
		}},
	}}, nil
}
func (f *fakeTmuxProvider) GetWindowMeta(_ context.Context, _ string, id int) (*backend.Window, error) {
	return &backend.Window{
		ID:      id,
		Title:   "codex",
		Cwd:     "/tmp/demo",
		Columns: 100,
		Lines:   30,
		PID:     4242,
	}, nil
}
func (f *fakeTmuxProvider) GetText(_ context.Context, _ string, _ int, extent string, ansi, cursor bool) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if extent == "all" {
		return f.scrollback, nil
	}
	if ansi && cursor {
		return f.screen + "\x1b[1;9H\x1b[?25h", nil
	}
	return f.screen, nil
}
func (f *fakeTmuxProvider) SendText(_ context.Context, _ string, _ int, text string, _ string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sentTexts = append(f.sentTexts, text)
	return nil
}
func (f *fakeTmuxProvider) SendKey(_ context.Context, _ string, _ int, keys []string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sentKeys = append(f.sentKeys, keys)
	return nil
}
func (f *fakeTmuxProvider) FocusWindow(_ context.Context, _ string, _ int) error    { return nil }
func (f *fakeTmuxProvider) CloseWindow(_ context.Context, _ string, _ int) error    { return nil }
func (f *fakeTmuxProvider) FocusTab(_ context.Context, _ string, _ int) error       { return nil }
func (f *fakeTmuxProvider) CloseTab(_ context.Context, _ string, _ int) error       { return nil }
func (f *fakeTmuxProvider) SetWindowTitle(_ context.Context, _ string, _ int, _ string) error {
	return nil
}
func (f *fakeTmuxProvider) LaunchWindow(_ context.Context, _ string, _ backend.LaunchOptions) (int, error) {
	return 2, nil
}
func (f *fakeTmuxProvider) ScrollWindow(_ context.Context, _ string, _ int, _ any) error { return nil }
func (f *fakeTmuxProvider) GetColors(_ context.Context, _ string, _ int) (*backend.ThemeColors, error) {
	f.mu.Lock()
	f.colorCalls++
	f.mu.Unlock()
	return nil, backend.ErrUnsupported
}
func (f *fakeTmuxProvider) WatchGraphics(_ context.Context, _ string, _ int, _ func(*backend.Graphics) error) {
	f.mu.Lock()
	f.graphicCalls++
	f.mu.Unlock()
}

func TestMultiBackendHTTPAndWebSocket(t *testing.T) {
	dir := testTempDir(t)
	fk := startTestKitty(t, dir, "kitty-1")
	fk.colorsText = "background #111111\nforeground #eeeeee\n"

	ft := &fakeTmuxProvider{
		socketKey:  "tmux:/tmp/tmux-501/default",
		screen:     "\x1b[36mghostty$\x1b[0m ",
		scrollback: "older\n\x1b[36mghostty$\x1b[0m ",
	}
	mb := backend.NewMulti(kitty.NewBackend(filepath.Join(dir, "kitty-*")), ft)
	srv := NewServer(Config{
		Token:      "tok",
		SocketGlob: filepath.Join(dir, "kitty-*"),
		Backend:    mb,
		Version:    "0.24.0",
	})
	ts := httptest.NewServer(srv)
	defer ts.Close()

	// 1. /api/health reports backends
	res, err := http.Get(ts.URL + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	var health struct {
		OK       bool     `json:"ok"`
		Backends []string `json:"backends"`
	}
	_ = json.NewDecoder(res.Body).Decode(&health)
	res.Body.Close()
	if !health.OK || len(health.Backends) != 2 || health.Backends[0] != "kitty" || health.Backends[1] != "tmux" {
		t.Fatalf("unexpected health: %+v", health)
	}

	// 2. /api/metrics counts both backends
	req, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/metrics", nil)
	req.Header.Set("Authorization", "Bearer tok")
	res, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var metrics struct {
		DiscoveredSockets int      `json:"discovered_sockets"`
		Backends          []string `json:"backends"`
	}
	_ = json.NewDecoder(res.Body).Decode(&metrics)
	res.Body.Close()
	if metrics.DiscoveredSockets != 2 || len(metrics.Backends) != 2 {
		t.Fatalf("unexpected metrics: %+v", metrics)
	}

	// 3. /api/sessions returns both Kitty and tmux with backend + capabilities
	req, _ = http.NewRequest(http.MethodGet, ts.URL+"/api/sessions", nil)
	req.Header.Set("Authorization", "Bearer tok")
	res, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var sess struct {
		Instances []backend.Instance `json:"instances"`
	}
	_ = json.NewDecoder(res.Body).Decode(&sess)
	res.Body.Close()
	if len(sess.Instances) != 2 {
		t.Fatalf("expected 2 instances, got %d", len(sess.Instances))
	}
	if sess.Instances[0].Backend != "kitty" || !sess.Instances[0].Capabilities.Graphics {
		t.Fatalf("unexpected kitty instance: %+v", sess.Instances[0])
	}
	if sess.Instances[1].Backend != "tmux" || sess.Instances[1].Capabilities.Graphics || sess.Instances[1].Capabilities.Colors || !sess.Instances[1].Capabilities.ANSICapture {
		t.Fatalf("unexpected tmux instance: %+v", sess.Instances[1])
	}

	// 4. /api/window/colors on tmux gracefully returns 200 with colors: null
	req, _ = http.NewRequest(http.MethodGet, ts.URL+"/api/window/colors?socket="+url.QueryEscape(ft.socketKey)+"&id=1", nil)
	req.Header.Set("Authorization", "Bearer tok")
	res, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var colResp map[string]any
	_ = json.NewDecoder(res.Body).Decode(&colResp)
	res.Body.Close()
	if res.StatusCode != http.StatusOK || colResp["colors"] != nil {
		t.Fatalf("expected 200 colors:nil for tmux, got %d %v", res.StatusCode, colResp)
	}

	// 5. WebSocket on tmux target streams ANSI + cursor and skips colors & graphics
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws/window?socket=" + url.QueryEscape(ft.socketKey) + "&id=1&token=tok&graphics=1"
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("ws dial: %v", err)
	}
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	var frame wsScreenMsg
	if err := conn.ReadJSON(&frame); err != nil {
		t.Fatalf("read ws frame: %v", err)
	}
	if frame.Type != "screen" || frame.Socket != ft.socketKey || !strings.Contains(frame.ANSI, "\x1b[?25h") {
		t.Fatalf("unexpected tmux ws frame: %+v", frame)
	}

	// Send text and key over WS
	if err := conn.WriteJSON(map[string]any{"type": "send_text", "text": "pwd", "submit": true}); err != nil {
		t.Fatalf("write send_text: %v", err)
	}
	// Request scrollback over WS
	if err := conn.WriteJSON(map[string]any{"type": "get_scrollback", "max_lines": 100}); err != nil {
		t.Fatalf("write get_scrollback: %v", err)
	}
	deadline := time.Now().Add(2 * time.Second)
	gotScrollback := false
	for time.Now().Before(deadline) {
		_ = conn.SetReadDeadline(deadline)
		var msg map[string]any
		if err := conn.ReadJSON(&msg); err != nil {
			t.Fatalf("read ws msg: %v", err)
		}
		if msg["type"] == "scrollback" {
			if ansi, _ := msg["ansi"].(string); strings.Contains(ansi, "older") {
				gotScrollback = true
				break
			}
		}
	}
	if !gotScrollback {
		t.Fatal("did not receive tmux scrollback frame")
	}

	ft.mu.Lock()
	defer ft.mu.Unlock()
	if ft.colorCalls != 0 || ft.graphicCalls != 0 {
		t.Fatalf("expected 0 color/graphics calls on tmux, got colors=%d graphics=%d", ft.colorCalls, ft.graphicCalls)
	}
	if len(ft.sentTexts) == 0 || ft.sentTexts[0] != "pwd" {
		t.Fatalf("expected sent text 'pwd', got %v", ft.sentTexts)
	}
}
