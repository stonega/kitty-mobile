package api

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/stonega/kitty-mobile/server/internal/kitty"
)

const (
	testDCSPrefix = "\x1bP@kitty-cmd"
	testDCSSuffix = "\x1b\\"
)

type fakeRCRequest struct {
	Cmd     string         `json:"cmd"`
	Version []int          `json:"version"`
	Payload map[string]any `json:"payload"`
}

type fakeKitty struct {
	socketPath string
	ln         net.Listener

	mu           sync.Mutex
	screenText   string
	scrollback   string
	windows      []kitty.Window
	colorsText   string
	windowColors    map[string]string
	getTextDelay    time.Duration
	scrollbackDelay time.Duration
	requests        []fakeRCRequest
	nextLaunch   int
	closedIDs      []int
	focusedIDs     []int
	focusedTabMatches []string
	closedTabMatches  []string
	sentKeys     [][]string
	sentTexts    []string
	setTitles    []struct {
		Match string
		Title string
	}
	scrollCalls []struct {
		Match  string
		Amount []any
	}
}

func startTestKitty(t *testing.T, dir, name string) *fakeKitty {
	t.Helper()
	sockPath := filepath.Join(dir, name)
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatalf("listen unix %s: %v", sockPath, err)
	}
	fk := &fakeKitty{
		socketPath: sockPath,
		ln:         ln,
		screenText: "\x1b[32mprompt$\x1b[0m ",
		scrollback: "line1\nline2\nprompt$ ",
		nextLaunch: 100,
	}
	go fk.serve()
	t.Cleanup(func() {
		_ = ln.Close()
		_ = os.Remove(sockPath)
	})
	return fk
}

func (f *fakeKitty) setScreen(s string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.screenText = s
}

func (f *fakeKitty) serve() {
	prefix := []byte(testDCSPrefix)
	suffix := []byte(testDCSSuffix)
	for {
		conn, err := f.ln.Accept()
		if err != nil {
			return
		}
		go func(c net.Conn) {
			defer c.Close()
			_ = c.SetDeadline(time.Now().Add(3 * time.Second))
			var buf bytes.Buffer
			tmp := make([]byte, 8192)
			for {
				n, rerr := c.Read(tmp)
				if n > 0 {
					buf.Write(tmp[:n])
					if bytes.Contains(buf.Bytes(), suffix) {
						break
					}
				}
				if rerr != nil {
					break
				}
			}
			raw := buf.Bytes()
			start := bytes.Index(raw, prefix)
			end := bytes.LastIndex(raw, suffix)
			if start == -1 || end == -1 || end <= start+len(prefix) {
				return
			}
			var req fakeRCRequest
			if err := json.Unmarshal(raw[start+len(prefix):end], &req); err != nil {
				return
			}

			resp := f.handle(req)
			body, _ := json.Marshal(resp)
			var out bytes.Buffer
			out.WriteString(testDCSPrefix)
			out.Write(body)
			out.WriteString(testDCSSuffix)
			_, _ = c.Write(out.Bytes())
		}(conn)
	}
}

func (f *fakeKitty) handle(req fakeRCRequest) map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.requests = append(f.requests, req)

	switch req.Cmd {
	case "ls":
		wins := f.windows
		if len(wins) == 0 {
			wins = []kitty.Window{
				{
					ID:      7,
					Title:   "zsh",
					Cwd:     "/tmp/work",
					Columns: 100,
					Lines:   30,
					PID:     555,
				},
			}
		}
		osWins := []kitty.OSWindow{
			{
				ID:        1,
				IsActive:  true,
				IsFocused: true,
				Tabs: []kitty.Tab{
					{
						ID:        1,
						Title:     "shell",
						IsActive:  true,
						IsFocused: true,
						Layout:    "tall",
						Windows:   wins,
					},
				},
			},
		}
		b, _ := json.Marshal(osWins)
		return map[string]any{"ok": true, "data": string(b)}

	case "get-text":
		delay := f.getTextDelay
		if req.Payload["extent"] == "all" && f.scrollbackDelay > 0 {
			delay = f.scrollbackDelay
		}
		if delay > 0 {
			f.mu.Unlock()
			time.Sleep(delay)
			f.mu.Lock()
		}
		if match, _ := req.Payload["match"].(string); match == "id:999" {
			return map[string]any{"ok": false, "error": "no such window"}
		}
		if req.Payload["extent"] == "all" {
			return map[string]any{"ok": true, "data": f.scrollback}
		}
		return map[string]any{"ok": true, "data": f.screenText}

	case "send-text":
		if match, _ := req.Payload["match"].(string); match == "id:999" {
			return map[string]any{"ok": false, "error": "no such window"}
		}
		if d, ok := req.Payload["data"].(string); ok {
			f.sentTexts = append(f.sentTexts, d)
		}
		return map[string]any{"ok": true}

	case "send-key":
		if match, _ := req.Payload["match"].(string); match == "id:999" {
			return map[string]any{"ok": false, "error": "no such window"}
		}
		if ks, ok := req.Payload["keys"].([]any); ok {
			var list []string
			for _, k := range ks {
				if s, ok := k.(string); ok {
					list = append(list, s)
				}
			}
			f.sentKeys = append(f.sentKeys, list)
		}
		return map[string]any{"ok": true}

	case "focus-window":
		f.focusedIDs = append(f.focusedIDs, 7)
		return map[string]any{"ok": true}

	case "launch":
		id := f.nextLaunch
		f.nextLaunch++
		return map[string]any{"ok": true, "data": id}

	case "close-window":
		f.closedIDs = append(f.closedIDs, 7)
		return map[string]any{"ok": true}

	case "focus-tab":
		match, _ := req.Payload["match"].(string)
		if match == "id:999" {
			return map[string]any{"ok": false, "error": "no such tab"}
		}
		f.focusedTabMatches = append(f.focusedTabMatches, match)
		return map[string]any{"ok": true}

	case "close-tab":
		match, _ := req.Payload["match"].(string)
		if match == "id:999" {
			return map[string]any{"ok": false, "error": "no such tab"}
		}
		f.closedTabMatches = append(f.closedTabMatches, match)
		return map[string]any{"ok": true}

	case "set-window-title":
		match, _ := req.Payload["match"].(string)
		title, _ := req.Payload["title"].(string)
		if match == "id:999" {
			return map[string]any{"ok": false, "error": "no such window"}
		}
		f.setTitles = append(f.setTitles, struct {
			Match string
			Title string
		}{Match: match, Title: title})
		return map[string]any{"ok": true}

	case "scroll-window":
		match, _ := req.Payload["match"].(string)
		if match == "id:999" {
			return map[string]any{"ok": false, "error": "no such window"}
		}
		amt, _ := req.Payload["amount"].([]any)
		f.scrollCalls = append(f.scrollCalls, struct {
			Match  string
			Amount []any
		}{Match: match, Amount: amt})
		return map[string]any{"ok": true}

	case "get-colors":
		match, _ := req.Payload["match"].(string)
		if match == "id:999" {
			return map[string]any{"ok": false, "error": "no such window"}
		}
		if f.windowColors != nil {
			if raw, ok := f.windowColors[match]; ok {
				return map[string]any{"ok": true, "data": raw}
			}
		}
		if f.colorsText != "" {
			return map[string]any{"ok": true, "data": f.colorsText}
		}
		return map[string]any{
			"ok": true,
			"data": "foreground #cdd6f4\nbackground #1e1e2e\ncursor #f5e0dc\n" +
				"active_tab_background #cba6f7\nactive_tab_foreground #11111b\nactive_border_color #b4befe\n",
		}

	default:
		return map[string]any{"ok": false, "error": "unknown command"}
	}
}

func testTempDir(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "km-api-*")
	if err != nil {
		t.Fatalf("mkdirtemp: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return dir
}

func TestAuthMiddlewareAndCORS(t *testing.T) {
	dir := testTempDir(t)
	_ = startTestKitty(t, dir, "kitty-1")
	srv := NewServer(Config{
		Token:      "super-secret-token",
		SocketGlob: filepath.Join(dir, "kitty-*"),
		Version:    "1.2.3",
	})

	t.Run("health does not require auth", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusOK {
			t.Fatalf("got status %d, want 200", rr.Code)
		}
		var body map[string]any
		if err := json.Unmarshal(rr.Body.Bytes(), &body); err != nil {
			t.Fatalf("unmarshal health: %v", err)
		}
		if body["ok"] != true || body["version"] != "1.2.3" {
			t.Fatalf("unexpected health body: %+v", body)
		}
	})

	t.Run("CORS preflight returns 204", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodOptions, "/api/sessions", nil)
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusNoContent {
			t.Fatalf("got status %d, want 204", rr.Code)
		}
		if rr.Header().Get("Access-Control-Allow-Origin") != "*" {
			t.Fatalf("missing CORS header")
		}
	})

	t.Run("missing token returns 401", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/sessions", nil)
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("got status %d, want 401", rr.Code)
		}
	})

	t.Run("wrong token returns 401", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/sessions", nil)
		req.Header.Set("Authorization", "Bearer super-secret-tokeN")
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("got status %d, want 401", rr.Code)
		}
	})

	t.Run("valid Bearer header returns 200", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/sessions", nil)
		req.Header.Set("Authorization", "Bearer super-secret-token")
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusOK {
			t.Fatalf("got status %d, want 200: %s", rr.Code, rr.Body.String())
		}
	})

	t.Run("valid query token returns 200", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/sessions?token=super-secret-token", nil)
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusOK {
			t.Fatalf("got status %d, want 200: %s", rr.Code, rr.Body.String())
		}
	})

	t.Run("wrong query token returns 401", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/sessions?token=wrong", nil)
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("got status %d, want 401", rr.Code)
		}
	})

	t.Run("metrics requires auth", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/metrics", nil)
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("metrics without token: got %d, want 401", rr.Code)
		}

		req = httptest.NewRequest(http.MethodGet, "/api/metrics", nil)
		req.Header.Set("Authorization", "Bearer super-secret-token")
		rr = httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusOK {
			t.Fatalf("metrics with token: got %d, want 200", rr.Code)
		}
	})

	t.Run("window title requires auth", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/window/title", strings.NewReader(`{}`))
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("window title without token: got %d, want 401", rr.Code)
		}
	})

	t.Run("window image requires auth", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/window/image", strings.NewReader(`{}`))
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("window image without token: got %d, want 401", rr.Code)
		}
	})

	t.Run("window file requires auth", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/window/file", strings.NewReader(`{}`))
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("window file without token: got %d, want 401", rr.Code)
		}
	})

	t.Run("window clear requires auth", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/window/clear", strings.NewReader(`{}`))
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("window clear without token: got %d, want 401", rr.Code)
		}
	})

	t.Run("window scroll requires auth", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/window/scroll", strings.NewReader(`{}`))
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("window scroll without token: got %d, want 401", rr.Code)
		}
	})

	t.Run("window plain requires auth", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/window/plain?socket=/tmp/kitty-1&id=1", nil)
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("window plain without token: got %d, want 401", rr.Code)
		}
	})

	t.Run("window export requires auth", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/window/export?socket=/tmp/kitty-1&id=1", nil)
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("window export without token: got %d, want 401", rr.Code)
		}
	})

	t.Run("windows broadcast requires auth", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/windows/broadcast", strings.NewReader(`{}`))
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("windows broadcast without token: got %d, want 401", rr.Code)
		}
	})

	t.Run("tab focus requires auth", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/tab/focus", strings.NewReader(`{}`))
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("tab focus without token: got %d, want 401", rr.Code)
		}
	})

	t.Run("tab close requires auth", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/tab/close", strings.NewReader(`{}`))
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("tab close without token: got %d, want 401", rr.Code)
		}
	})

	t.Run("theme requires auth", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/theme", nil)
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("theme without token: got %d, want 401", rr.Code)
		}

		req = httptest.NewRequest(http.MethodGet, "/api/theme", nil)
		req.Header.Set("Authorization", "Bearer super-secret-token")
		rr = httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusOK {
			t.Fatalf("theme with token: got %d, want 200", rr.Code)
		}
	})
}

func TestHTTPEndpointsAndValidation(t *testing.T) {
	dir := testTempDir(t)
	fk := startTestKitty(t, dir, "kitty-main")
	outside := startTestKitty(t, dir, "other-sock")

	const tok = "test-tok"
	srv := NewServer(Config{
		Token:      tok,
		SocketGlob: filepath.Join(dir, "kitty-*"),
		Version:    "0.2.0",
	})

	doReq := func(method, target string, payload any) *httptest.ResponseRecorder {
		var body *bytes.Reader
		if payload != nil {
			b, _ := json.Marshal(payload)
			body = bytes.NewReader(b)
		} else {
			body = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, target, body)
		req.Header.Set("Authorization", "Bearer "+tok)
		if payload != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		return rr
	}

	t.Run("GET /api/sessions", func(t *testing.T) {
		rr := doReq(http.MethodGet, "/api/sessions", nil)
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		var resp struct {
			Instances       []kitty.Instance `json:"instances"`
			Timestamp       int64            `json:"timestamp"`
			ServerVersion   string           `json:"server_version"`
			ActiveWSClients int64            `json:"active_ws_clients"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if len(resp.Instances) != 1 || resp.Instances[0].Socket != fk.socketPath {
			t.Fatalf("unexpected instances: %+v", resp.Instances)
		}
		if resp.ServerVersion != "0.2.0" {
			t.Fatalf("got server_version %q, want %q", resp.ServerVersion, "0.2.0")
		}
		if resp.ActiveWSClients != 0 {
			t.Fatalf("got active_ws_clients %d, want 0", resp.ActiveWSClients)
		}
		if resp.Timestamp <= 0 {
			t.Fatalf("expected positive timestamp, got %d", resp.Timestamp)
		}
	})

	t.Run("GET /api/metrics", func(t *testing.T) {
		rr := doReq(http.MethodGet, "/api/metrics", nil)
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		var resp struct {
			Version           string `json:"version"`
			UptimeSec         int64  `json:"uptime_sec"`
			ActiveWSClients   int64  `json:"active_ws_clients"`
			DiscoveredSockets int    `json:"discovered_sockets"`
			Timestamp         int64  `json:"timestamp"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal metrics: %v", err)
		}
		if resp.Version != "0.2.0" {
			t.Fatalf("got version %q, want %q", resp.Version, "0.2.0")
		}
		if resp.UptimeSec < 0 {
			t.Fatalf("expected non-negative uptime_sec, got %d", resp.UptimeSec)
		}
		if resp.ActiveWSClients != 0 {
			t.Fatalf("got active_ws_clients %d, want 0", resp.ActiveWSClients)
		}
		if resp.DiscoveredSockets != 1 {
			t.Fatalf("got discovered_sockets %d, want 1", resp.DiscoveredSockets)
		}
		if resp.Timestamp <= 0 {
			t.Fatalf("expected positive timestamp, got %d", resp.Timestamp)
		}
	})

	t.Run("GET /api/window/text and validation", func(t *testing.T) {
		q := url.Values{}
		q.Set("socket", fk.socketPath)
		q.Set("id", "7")
		rr := doReq(http.MethodGet, "/api/window/text?"+q.Encode(), nil)
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		var resp map[string]any
		_ = json.Unmarshal(rr.Body.Bytes(), &resp)
		if resp["text"] != "\x1b[32mprompt$\x1b[0m " || resp["title"] != "zsh" || resp["cwd"] != "/tmp/work" {
			t.Fatalf("unexpected text resp: %+v", resp)
		}

		// Disallowed socket -> 400
		q.Set("socket", outside.socketPath)
		rr = doReq(http.MethodGet, "/api/window/text?"+q.Encode(), nil)
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("disallowed socket: got %d, want 400", rr.Code)
		}

		// Invalid id -> 400
		q.Set("socket", fk.socketPath)
		q.Set("id", "0")
		rr = doReq(http.MethodGet, "/api/window/text?"+q.Encode(), nil)
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("invalid id 0: got %d, want 400", rr.Code)
		}
	})

	t.Run("POST /api/window/text", func(t *testing.T) {
		rr := doReq(http.MethodPost, "/api/window/text", map[string]any{
			"socket": fk.socketPath,
			"id":     7,
			"text":   "line1\nline2",
			"submit": true,
		})
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		fk.mu.Lock()
		gotTexts := len(fk.sentTexts)
		gotKeys := len(fk.sentKeys)
		fk.mu.Unlock()
		if gotTexts == 0 || gotKeys == 0 {
			t.Fatalf("expected send-text and submit enter key, got texts=%d keys=%d", gotTexts, gotKeys)
		}
	})

	t.Run("single-line prompt paste and optional Enter", func(t *testing.T) {
		for _, submit := range []bool{true, false} {
			fk.mu.Lock()
			start := len(fk.requests)
			fk.mu.Unlock()
			rr := doReq(http.MethodPost, "/api/window/text", map[string]any{
				"socket":          fk.socketPath,
				"id":              7,
				"text":            "检查日志。",
				"bracketed_paste": "auto",
				"submit":          submit,
			})
			if rr.Code != http.StatusOK {
				t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
			}
			fk.mu.Lock()
			calls := append([]fakeRCRequest(nil), fk.requests[start:]...)
			fk.mu.Unlock()
			want := 1
			if submit {
				want++
			}
			if len(calls) != want || calls[0].Cmd != "send-text" || calls[0].Payload["bracketed_paste"] != "auto" {
				t.Fatalf("submit=%v: unexpected paste sequence: %+v", submit, calls)
			}
			if submit {
				keys, _ := calls[1].Payload["keys"].([]any)
				if calls[1].Cmd != "send-key" || len(keys) != 1 || keys[0] != "enter" {
					t.Fatalf("expected a single Enter after the paste: %+v", calls)
				}
			}
		}
	})

	t.Run("POST /api/window/key", func(t *testing.T) {
		rr := doReq(http.MethodPost, "/api/window/key", map[string]any{
			"socket": fk.socketPath,
			"id":     7,
			"keys":   []string{"ctrl+c"},
		})
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
	})

	t.Run("POST /api/window/focus", func(t *testing.T) {
		rr := doReq(http.MethodPost, "/api/window/focus", map[string]any{
			"socket": fk.socketPath,
			"id":     7,
		})
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		fk.mu.Lock()
		nFocused := len(fk.focusedIDs)
		fk.mu.Unlock()
		if nFocused != 1 {
			t.Fatalf("expected 1 focus call, got %d", nFocused)
		}
	})

	t.Run("POST /api/window/launch", func(t *testing.T) {
		rr := doReq(http.MethodPost, "/api/window/launch", map[string]any{
			"socket":           fk.socketPath,
			"source_window_id": 7,
			"cwd":              "/tmp/work tree",
			"title":            "build",
			"type":             "tab",
		})
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		var resp struct {
			OK bool `json:"ok"`
			ID int  `json:"id"`
		}
		_ = json.Unmarshal(rr.Body.Bytes(), &resp)
		if !resp.OK || resp.ID != 100 {
			t.Fatalf("unexpected launch resp: %+v", resp)
		}
		fk.mu.Lock()
		launch := fk.requests[len(fk.requests)-1]
		fk.mu.Unlock()
		if launch.Cmd != "launch" || launch.Payload["type"] != "tab" || launch.Payload["match"] != "window_id:7" ||
			launch.Payload["source_window"] != "id:7" || launch.Payload["cwd"] != "/tmp/work tree" {
			t.Fatalf("unexpected tab target or directory: %+v", launch)
		}

		rr = doReq(http.MethodPost, "/api/window/launch", map[string]any{
			"socket":           fk.socketPath,
			"source_window_id": 7,
			"cwd":              "/tmp/work tree",
			"title":            "desktop",
			"type":             "os-window",
		})
		if rr.Code != http.StatusOK {
			t.Fatalf("desktop window status %d: %s", rr.Code, rr.Body.String())
		}
		fk.mu.Lock()
		launch = fk.requests[len(fk.requests)-1]
		fk.mu.Unlock()
		if launch.Cmd != "launch" || launch.Payload["type"] != "os-window" ||
			launch.Payload["source_window"] != "id:7" || launch.Payload["cwd"] != "/tmp/work tree" ||
			launch.Payload["window_title"] != "desktop" {
			t.Fatalf("unexpected desktop window launch: %+v", launch)
		}

		rr = doReq(http.MethodPost, "/api/window/launch", map[string]any{
			"socket":           fk.socketPath,
			"source_window_id": -1,
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("invalid source window id: got %d, want 400", rr.Code)
		}

		// Split pane launch with location=hsplit and vsplit
		for _, loc := range []string{"hsplit", "vsplit"} {
			fk.mu.Lock()
			fk.requests = nil
			fk.mu.Unlock()

			rr = doReq(http.MethodPost, "/api/window/launch", map[string]any{
				"socket":   fk.socketPath,
				"cwd":      "/tmp",
				"title":    "split-" + loc,
				"type":     "window",
				"location": loc,
			})
			if rr.Code != http.StatusOK {
				t.Fatalf("launch location=%s status %d: %s", loc, rr.Code, rr.Body.String())
			}
			fk.mu.Lock()
			var launchReq *fakeRCRequest
			for i := range fk.requests {
				if fk.requests[i].Cmd == "launch" {
					r := fk.requests[i]
					launchReq = &r
					break
				}
			}
			fk.mu.Unlock()
			if launchReq == nil || launchReq.Payload["type"] != "window" || launchReq.Payload["location"] != loc {
				t.Fatalf("expected pane launch with location=%q, got %+v", loc, launchReq)
			}
		}

		// Invalid location -> 400
		rr = doReq(http.MethodPost, "/api/window/launch", map[string]any{
			"socket":   fk.socketPath,
			"location": "diagonal",
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("invalid launch location: got %d, want 400", rr.Code)
		}

		// Invalid type -> 400
		rr = doReq(http.MethodPost, "/api/window/launch", map[string]any{
			"socket": fk.socketPath,
			"type":   "overlay",
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("invalid launch type: got %d, want 400", rr.Code)
		}

		// Disallowed socket -> 400
		rr = doReq(http.MethodPost, "/api/window/launch", map[string]any{
			"socket": outside.socketPath,
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("disallowed socket: got %d, want 400", rr.Code)
		}
	})

	t.Run("POST /api/window/close", func(t *testing.T) {
		rr := doReq(http.MethodPost, "/api/window/close", map[string]any{
			"socket": fk.socketPath,
			"id":     7,
		})
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		fk.mu.Lock()
		nClosed := len(fk.closedIDs)
		fk.mu.Unlock()
		if nClosed != 1 {
			t.Fatalf("expected 1 close call, got %d", nClosed)
		}

		// Invalid id -> 400
		rr = doReq(http.MethodPost, "/api/window/close", map[string]any{
			"socket": fk.socketPath,
			"id":     -1,
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("invalid id: got %d, want 400", rr.Code)
		}
	})

	t.Run("POST /api/tab/focus", func(t *testing.T) {
		rr := doReq(http.MethodPost, "/api/tab/focus", map[string]any{
			"socket": fk.socketPath,
			"id":     3,
		})
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		var resp map[string]any
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal tab focus resp: %v", err)
		}
		if resp["ok"] != true {
			t.Fatalf("expected ok=true, got %+v", resp)
		}
		fk.mu.Lock()
		gotMatches := append([]string(nil), fk.focusedTabMatches...)
		fk.mu.Unlock()
		if len(gotMatches) != 1 || gotMatches[0] != "id:3" {
			t.Fatalf("unexpected focus-tab calls: %+v", gotMatches)
		}

		// Invalid id -> 400
		rr = doReq(http.MethodPost, "/api/tab/focus", map[string]any{
			"socket": fk.socketPath,
			"id":     0,
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("invalid id 0: got %d, want 400", rr.Code)
		}

		// Disallowed socket -> 400
		rr = doReq(http.MethodPost, "/api/tab/focus", map[string]any{
			"socket": outside.socketPath,
			"id":     3,
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("disallowed socket: got %d, want 400", rr.Code)
		}

		// Invalid JSON -> 400
		badReq := httptest.NewRequest(http.MethodPost, "/api/tab/focus", strings.NewReader("{bad"))
		badReq.Header.Set("Authorization", "Bearer "+tok)
		badRR := httptest.NewRecorder()
		srv.ServeHTTP(badRR, badReq)
		if badRR.Code != http.StatusBadRequest {
			t.Fatalf("invalid json: got %d, want 400", badRR.Code)
		}

		// Kitty RC error -> 502
		rr = doReq(http.MethodPost, "/api/tab/focus", map[string]any{
			"socket": fk.socketPath,
			"id":     999,
		})
		if rr.Code != http.StatusBadGateway {
			t.Fatalf("kitty error: got %d, want 502", rr.Code)
		}
	})

	t.Run("POST /api/tab/close", func(t *testing.T) {
		rr := doReq(http.MethodPost, "/api/tab/close", map[string]any{
			"socket": fk.socketPath,
			"id":     3,
		})
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		var resp map[string]any
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal tab close resp: %v", err)
		}
		if resp["ok"] != true {
			t.Fatalf("expected ok=true, got %+v", resp)
		}
		fk.mu.Lock()
		gotMatches := append([]string(nil), fk.closedTabMatches...)
		fk.mu.Unlock()
		if len(gotMatches) != 1 || gotMatches[0] != "id:3" {
			t.Fatalf("unexpected close-tab calls: %+v", gotMatches)
		}

		// Invalid id -> 400
		rr = doReq(http.MethodPost, "/api/tab/close", map[string]any{
			"socket": fk.socketPath,
			"id":     -1,
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("invalid id -1: got %d, want 400", rr.Code)
		}

		// Disallowed socket -> 400
		rr = doReq(http.MethodPost, "/api/tab/close", map[string]any{
			"socket": outside.socketPath,
			"id":     3,
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("disallowed socket: got %d, want 400", rr.Code)
		}

		// Invalid JSON -> 400
		badReq := httptest.NewRequest(http.MethodPost, "/api/tab/close", strings.NewReader("{bad"))
		badReq.Header.Set("Authorization", "Bearer "+tok)
		badRR := httptest.NewRecorder()
		srv.ServeHTTP(badRR, badReq)
		if badRR.Code != http.StatusBadRequest {
			t.Fatalf("invalid json: got %d, want 400", badRR.Code)
		}

		// Kitty RC error -> 502
		rr = doReq(http.MethodPost, "/api/tab/close", map[string]any{
			"socket": fk.socketPath,
			"id":     999,
		})
		if rr.Code != http.StatusBadGateway {
			t.Fatalf("kitty error: got %d, want 502", rr.Code)
		}
	})

	t.Run("POST /api/window/title", func(t *testing.T) {
		rr := doReq(http.MethodPost, "/api/window/title", map[string]any{
			"socket": fk.socketPath,
			"id":     7,
			"title":  "backend-logs",
		})
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		var resp map[string]any
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal title resp: %v", err)
		}
		if resp["ok"] != true {
			t.Fatalf("expected ok=true, got %+v", resp)
		}
		fk.mu.Lock()
		gotTitles := append([]struct{ Match, Title string }(nil), fk.setTitles...)
		fk.mu.Unlock()
		if len(gotTitles) != 1 || gotTitles[0].Match != "id:7" || gotTitles[0].Title != "backend-logs" {
			t.Fatalf("unexpected set-window-title calls: %+v", gotTitles)
		}

		// Invalid id -> 400
		rr = doReq(http.MethodPost, "/api/window/title", map[string]any{
			"socket": fk.socketPath,
			"id":     0,
			"title":  "x",
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("invalid id 0: got %d, want 400", rr.Code)
		}

		// Disallowed socket -> 400
		rr = doReq(http.MethodPost, "/api/window/title", map[string]any{
			"socket": outside.socketPath,
			"id":     7,
			"title":  "x",
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("disallowed socket: got %d, want 400", rr.Code)
		}

		// Invalid JSON -> 400
		badReq := httptest.NewRequest(http.MethodPost, "/api/window/title", strings.NewReader("{bad"))
		badReq.Header.Set("Authorization", "Bearer "+tok)
		badRR := httptest.NewRecorder()
		srv.ServeHTTP(badRR, badReq)
		if badRR.Code != http.StatusBadRequest {
			t.Fatalf("invalid json: got %d, want 400", badRR.Code)
		}

		// Kitty RC error -> 502
		rr = doReq(http.MethodPost, "/api/window/title", map[string]any{
			"socket": fk.socketPath,
			"id":     999,
			"title":  "missing",
		})
		if rr.Code != http.StatusBadGateway {
			t.Fatalf("kitty error: got %d, want 502", rr.Code)
		}
	})

	t.Run("POST /api/window/clear", func(t *testing.T) {
		fk.mu.Lock()
		beforeKeys := len(fk.sentKeys)
		fk.mu.Unlock()

		rr := doReq(http.MethodPost, "/api/window/clear", map[string]any{
			"socket": fk.socketPath,
			"id":     7,
		})
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		var resp map[string]any
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal clear resp: %v", err)
		}
		if resp["ok"] != true {
			t.Fatalf("expected ok=true, got %+v", resp)
		}

		fk.mu.Lock()
		newKeys := fk.sentKeys[beforeKeys:]
		fk.mu.Unlock()
		if len(newKeys) != 1 || len(newKeys[0]) != 1 || newKeys[0][0] != "ctrl+l" {
			t.Fatalf("expected send-key [ctrl+l], got %+v", newKeys)
		}

		// Invalid id -> 400
		rr = doReq(http.MethodPost, "/api/window/clear", map[string]any{
			"socket": fk.socketPath,
			"id":     0,
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("invalid id 0: got %d, want 400", rr.Code)
		}

		// Disallowed socket -> 400
		rr = doReq(http.MethodPost, "/api/window/clear", map[string]any{
			"socket": outside.socketPath,
			"id":     7,
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("disallowed socket: got %d, want 400", rr.Code)
		}

		// Invalid JSON -> 400
		badReq := httptest.NewRequest(http.MethodPost, "/api/window/clear", strings.NewReader("{bad"))
		badReq.Header.Set("Authorization", "Bearer "+tok)
		badRR := httptest.NewRecorder()
		srv.ServeHTTP(badRR, badReq)
		if badRR.Code != http.StatusBadRequest {
			t.Fatalf("invalid json: got %d, want 400", badRR.Code)
		}

		// Kitty RC error -> 502
		rr = doReq(http.MethodPost, "/api/window/clear", map[string]any{
			"socket": fk.socketPath,
			"id":     999,
		})
		if rr.Code != http.StatusBadGateway {
			t.Fatalf("kitty error: got %d, want 502", rr.Code)
		}
	})

	t.Run("POST /api/window/scroll", func(t *testing.T) {
		fk.mu.Lock()
		fk.scrollCalls = nil
		fk.mu.Unlock()

		validCases := []struct {
			amount any
			want   []any
		}{
			{amount: "page_up", want: []any{"page_up"}},
			{amount: "page_down", want: []any{"page_down"}},
			{amount: "home", want: []any{"start"}},
			{amount: "end", want: []any{"end"}},
			{amount: 12, want: []any{float64(12), "v"}},
			{amount: -4, want: []any{float64(-4), "v"}},
		}
		for _, tc := range validCases {
			rr := doReq(http.MethodPost, "/api/window/scroll", map[string]any{
				"socket": fk.socketPath,
				"id":     7,
				"amount": tc.amount,
			})
			if rr.Code != http.StatusOK {
				t.Fatalf("scroll(%v) status %d: %s", tc.amount, rr.Code, rr.Body.String())
			}
			var resp map[string]any
			if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
				t.Fatalf("unmarshal scroll resp: %v", err)
			}
			if resp["ok"] != true {
				t.Fatalf("expected ok=true, got %+v", resp)
			}
		}

		fk.mu.Lock()
		calls := append([]struct {
			Match  string
			Amount []any
		}(nil), fk.scrollCalls...)
		fk.mu.Unlock()
		if len(calls) != len(validCases) {
			t.Fatalf("got %d scroll calls, want %d", len(calls), len(validCases))
		}
		for i, tc := range validCases {
			if calls[i].Match != "id:7" || len(calls[i].Amount) != len(tc.want) {
				t.Fatalf("call %d = %+v, want match id:7 amount %#v", i, calls[i], tc.want)
			}
			for j := range tc.want {
				if calls[i].Amount[j] != tc.want[j] {
					t.Fatalf("call %d amount[%d] = %#v, want %#v", i, j, calls[i].Amount[j], tc.want[j])
				}
			}
		}

		// Invalid amounts -> 400
		for _, badAmt := range []any{nil, "", "bogus", 1.5, true, []any{"page_up"}} {
			rr := doReq(http.MethodPost, "/api/window/scroll", map[string]any{
				"socket": fk.socketPath,
				"id":     7,
				"amount": badAmt,
			})
			if rr.Code != http.StatusBadRequest {
				t.Fatalf("bad amount %#v: got %d, want 400", badAmt, rr.Code)
			}
		}

		// Invalid id -> 400
		rr := doReq(http.MethodPost, "/api/window/scroll", map[string]any{
			"socket": fk.socketPath,
			"id":     0,
			"amount": "page_up",
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("invalid id 0: got %d, want 400", rr.Code)
		}

		// Disallowed socket -> 400
		rr = doReq(http.MethodPost, "/api/window/scroll", map[string]any{
			"socket": outside.socketPath,
			"id":     7,
			"amount": "page_up",
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("disallowed socket: got %d, want 400", rr.Code)
		}

		// Invalid JSON -> 400
		badReq := httptest.NewRequest(http.MethodPost, "/api/window/scroll", strings.NewReader("{bad"))
		badReq.Header.Set("Authorization", "Bearer "+tok)
		badRR := httptest.NewRecorder()
		srv.ServeHTTP(badRR, badReq)
		if badRR.Code != http.StatusBadRequest {
			t.Fatalf("invalid json: got %d, want 400", badRR.Code)
		}

		// Kitty RC error -> 502
		rr = doReq(http.MethodPost, "/api/window/scroll", map[string]any{
			"socket": fk.socketPath,
			"id":     999,
			"amount": "page_up",
		})
		if rr.Code != http.StatusBadGateway {
			t.Fatalf("kitty error: got %d, want 502", rr.Code)
		}
	})

	t.Run("GET /api/window/plain", func(t *testing.T) {
		fk.mu.Lock()
		fk.screenText = "\x1b]0;title\x07\x1b[32mline one\x1b[0m\r\n\x07line\ttwo\x00\n"
		fk.scrollback = "\x1b[31mhist1\x1b[0m\nhist2\nprompt$ \n"
		fk.requests = nil
		fk.mu.Unlock()

		q := url.Values{}
		q.Set("socket", fk.socketPath)
		q.Set("id", "7")
		rr := doReq(http.MethodGet, "/api/window/plain?"+q.Encode(), nil)
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		var resp struct {
			Text  string   `json:"text"`
			Lines []string `json:"lines"`
			Cols  int      `json:"cols"`
			Rows  int      `json:"rows"`
			Title string   `json:"title"`
			Cwd   string   `json:"cwd"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal plain resp: %v", err)
		}
		if resp.Text != "line one\nline\ttwo\n" {
			t.Fatalf("got text %q, want %q", resp.Text, "line one\nline\ttwo\n")
		}
		if len(resp.Lines) != 2 || resp.Lines[0] != "line one" || resp.Lines[1] != "line\ttwo" {
			t.Fatalf("unexpected lines: %#v", resp.Lines)
		}
		if resp.Cols != 100 || resp.Rows != 30 || resp.Title != "zsh" || resp.Cwd != "/tmp/work" {
			t.Fatalf("unexpected meta: %+v", resp)
		}

		// Verify Kitty get-text was called with ansi=false, cursor=false, extent=screen
		fk.mu.Lock()
		var gotGetText *fakeRCRequest
		for i := range fk.requests {
			if fk.requests[i].Cmd == "get-text" {
				r := fk.requests[i]
				gotGetText = &r
				break
			}
		}
		fk.mu.Unlock()
		if gotGetText == nil {
			t.Fatal("expected get-text RC call")
		}
		if gotGetText.Payload["extent"] != "screen" || gotGetText.Payload["ansi"] != false || gotGetText.Payload["cursor"] != false {
			t.Fatalf("unexpected get-text payload: %+v", gotGetText.Payload)
		}

		// extent=all returns stripped scrollback
		q.Set("extent", "all")
		rr = doReq(http.MethodGet, "/api/window/plain?"+q.Encode(), nil)
		if rr.Code != http.StatusOK {
			t.Fatalf("extent=all status %d: %s", rr.Code, rr.Body.String())
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal plain all resp: %v", err)
		}
		if resp.Text != "hist1\nhist2\nprompt$ \n" {
			t.Fatalf("got scrollback text %q", resp.Text)
		}
		if len(resp.Lines) != 3 || resp.Lines[0] != "hist1" || resp.Lines[1] != "hist2" || resp.Lines[2] != "prompt$ " {
			t.Fatalf("unexpected scrollback lines: %#v", resp.Lines)
		}

		// Invalid extent -> 400
		q.Set("extent", "bogus")
		rr = doReq(http.MethodGet, "/api/window/plain?"+q.Encode(), nil)
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("invalid extent: got %d, want 400", rr.Code)
		}

		// Disallowed socket -> 400
		q.Set("extent", "screen")
		q.Set("socket", outside.socketPath)
		rr = doReq(http.MethodGet, "/api/window/plain?"+q.Encode(), nil)
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("disallowed socket: got %d, want 400", rr.Code)
		}

		// Invalid id -> 400
		q.Set("socket", fk.socketPath)
		q.Set("id", "0")
		rr = doReq(http.MethodGet, "/api/window/plain?"+q.Encode(), nil)
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("invalid id 0: got %d, want 400", rr.Code)
		}

		// Kitty RC error -> 502
		q.Set("id", "999")
		rr = doReq(http.MethodGet, "/api/window/plain?"+q.Encode(), nil)
		if rr.Code != http.StatusBadGateway {
			t.Fatalf("kitty error: got %d, want 502", rr.Code)
		}
	})

	t.Run("GET /api/window/export", func(t *testing.T) {
		fk.mu.Lock()
		fk.scrollback = "\x1b[32m$ echo hi\x1b[0m\r\nhi\n```code```\n"
		fk.requests = nil
		fk.mu.Unlock()

		// Default format is md
		q := url.Values{}
		q.Set("socket", fk.socketPath)
		q.Set("id", "7")
		rr := doReq(http.MethodGet, "/api/window/export?"+q.Encode(), nil)
		if rr.Code != http.StatusOK {
			t.Fatalf("default md status %d: %s", rr.Code, rr.Body.String())
		}
		if ct := rr.Header().Get("Content-Type"); ct != "text/markdown; charset=utf-8" {
			t.Fatalf("Content-Type = %q, want text/markdown; charset=utf-8", ct)
		}
		if cd := rr.Header().Get("Content-Disposition"); cd != `attachment; filename="kitty-window-7.md"` {
			t.Fatalf("Content-Disposition = %q", cd)
		}
		body := rr.Body.String()
		if !strings.HasPrefix(body, "# zsh\n") {
			t.Fatalf("expected markdown heading '# zsh', got:\n%s", body)
		}
		if !strings.Contains(body, "- **CWD**: `/tmp/work`\n") {
			t.Fatalf("expected CWD header in markdown, got:\n%s", body)
		}
		if !strings.Contains(body, "- **Timestamp**: ") {
			t.Fatalf("expected Timestamp header in markdown, got:\n%s", body)
		}
		if !strings.Contains(body, "````text\n$ echo hi\nhi\n```code```\n````\n") {
			t.Fatalf("expected ANSI-stripped body with safe code fence, got:\n%s", body)
		}

		// Verify get-text used extent=all, ansi=false, cursor=false
		fk.mu.Lock()
		var gotGetText *fakeRCRequest
		for i := range fk.requests {
			if fk.requests[i].Cmd == "get-text" {
				r := fk.requests[i]
				gotGetText = &r
				break
			}
		}
		fk.mu.Unlock()
		if gotGetText == nil {
			t.Fatal("expected get-text RC call")
		}
		if gotGetText.Payload["extent"] != "all" || gotGetText.Payload["ansi"] != false || gotGetText.Payload["cursor"] != false {
			t.Fatalf("unexpected get-text payload: %+v", gotGetText.Payload)
		}

		// Explicit format=txt
		q.Set("format", "txt")
		rr = doReq(http.MethodGet, "/api/window/export?"+q.Encode(), nil)
		if rr.Code != http.StatusOK {
			t.Fatalf("txt status %d: %s", rr.Code, rr.Body.String())
		}
		if ct := rr.Header().Get("Content-Type"); ct != "text/plain; charset=utf-8" {
			t.Fatalf("Content-Type = %q, want text/plain; charset=utf-8", ct)
		}
		if cd := rr.Header().Get("Content-Disposition"); cd != `attachment; filename="kitty-window-7.txt"` {
			t.Fatalf("Content-Disposition = %q", cd)
		}
		if got := rr.Body.String(); got != "$ echo hi\nhi\n```code```\n" {
			t.Fatalf("txt body = %q", got)
		}

		// Invalid format -> 400
		q.Set("format", "html")
		rr = doReq(http.MethodGet, "/api/window/export?"+q.Encode(), nil)
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("invalid format: got %d, want 400", rr.Code)
		}

		// Disallowed socket -> 400
		q.Set("format", "md")
		q.Set("socket", outside.socketPath)
		rr = doReq(http.MethodGet, "/api/window/export?"+q.Encode(), nil)
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("disallowed socket: got %d, want 400", rr.Code)
		}

		// Invalid id -> 400
		q.Set("socket", fk.socketPath)
		q.Set("id", "0")
		rr = doReq(http.MethodGet, "/api/window/export?"+q.Encode(), nil)
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("invalid id 0: got %d, want 400", rr.Code)
		}

		// Kitty RC error -> 502
		q.Set("id", "999")
		rr = doReq(http.MethodGet, "/api/window/export?"+q.Encode(), nil)
		if rr.Code != http.StatusBadGateway {
			t.Fatalf("kitty error: got %d, want 502", rr.Code)
		}
	})

	t.Run("POST /api/windows/broadcast", func(t *testing.T) {
		fk2 := startTestKitty(t, dir, "kitty-second")

		fk.mu.Lock()
		fk.sentTexts = nil
		fk.sentKeys = nil
		fk.mu.Unlock()

		// Broadcast text + submit to two valid targets and two invalid targets (disallowed socket, id=0) + one RC error (id=999)
		rr := doReq(http.MethodPost, "/api/windows/broadcast", map[string]any{
			"targets": []map[string]any{
				{"socket": fk.socketPath, "id": 7},
				{"socket": fk2.socketPath, "id": 8},
				{"socket": outside.socketPath, "id": 7},
				{"socket": fk.socketPath, "id": 0},
				{"socket": fk.socketPath, "id": 999},
			},
			"text":   "echo hello",
			"submit": true,
		})
		if rr.Code != http.StatusOK {
			t.Fatalf("broadcast status %d: %s", rr.Code, rr.Body.String())
		}
		var resp struct {
			OK      bool              `json:"ok"`
			Results []broadcastResult `json:"results"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal broadcast resp: %v", err)
		}
		if !resp.OK || len(resp.Results) != 5 {
			t.Fatalf("unexpected broadcast resp: %+v", resp)
		}
		if !resp.Results[0].OK || resp.Results[0].Socket != fk.socketPath || resp.Results[0].ID != 7 || resp.Results[0].Error != "" {
			t.Fatalf("result[0] = %+v, want ok", resp.Results[0])
		}
		if !resp.Results[1].OK || resp.Results[1].Socket != fk2.socketPath || resp.Results[1].ID != 8 {
			t.Fatalf("result[1] = %+v, want ok", resp.Results[1])
		}
		if resp.Results[2].OK || !strings.Contains(resp.Results[2].Error, "not allowed") {
			t.Fatalf("result[2] = %+v, want disallowed socket error", resp.Results[2])
		}
		if resp.Results[3].OK || !strings.Contains(resp.Results[3].Error, "invalid window id") {
			t.Fatalf("result[3] = %+v, want invalid window id error", resp.Results[3])
		}
		if resp.Results[4].OK || !strings.Contains(resp.Results[4].Error, "no such window") {
			t.Fatalf("result[4] = %+v, want kitty rc error", resp.Results[4])
		}

		fk.mu.Lock()
		fkTexts, fkKeys := len(fk.sentTexts), len(fk.sentKeys)
		fk.mu.Unlock()
		fk2.mu.Lock()
		fk2Texts, fk2Keys := len(fk2.sentTexts), len(fk2.sentKeys)
		fk2.mu.Unlock()
		if fkTexts != 1 || fkKeys != 1 || fk2Texts != 1 || fk2Keys != 1 {
			t.Fatalf("expected 1 text + 1 enter key on each valid target, got fk=(%d,%d) fk2=(%d,%d)", fkTexts, fkKeys, fk2Texts, fk2Keys)
		}

		// Broadcast keys only
		rr = doReq(http.MethodPost, "/api/windows/broadcast", map[string]any{
			"targets": []map[string]any{
				{"socket": fk.socketPath, "id": 7},
				{"socket": fk2.socketPath, "id": 8},
			},
			"keys": []string{"ctrl+c"},
		})
		if rr.Code != http.StatusOK {
			t.Fatalf("broadcast keys status %d: %s", rr.Code, rr.Body.String())
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal keys resp: %v", err)
		}
		if !resp.OK || len(resp.Results) != 2 || !resp.Results[0].OK || !resp.Results[1].OK {
			t.Fatalf("unexpected keys broadcast resp: %+v", resp)
		}

		// Empty targets -> 400
		rr = doReq(http.MethodPost, "/api/windows/broadcast", map[string]any{
			"targets": []map[string]any{},
			"text":    "hi",
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("empty targets: got %d, want 400", rr.Code)
		}

		// Missing text/keys/submit -> 400
		rr = doReq(http.MethodPost, "/api/windows/broadcast", map[string]any{
			"targets": []map[string]any{{"socket": fk.socketPath, "id": 7}},
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("missing action: got %d, want 400", rr.Code)
		}

		// Invalid JSON -> 400
		badReq := httptest.NewRequest(http.MethodPost, "/api/windows/broadcast", strings.NewReader("{bad"))
		badReq.Header.Set("Authorization", "Bearer "+tok)
		badRR := httptest.NewRecorder()
		srv.ServeHTTP(badRR, badReq)
		if badRR.Code != http.StatusBadRequest {
			t.Fatalf("invalid json: got %d, want 400", badRR.Code)
		}
	})
}

func TestSessionsPreviewAndStatus(t *testing.T) {
	dir := testTempDir(t)
	fk := startTestKitty(t, dir, "kitty-preview")

	const tok = "preview-tok"
	srv := NewServer(Config{
		Token:      tok,
		SocketGlob: filepath.Join(dir, "kitty-*"),
	})

	doGet := func(target string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, target, nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		return rr
	}

	t.Run("strips ANSI, extracts last non-empty line, and derives status", func(t *testing.T) {
		fk.mu.Lock()
		fk.windows = []kitty.Window{
			{
				ID:                    7,
				Title:                 "zsh",
				Cwd:                   "/tmp/work",
				Columns:               100,
				Lines:                 30,
				HasActivitySinceFocus: false,
			},
			{
				ID:                    8,
				Title:                 "agent",
				Cwd:                   "/tmp/work",
				Columns:               100,
				Lines:                 30,
				ProgramStatus:         []kitty.ProgramStatus{{State: "working"}},
			},
			{
				ID:                    9,
				Title:                 "build",
				Cwd:                   "/tmp/work",
				Columns:               100,
				Lines:                 30,
				HasActivitySinceFocus: true,
			},
		}
		fk.screenText = "\x1b]0;window title\x07\x1b[36mfirst line\x1b[0m\n" +
			"  \x1b[1;32m✔\x1b[0m \x1b[38;5;208mAll 42 tests passed!\x1b[0m   \n" +
			"\x1b[0m   \n\n"
		fk.mu.Unlock()

		rr := doGet("/api/sessions")
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		var resp struct {
			Instances     []kitty.Instance `json:"instances"`
			ServerVersion string           `json:"server_version"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if resp.ServerVersion != "0.10.0" {
			t.Fatalf("default server_version = %q, want %q", resp.ServerVersion, "0.10.0")
		}
		wins := resp.Instances[0].OSWindows[0].Tabs[0].Windows
		if len(wins) != 3 {
			t.Fatalf("got %d windows, want 3", len(wins))
		}
		wantPreview := "✔ All 42 tests passed!"
		for _, w := range wins {
			if w.PreviewLine != wantPreview {
				t.Fatalf("window %d preview_line = %q, want %q", w.ID, w.PreviewLine, wantPreview)
			}
		}
		if wins[0].Status != "idle" {
			t.Fatalf("window 7 status = %q, want idle", wins[0].Status)
		}
		if wins[1].Status != "running" {
			t.Fatalf("window 8 status = %q, want running", wins[1].Status)
		}
		if wins[2].Status != "running" {
			t.Fatalf("window 9 status = %q, want running", wins[2].Status)
		}
	})

	t.Run("truncates preview_line to 140 runes", func(t *testing.T) {
		longLine := strings.Repeat("界", 180)
		fk.setScreen("\x1b[33m" + longLine + "\x1b[0m\n")

		rr := doGet("/api/sessions")
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		var resp struct {
			Instances []kitty.Instance `json:"instances"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		got := resp.Instances[0].OSWindows[0].Tabs[0].Windows[0].PreviewLine
		if len([]rune(got)) != 140 {
			t.Fatalf("preview_line rune length = %d, want 140", len([]rune(got)))
		}
	})

	t.Run("preview=false skips get-text and omits preview_line", func(t *testing.T) {
		fk.mu.Lock()
		fk.requests = nil
		fk.mu.Unlock()

		rr := doGet("/api/sessions?preview=false")
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		var resp struct {
			Instances []kitty.Instance `json:"instances"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		for _, w := range resp.Instances[0].OSWindows[0].Tabs[0].Windows {
			if w.PreviewLine != "" {
				t.Fatalf("window %d expected empty preview_line when preview=false, got %q", w.ID, w.PreviewLine)
			}
		}
		fk.mu.Lock()
		for _, req := range fk.requests {
			if req.Cmd == "get-text" {
				fk.mu.Unlock()
				t.Fatalf("unexpected get-text call when preview=false")
			}
		}
		fk.mu.Unlock()
	})

	t.Run("preview timeout does not fail /api/sessions", func(t *testing.T) {
		fk.mu.Lock()
		fk.windows = []kitty.Window{{ID: 7, Title: "slow", Cwd: "/tmp", Columns: 80, Lines: 24}}
		fk.getTextDelay = 600 * time.Millisecond
		fk.mu.Unlock()
		defer func() {
			fk.mu.Lock()
			fk.getTextDelay = 0
			fk.mu.Unlock()
		}()

		rr := doGet("/api/sessions")
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		var resp struct {
			Instances []kitty.Instance `json:"instances"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		w := resp.Instances[0].OSWindows[0].Tabs[0].Windows[0]
		if w.PreviewLine != "" {
			t.Fatalf("expected empty preview_line on timeout, got %q", w.PreviewLine)
		}
		if w.Status != "idle" {
			t.Fatalf("expected status idle, got %q", w.Status)
		}
	})
}

func TestWebSocketStreamingAndCommands(t *testing.T) {
	dir := testTempDir(t)
	fk := startTestKitty(t, dir, "kitty-ws")

	const tok = "ws-secret"
	srv := NewServer(Config{
		Token:        tok,
		SocketGlob:   filepath.Join(dir, "kitty-*"),
		PingInterval: 80 * time.Millisecond,
		PongWait:     300 * time.Millisecond,
	})
	ts := httptest.NewServer(srv)
	defer ts.Close()

	// This fake rejects custom kittens. The app must still receive the
	// complete text stream and be able to send commands with graphics enabled.
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + fmt.Sprintf(
		"/ws/window?socket=%s&id=7&token=%s&graphics=1",
		url.QueryEscape(fk.socketPath),
		url.QueryEscape(tok),
	)

	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("ws dial: %v", err)
	}
	defer conn.Close()

	pingCh := make(chan struct{}, 4)
	conn.SetPingHandler(func(appData string) error {
		select {
		case pingCh <- struct{}{}:
		default:
		}
		return conn.WriteControl(websocket.PongMessage, []byte(appData), time.Now().Add(time.Second))
	})

	// 1. Read initial screen frame
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var first wsScreenMsg
	if err := conn.ReadJSON(&first); err != nil {
		t.Fatalf("read initial screen: %v", err)
	}
	if first.Type != "screen" || first.ANSI != "\x1b[32mprompt$\x1b[0m " || first.Cols != 100 || first.Rows != 30 {
		t.Fatalf("unexpected initial screen: %+v", first)
	}

	// 2. Client ping -> server JSON pong
	if err := conn.WriteJSON(wsClientMsg{Type: "ping"}); err != nil {
		t.Fatalf("write ping: %v", err)
	}
	// 3. Client get_scrollback -> server scrollback
	if err := conn.WriteJSON(wsClientMsg{Type: "get_scrollback"}); err != nil {
		t.Fatalf("write get_scrollback: %v", err)
	}
	// 4. Client send_text & send_key
	if err := conn.WriteJSON(wsClientMsg{Type: "send_text", Text: "ls", Submit: true}); err != nil {
		t.Fatalf("write send_text: %v", err)
	}
	if err := conn.WriteJSON(wsClientMsg{Type: "send_key", Keys: []string{"ctrl+l"}}); err != nil {
		t.Fatalf("write send_key: %v", err)
	}

	// Update screen so poller emits an updated screen frame
	fk.setScreen("\x1b[32mprompt$\x1b[0m ls\nfile.txt\n")

	var gotPong, gotScrollback, gotUpdatedScreen bool
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) && (!gotPong || !gotScrollback || !gotUpdatedScreen) {
		_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
		var raw map[string]any
		if err := conn.ReadJSON(&raw); err != nil {
			t.Fatalf("read ws msg: %v", err)
		}
		switch raw["type"] {
		case "pong":
			gotPong = true
		case "scrollback":
			if raw["ansi"] == "line1\nline2\nprompt$ " {
				gotScrollback = true
			}
		case "screen":
			if raw["ansi"] == "\x1b[32mprompt$\x1b[0m ls\nfile.txt\n" {
				gotUpdatedScreen = true
			}
		}
	}
	if !gotPong || !gotScrollback || !gotUpdatedScreen {
		t.Fatalf("missing ws events: pong=%v scrollback=%v updatedScreen=%v", gotPong, gotScrollback, gotUpdatedScreen)
	}

	// 5. Verify server sent at least one WebSocket Ping control frame
	// (Gorilla WebSocket invokes PingHandler during ReadMessage/ReadJSON calls.)
	readDone := make(chan struct{})
	go func() {
		defer close(readDone)
		_ = conn.SetReadDeadline(time.Now().Add(500 * time.Millisecond))
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}()
	select {
	case <-pingCh:
	case <-time.After(500 * time.Millisecond):
		t.Fatal("expected WebSocket ping control frame from server")
	}
	_ = conn.Close()
	<-readDone
}

func TestWebSocketDeadConnectionClosesOnMissedPong(t *testing.T) {
	dir := testTempDir(t)
	fk := startTestKitty(t, dir, "kitty-dead")

	srv := NewServer(Config{
		Token:        "tok",
		SocketGlob:   filepath.Join(dir, "kitty-*"),
		PingInterval: 40 * time.Millisecond,
		PongWait:     120 * time.Millisecond,
	})
	ts := httptest.NewServer(srv)
	defer ts.Close()

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + fmt.Sprintf(
		"/ws/window?socket=%s&id=7&token=tok",
		url.QueryEscape(fk.socketPath),
	)

	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("ws dial: %v", err)
	}
	defer conn.Close()

	// Swallow pings without sending pong to simulate a dead mobile/tunnel socket
	conn.SetPingHandler(func(string) error { return nil })

	// Drain messages until server closes the connection after PongWait
	_ = conn.SetReadDeadline(time.Now().Add(1 * time.Second))
	for {
		if _, _, err := conn.ReadMessage(); err != nil {
			// Server closed the connection as expected
			return
		}
	}
}

func TestActiveWSClientsCounter(t *testing.T) {
	dir := testTempDir(t)
	fk := startTestKitty(t, dir, "kitty-count")

	const tok = "count-secret"
	srv := NewServer(Config{
		Token:        tok,
		SocketGlob:   filepath.Join(dir, "kitty-*"),
		Version:      "0.2.0",
		PingInterval: 100 * time.Millisecond,
		PongWait:     500 * time.Millisecond,
	})
	ts := httptest.NewServer(srv)
	defer ts.Close()

	getMetricsCount := func() int64 {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/metrics", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("GET /api/metrics: %v", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("GET /api/metrics status %d", resp.StatusCode)
		}
		var body struct {
			ActiveWSClients int64 `json:"active_ws_clients"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
			t.Fatalf("decode metrics: %v", err)
		}
		return body.ActiveWSClients
	}

	getSessionsCount := func() int64 {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/sessions", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("GET /api/sessions: %v", err)
		}
		defer resp.Body.Close()
		var body struct {
			ActiveWSClients int64 `json:"active_ws_clients"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
			t.Fatalf("decode sessions: %v", err)
		}
		return body.ActiveWSClients
	}

	waitForCount := func(want int64) {
		t.Helper()
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			if getMetricsCount() == want && getSessionsCount() == want {
				return
			}
			time.Sleep(20 * time.Millisecond)
		}
		t.Fatalf("timed out waiting for active_ws_clients=%d (metrics=%d, sessions=%d)", want, getMetricsCount(), getSessionsCount())
	}

	if got := getMetricsCount(); got != 0 {
		t.Fatalf("initial active_ws_clients = %d, want 0", got)
	}

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + fmt.Sprintf(
		"/ws/window?socket=%s&id=7&token=%s",
		url.QueryEscape(fk.socketPath),
		url.QueryEscape(tok),
	)

	conn1, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial conn1: %v", err)
	}
	defer conn1.Close()
	_ = conn1.SetReadDeadline(time.Now().Add(2 * time.Second))
	var frame wsScreenMsg
	if err := conn1.ReadJSON(&frame); err != nil {
		t.Fatalf("conn1 read initial screen: %v", err)
	}
	waitForCount(1)

	conn2, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial conn2: %v", err)
	}
	defer conn2.Close()
	_ = conn2.SetReadDeadline(time.Now().Add(2 * time.Second))
	if err := conn2.ReadJSON(&frame); err != nil {
		t.Fatalf("conn2 read initial screen: %v", err)
	}
	waitForCount(2)

	_ = conn1.Close()
	waitForCount(1)

	_ = conn2.Close()
	waitForCount(0)
}

func TestWebSocketSwitchWindow(t *testing.T) {
	dir := testTempDir(t)
	fk := startTestKitty(t, dir, "kitty-switch")
	fk.mu.Lock()
	fk.windows = []kitty.Window{
		{ID: 7, PID: 101, Title: "win-one", Cwd: "/tmp/one", Columns: 100, Lines: 30},
		{ID: 8, PID: 102, Title: "win-two", Cwd: "/tmp/two", Columns: 120, Lines: 40},
	}
	fk.screenText = "initial-screen"
	fk.mu.Unlock()

	const tok = "switch-secret"
	srv := NewServer(Config{
		Token:        tok,
		SocketGlob:   filepath.Join(dir, "kitty-*"),
		PingInterval: 500 * time.Millisecond,
		PongWait:     2 * time.Second,
	})
	ts := httptest.NewServer(srv)
	defer ts.Close()

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + fmt.Sprintf(
		"/ws/window?socket=%s&id=7&token=%s",
		url.QueryEscape(fk.socketPath),
		url.QueryEscape(tok),
	)
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("ws dial: %v", err)
	}
	defer conn.Close()

	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var first wsScreenMsg
	if err := conn.ReadJSON(&first); err != nil {
		t.Fatalf("read first frame: %v", err)
	}
	if !first.CanSwitch || first.Socket != fk.socketPath || first.WindowID != 7 || first.Title != "win-one" {
		t.Fatalf("unexpected first frame: %+v", first)
	}

	// Switch to window 8 over the same WebSocket without reconnecting.
	if err := conn.WriteJSON(map[string]any{
		"type":   "switch_window",
		"socket": fk.socketPath,
		"id":     8,
	}); err != nil {
		t.Fatalf("write switch_window: %v", err)
	}

	var switched wsScreenMsg
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		_ = conn.SetReadDeadline(deadline)
		if err := conn.ReadJSON(&switched); err != nil {
			t.Fatalf("read switched frame: %v", err)
		}
		if switched.WindowID == 8 {
			break
		}
	}
	if switched.WindowID != 8 || switched.Socket != fk.socketPath || switched.Title != "win-two" || switched.Cwd != "/tmp/two" {
		t.Fatalf("unexpected switched frame: %+v", switched)
	}

	// Verify subsequent send_text routes to the newly switched window (id=8).
	if err := conn.WriteJSON(map[string]any{
		"type":   "send_text",
		"text":   "pwd",
		"submit": false,
	}); err != nil {
		t.Fatalf("write send_text: %v", err)
	}
	waitUntil := time.Now().Add(2 * time.Second)
	for time.Now().Before(waitUntil) {
		fk.mu.Lock()
		n := len(fk.sentTexts)
		fk.mu.Unlock()
		if n > 0 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	fk.mu.Lock()
	defer fk.mu.Unlock()
	wantData := "base64:" + base64.StdEncoding.EncodeToString([]byte("pwd"))
	var routedToWin8 bool
	for _, req := range fk.requests {
		if req.Cmd == "send-text" && req.Payload["match"] == "id:8" && req.Payload["data"] == wantData {
			routedToWin8 = true
			break
		}
	}
	if !routedToWin8 {
		t.Fatalf("expected send-text %q routed to id:8, requests=%+v", wantData, fk.requests)
	}
}

func TestGetTheme(t *testing.T) {
	const tok = "theme-secret"

	t.Run("prefers focused window, then active, then first window", func(t *testing.T) {
		dir := testTempDir(t)
		fk := startTestKitty(t, dir, "kitty-theme")
		fk.mu.Lock()
		fk.windows = []kitty.Window{
			{ID: 10, Title: "first"},
			{ID: 20, Title: "active", IsActive: true},
			{ID: 30, Title: "focused", IsFocused: true},
		}
		fk.windowColors = map[string]string{
			"id:10": "background #101010\nforeground #e0e0e0\nactive_tab_background #111111\nactive_border_color #121212\n",
			"id:20": "background #202020\nforeground #e0e0e0\nactive_tab_background #222222\nactive_border_color #232323\n",
			"id:30": "background #303030\nforeground #f0f0f0\nactive_tab_background #cba6f7\nactive_tab_foreground #11111b\nactive_border_color #b4befe\n",
		}
		fk.mu.Unlock()

		srv := NewServer(Config{
			Token:      tok,
			SocketGlob: filepath.Join(dir, "kitty-*"),
		})

		doTheme := func() *httptest.ResponseRecorder {
			req := httptest.NewRequest(http.MethodGet, "/api/theme", nil)
			req.Header.Set("Authorization", "Bearer "+tok)
			rr := httptest.NewRecorder()
			srv.ServeHTTP(rr, req)
			return rr
		}

		// 1. Focused window (id 30) wins
		rr := doTheme()
		if rr.Code != http.StatusOK {
			t.Fatalf("focused status %d: %s", rr.Code, rr.Body.String())
		}
		var resp struct {
			Colors   *kitty.ThemeColors `json:"colors"`
			Socket   string             `json:"socket"`
			WindowID int                `json:"window_id"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal theme: %v", err)
		}
		if resp.Socket != fk.socketPath || resp.WindowID != 30 {
			t.Fatalf("got socket=%q window_id=%d, want socket=%q window_id=30", resp.Socket, resp.WindowID, fk.socketPath)
		}
		if resp.Colors == nil || resp.Colors.Background != "#303030" || resp.Colors.ActiveTabBackground != "#cba6f7" || resp.Colors.ActiveTabForeground != "#11111b" || resp.Colors.ActiveBorderColor != "#b4befe" {
			t.Fatalf("unexpected focused colors: %+v", resp.Colors)
		}

		// 2. Active window (id 20) wins when none is focused
		fk.mu.Lock()
		fk.windows = []kitty.Window{
			{ID: 10, Title: "first"},
			{ID: 20, Title: "active", IsActive: true},
		}
		fk.mu.Unlock()

		rr = doTheme()
		if rr.Code != http.StatusOK {
			t.Fatalf("active status %d: %s", rr.Code, rr.Body.String())
		}
		resp = struct {
			Colors   *kitty.ThemeColors `json:"colors"`
			Socket   string             `json:"socket"`
			WindowID int                `json:"window_id"`
		}{}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal active theme: %v", err)
		}
		if resp.WindowID != 20 || resp.Colors == nil || resp.Colors.Background != "#202020" || resp.Colors.ActiveTabBackground != "#222222" {
			t.Fatalf("unexpected active theme resp: %+v", resp)
		}

		// 3. First window (id 10) wins when none is focused or active
		fk.mu.Lock()
		fk.windows = []kitty.Window{
			{ID: 10, Title: "first"},
		}
		fk.mu.Unlock()

		rr = doTheme()
		if rr.Code != http.StatusOK {
			t.Fatalf("fallback status %d: %s", rr.Code, rr.Body.String())
		}
		resp = struct {
			Colors   *kitty.ThemeColors `json:"colors"`
			Socket   string             `json:"socket"`
			WindowID int                `json:"window_id"`
		}{}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal fallback theme: %v", err)
		}
		if resp.WindowID != 10 || resp.Colors == nil || resp.Colors.Background != "#101010" || resp.Colors.ActiveBorderColor != "#121212" {
			t.Fatalf("unexpected fallback theme resp: %+v", resp)
		}
	})

	t.Run("returns colors null with HTTP 200 when no Kitty window is open", func(t *testing.T) {
		emptyDir := testTempDir(t)
		srv := NewServer(Config{
			Token:      tok,
			SocketGlob: filepath.Join(emptyDir, "kitty-*"),
		})

		req := httptest.NewRequest(http.MethodGet, "/api/theme", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusOK {
			t.Fatalf("got status %d, want 200: %s", rr.Code, rr.Body.String())
		}
		var body map[string]any
		if err := json.Unmarshal(rr.Body.Bytes(), &body); err != nil {
			t.Fatalf("unmarshal empty theme: %v", err)
		}
		val, exists := body["colors"]
		if !exists || val != nil {
			t.Fatalf("expected {\"colors\": null}, got %s", rr.Body.String())
		}
	})
}

func TestSendWindowImage(t *testing.T) {
	dir := testTempDir(t)
	fk := startTestKitty(t, dir, "kitty-img")
	outside := startTestKitty(t, dir, "other-img")

	const tok = "img-secret"
	srv := NewServer(Config{
		Token:      tok,
		SocketGlob: filepath.Join(dir, "kitty-*"),
	})

	postImage := func(withAuth bool, payload map[string]any) *httptest.ResponseRecorder {
		b, _ := json.Marshal(payload)
		req := httptest.NewRequest(http.MethodPost, "/api/window/image", bytes.NewReader(b))
		req.Header.Set("Content-Type", "application/json")
		if withAuth {
			req.Header.Set("Authorization", "Bearer "+tok)
		}
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		return rr
	}

	samplePNG := []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d}
	sampleJPG := []byte{0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 'J', 'F', 'I', 'F'}

	t.Run("unauthorized returns 401", func(t *testing.T) {
		rr := postImage(false, map[string]any{
			"socket":      fk.socketPath,
			"id":          7,
			"data_base64": base64.StdEncoding.EncodeToString(samplePNG),
		})
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("got status %d, want 401", rr.Code)
		}
	})

	t.Run("valid base64 saves file on disk and sends path with trailing space", func(t *testing.T) {
		fk.mu.Lock()
		fk.sentTexts = nil
		fk.sentKeys = nil
		fk.mu.Unlock()

		rr := postImage(true, map[string]any{
			"socket":      fk.socketPath,
			"id":          7,
			"data_base64": base64.StdEncoding.EncodeToString(samplePNG),
			"mime_type":   "image/png",
		})
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}

		var resp struct {
			OK    bool   `json:"ok"`
			Path  string `json:"path"`
			Bytes int    `json:"bytes"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		t.Cleanup(func() { _ = os.Remove(resp.Path) })

		if !resp.OK || resp.Bytes != len(samplePNG) {
			t.Fatalf("unexpected resp: %+v", resp)
		}
		if !strings.HasSuffix(resp.Path, ".png") {
			t.Fatalf("expected .png extension, got %q", resp.Path)
		}
		saved, err := os.ReadFile(resp.Path)
		if err != nil {
			t.Fatalf("read saved image %s: %v", resp.Path, err)
		}
		if !bytes.Equal(saved, samplePNG) {
			t.Fatalf("saved image bytes mismatch: got %x, want %x", saved, samplePNG)
		}

		fk.mu.Lock()
		sentTexts := append([]string(nil), fk.sentTexts...)
		sentKeys := append([][]string(nil), fk.sentKeys...)
		fk.mu.Unlock()

		wantData := "base64:" + base64.StdEncoding.EncodeToString([]byte(resp.Path+" "))
		if len(sentTexts) != 1 || sentTexts[0] != wantData {
			t.Fatalf("sentTexts = %q, want [%q]", sentTexts, wantData)
		}
		if len(sentKeys) != 0 {
			t.Fatalf("expected no submit enter key when submit=false, got %+v", sentKeys)
		}
	})

	t.Run("data URI prefix with caption and submit", func(t *testing.T) {
		fk.mu.Lock()
		fk.sentTexts = nil
		fk.sentKeys = nil
		fk.mu.Unlock()

		dataURI := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(sampleJPG)
		rr := postImage(true, map[string]any{
			"socket":      fk.socketPath,
			"id":          7,
			"data_base64": dataURI,
			"caption":     "  check this screenshot  ",
			"submit":      true,
		})
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}

		var resp struct {
			OK    bool   `json:"ok"`
			Path  string `json:"path"`
			Bytes int    `json:"bytes"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		t.Cleanup(func() { _ = os.Remove(resp.Path) })

		if !resp.OK || resp.Bytes != len(sampleJPG) {
			t.Fatalf("unexpected resp: %+v", resp)
		}
		if !strings.HasSuffix(resp.Path, ".jpg") {
			t.Fatalf("expected .jpg extension from data URI, got %q", resp.Path)
		}
		saved, err := os.ReadFile(resp.Path)
		if err != nil {
			t.Fatalf("read saved image %s: %v", resp.Path, err)
		}
		if !bytes.Equal(saved, sampleJPG) {
			t.Fatalf("saved image bytes mismatch")
		}

		fk.mu.Lock()
		sentTexts := append([]string(nil), fk.sentTexts...)
		sentKeys := append([][]string(nil), fk.sentKeys...)
		fk.mu.Unlock()

		wantData := "base64:" + base64.StdEncoding.EncodeToString([]byte(resp.Path+" check this screenshot"))
		if len(sentTexts) != 1 || sentTexts[0] != wantData {
			t.Fatalf("sentTexts = %q, want [%q]", sentTexts, wantData)
		}
		if len(sentKeys) != 1 || len(sentKeys[0]) != 1 || sentKeys[0][0] != "enter" {
			t.Fatalf("expected submit enter key, got %+v", sentKeys)
		}
	})

	t.Run("invalid or empty base64 returns 400", func(t *testing.T) {
		for _, tc := range []struct {
			name string
			b64  string
		}{
			{"empty", ""},
			{"whitespace", "   "},
			{"data-uri-empty", "data:image/png;base64,"},
			{"malformed", "not-valid-base64!!!"},
		} {
			rr := postImage(true, map[string]any{
				"socket":      fk.socketPath,
				"id":          7,
				"data_base64": tc.b64,
			})
			if rr.Code != http.StatusBadRequest {
				t.Fatalf("%s: got status %d, want 400 (%s)", tc.name, rr.Code, rr.Body.String())
			}
		}
	})

	t.Run("disallowed socket or invalid id returns 400", func(t *testing.T) {
		rr := postImage(true, map[string]any{
			"socket":      outside.socketPath,
			"id":          7,
			"data_base64": base64.StdEncoding.EncodeToString(samplePNG),
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("disallowed socket: got %d, want 400", rr.Code)
		}

		rr = postImage(true, map[string]any{
			"socket":      fk.socketPath,
			"id":          0,
			"data_base64": base64.StdEncoding.EncodeToString(samplePNG),
		})
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("invalid id: got %d, want 400", rr.Code)
		}
	})
}

func TestSendWindowFile(t *testing.T) {
	dir := testTempDir(t)
	fk := startTestKitty(t, dir, "kitty-file")
	outside := startTestKitty(t, dir, "other-file")

	const tok = "file-secret"
	srv := NewServer(Config{
		Token:      tok,
		SocketGlob: filepath.Join(dir, "kitty-*"),
	})

	postFile := func(withAuth bool, fields map[string]string, fileName string, fileContent []byte) *httptest.ResponseRecorder {
		var body bytes.Buffer
		mw := multipart.NewWriter(&body)
		for k, v := range fields {
			if err := mw.WriteField(k, v); err != nil {
				t.Fatalf("write field %s: %v", k, err)
			}
		}
		if fileContent != nil {
			part, err := mw.CreateFormFile("file", fileName)
			if err != nil {
				t.Fatalf("create form file: %v", err)
			}
			if _, err := part.Write(fileContent); err != nil {
				t.Fatalf("write form file: %v", err)
			}
		}
		if err := mw.Close(); err != nil {
			t.Fatalf("close multipart: %v", err)
		}

		req := httptest.NewRequest(http.MethodPost, "/api/window/file", &body)
		req.Header.Set("Content-Type", mw.FormDataContentType())
		if withAuth {
			req.Header.Set("Authorization", "Bearer "+tok)
		}
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		return rr
	}

	samplePDF := []byte("%PDF-1.7\nsample content\n")

	t.Run("unauthorized returns 401", func(t *testing.T) {
		rr := postFile(false, map[string]string{"socket": fk.socketPath, "id": "7"}, "spec.pdf", samplePDF)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("got status %d, want 401", rr.Code)
		}
	})

	t.Run("valid multipart upload saves file with sanitized name and sends path", func(t *testing.T) {
		fk.mu.Lock()
		fk.sentTexts = nil
		fk.sentKeys = nil
		fk.mu.Unlock()

		rr := postFile(true, map[string]string{
			"socket": fk.socketPath,
			"id":     "7",
		}, "My Report (final).pdf", samplePDF)
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}

		var resp struct {
			OK    bool   `json:"ok"`
			Path  string `json:"path"`
			Name  string `json:"name"`
			Bytes int64  `json:"bytes"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		t.Cleanup(func() { _ = os.Remove(resp.Path) })

		if !resp.OK || resp.Bytes != int64(len(samplePDF)) || resp.Name != "My_Report_final.pdf" {
			t.Fatalf("unexpected resp: %+v", resp)
		}
		if !strings.HasSuffix(resp.Path, "-My_Report_final.pdf") {
			t.Fatalf("expected sanitized suffix in path, got %q", resp.Path)
		}
		saved, err := os.ReadFile(resp.Path)
		if err != nil {
			t.Fatalf("read saved file %s: %v", resp.Path, err)
		}
		if !bytes.Equal(saved, samplePDF) {
			t.Fatalf("saved file bytes mismatch")
		}

		fk.mu.Lock()
		sentTexts := append([]string(nil), fk.sentTexts...)
		sentKeys := append([][]string(nil), fk.sentKeys...)
		fk.mu.Unlock()

		wantData := "base64:" + base64.StdEncoding.EncodeToString([]byte(resp.Path+" "))
		if len(sentTexts) != 1 || sentTexts[0] != wantData {
			t.Fatalf("sentTexts = %q, want [%q]", sentTexts, wantData)
		}
		if len(sentKeys) != 0 {
			t.Fatalf("expected no submit enter key when submit=false, got %+v", sentKeys)
		}
	})

	t.Run("explicit UTF-8 filename with caption and submit", func(t *testing.T) {
		fk.mu.Lock()
		fk.sentTexts = nil
		fk.sentKeys = nil
		fk.mu.Unlock()

		rr := postFile(true, map[string]string{
			"socket":   fk.socketPath,
			"id":       "7",
			"filename": "../../需求文档 v2.md",
			"caption":  "  summarize this file  ",
			"submit":   "true",
		}, "upload.bin", []byte("# Notes\n"))
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}

		var resp struct {
			OK    bool   `json:"ok"`
			Path  string `json:"path"`
			Name  string `json:"name"`
			Bytes int64  `json:"bytes"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		t.Cleanup(func() { _ = os.Remove(resp.Path) })

		if resp.Name != "需求文档_v2.md" || !strings.HasSuffix(resp.Path, "-需求文档_v2.md") {
			t.Fatalf("unexpected sanitized name/path: %+v", resp)
		}
		if filepath.Dir(resp.Path) != filepath.Join(os.TempDir(), "kitty-mobile-uploads") {
			t.Fatalf("file escaped upload dir: %q", resp.Path)
		}

		fk.mu.Lock()
		sentTexts := append([]string(nil), fk.sentTexts...)
		sentKeys := append([][]string(nil), fk.sentKeys...)
		fk.mu.Unlock()

		wantData := "base64:" + base64.StdEncoding.EncodeToString([]byte(resp.Path+" summarize this file"))
		if len(sentTexts) != 1 || sentTexts[0] != wantData {
			t.Fatalf("sentTexts = %q, want [%q]", sentTexts, wantData)
		}
		if len(sentKeys) != 1 || len(sentKeys[0]) != 1 || sentKeys[0][0] != "enter" {
			t.Fatalf("expected submit enter key, got %+v", sentKeys)
		}
	})

	t.Run("allows empty file when file part is present", func(t *testing.T) {
		rr := postFile(true, map[string]string{
			"socket": fk.socketPath,
			"id":     "7",
		}, "empty.txt", []byte{})
		if rr.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
		}
		var resp struct {
			OK    bool   `json:"ok"`
			Path  string `json:"path"`
			Bytes int64  `json:"bytes"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		t.Cleanup(func() { _ = os.Remove(resp.Path) })
		if !resp.OK || resp.Bytes != 0 {
			t.Fatalf("unexpected resp: %+v", resp)
		}
	})

	t.Run("rejects missing file, non-multipart, disallowed socket, and invalid id", func(t *testing.T) {
		rr := postFile(true, map[string]string{"socket": fk.socketPath, "id": "7"}, "", nil)
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("missing file: got %d, want 400", rr.Code)
		}

		req := httptest.NewRequest(http.MethodPost, "/api/window/file", strings.NewReader(`{}`))
		req.Header.Set("Authorization", "Bearer "+tok)
		req.Header.Set("Content-Type", "application/json")
		rr = httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("json body: got %d, want 400", rr.Code)
		}

		rr = postFile(true, map[string]string{"socket": outside.socketPath, "id": "7"}, "a.txt", []byte("hi"))
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("disallowed socket: got %d, want 400", rr.Code)
		}

		rr = postFile(true, map[string]string{"socket": fk.socketPath, "id": "0"}, "a.txt", []byte("hi"))
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("invalid id: got %d, want 400", rr.Code)
		}
	})

	t.Run("oversized file returns 413", func(t *testing.T) {
		prev := maxFileUploadBytes
		maxFileUploadBytes = 16
		t.Cleanup(func() { maxFileUploadBytes = prev })

		rr := postFile(true, map[string]string{"socket": fk.socketPath, "id": "7"}, "big.bin", bytes.Repeat([]byte("a"), 17))
		if rr.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("oversized file: got %d, want 413 (%s)", rr.Code, rr.Body.String())
		}
	})

	t.Run("sanitizeUploadFilename handles edge cases", func(t *testing.T) {
		cases := []struct {
			raw, ct, want string
		}{
			{"../../etc/passwd", "", "passwd"},
			{`C:\Users\me\data (1).csv`, "", "data_1.csv"},
			{"_.", "application/pdf", "file.pdf"},
			{"...", "text/plain; charset=utf-8", "file.txt"},
			{"-weird..name$.json", "", "weird.name.json"},
		}
		for _, tc := range cases {
			if got := sanitizeUploadFilename(tc.raw, tc.ct); got != tc.want {
				t.Fatalf("sanitizeUploadFilename(%q, %q) = %q, want %q", tc.raw, tc.ct, got, tc.want)
			}
		}
		longName := strings.Repeat("a", 200) + ".tar.gz"
		got := sanitizeUploadFilename(longName, "")
		if len(got) > 120 || !strings.HasSuffix(got, ".gz") {
			t.Fatalf("long filename not bounded with extension preserved: %q (len %d)", got, len(got))
		}
	})
}

func TestWSScreenMsgMarshalAndMetaSignature(t *testing.T) {
	t.Run("marshals explicit false booleans and metadata fields, omits nil pointers", func(t *testing.T) {
		atPromptFalse := false
		inAltTrue := true
		msg := wsScreenMsg{
			Type:              "screen",
			Socket:            "/tmp/kitty-1",
			WindowID:          7,
			ANSI:              "hello",
			Cols:              100,
			Rows:              30,
			Title:             "agy",
			Cwd:               "/tmp/work",
			Status:            "running",
			AtPrompt:          &atPromptFalse,
			InAlternateScreen: &inAltTrue,
			ForegroundProcesses: nonNilSlicePtr([]kitty.ForegroundProcess{
				{Cmdline: []string{"agy", "--model", "pro"}, Cwd: "/tmp/work", PID: 1234},
			}),
			Cmdline: nonNilSlicePtr([]string{"-zsh"}),
			ProgramStatus: nonNilSlicePtr([]kitty.ProgramStatus{
				{App: "antigravity", State: "working", Title: "Editing"},
			}),
			TS: 1700000000000,
		}

		raw, err := json.Marshal(msg)
		if err != nil {
			t.Fatalf("marshal wsScreenMsg: %v", err)
		}
		var m map[string]any
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatalf("unmarshal wsScreenMsg map: %v", err)
		}
		if v, ok := m["at_prompt"]; !ok || v != false {
			t.Fatalf("expected explicit at_prompt=false in JSON, got present=%v val=%v (%s)", ok, v, string(raw))
		}
		if v, ok := m["in_alternate_screen"]; !ok || v != true {
			t.Fatalf("expected explicit in_alternate_screen=true in JSON, got present=%v val=%v (%s)", ok, v, string(raw))
		}
		fg, ok := m["foreground_processes"].([]any)
		if !ok || len(fg) != 1 {
			t.Fatalf("expected 1 foreground_processes entry, got %#v", m["foreground_processes"])
		}
		cmdline, ok := m["cmdline"].([]any)
		if !ok || len(cmdline) != 1 || cmdline[0] != "-zsh" {
			t.Fatalf("expected cmdline [-zsh], got %#v", m["cmdline"])
		}
		ps, ok := m["program_status"].([]any)
		if !ok || len(ps) != 1 {
			t.Fatalf("expected 1 program_status entry, got %#v", m["program_status"])
		}

		// Explicit empty slices (via nonNilSlicePtr(nil)) must marshal as [] and never be omitted or null.
		cleared := wsScreenMsg{
			Type:                "screen",
			ANSI:                "x",
			Status:              "idle",
			AtPrompt:            &atPromptFalse,
			InAlternateScreen:   &atPromptFalse,
			ForegroundProcesses: nonNilSlicePtr[kitty.ForegroundProcess](nil),
			Cmdline:             nonNilSlicePtr[string](nil),
			ProgramStatus:       nonNilSlicePtr[kitty.ProgramStatus](nil),
			TS:                  2,
		}
		rawCleared, err := json.Marshal(cleared)
		if err != nil {
			t.Fatalf("marshal cleared wsScreenMsg: %v", err)
		}
		var rawFields map[string]json.RawMessage
		if err := json.Unmarshal(rawCleared, &rawFields); err != nil {
			t.Fatalf("unmarshal cleared raw fields: %v", err)
		}
		for _, key := range []string{"foreground_processes", "cmdline", "program_status"} {
			got, exists := rawFields[key]
			if !exists || string(got) != "[]" {
				t.Fatalf("expected explicit %q: [] in JSON, got exists=%v raw=%q (%s)", key, exists, string(got), string(rawCleared))
			}
		}

		// When pointers are nil (e.g. cachedMeta == nil), optional fields must be omitted.
		minimal := wsScreenMsg{Type: "screen", ANSI: "x", Status: "idle", TS: 1}
		rawMin, err := json.Marshal(minimal)
		if err != nil {
			t.Fatalf("marshal minimal wsScreenMsg: %v", err)
		}
		var mMin map[string]any
		if err := json.Unmarshal(rawMin, &mMin); err != nil {
			t.Fatalf("unmarshal minimal wsScreenMsg: %v", err)
		}
		for _, omitted := range []string{"at_prompt", "in_alternate_screen", "foreground_processes", "cmdline", "program_status"} {
			if _, exists := mMin[omitted]; exists {
				t.Fatalf("expected %q to be omitted when unset, got %s", omitted, string(rawMin))
			}
		}
	})

	t.Run("windowMetaSignature detects changes across all tracked metadata fields", func(t *testing.T) {
		if got := windowMetaSignature(nil); got != "" {
			t.Fatalf("windowMetaSignature(nil) = %q, want empty string", got)
		}

		base := func() *kitty.Window {
			return &kitty.Window{
				ID:                7,
				Title:             "zsh",
				Cwd:               "/tmp/work",
				Columns:           100,
				Lines:             30,
				AtPrompt:          true,
				InAlternateScreen: false,
				Cmdline:           []string{"-zsh"},
				ForegroundProcesses: []kitty.ForegroundProcess{
					{Cmdline: []string{"-zsh"}, Cwd: "/tmp/work", PID: 100},
				},
				ProgramStatus: []kitty.ProgramStatus{
					{App: "antigravity", State: "idle", Title: "Ready"},
				},
			}
		}

		baseSig := windowMetaSignature(base())
		if baseSig == "" {
			t.Fatal("expected non-empty base signature")
		}
		if same := windowMetaSignature(base()); same != baseSig {
			t.Fatalf("identical metadata produced different signatures: %q vs %q", same, baseSig)
		}

		mutations := []struct {
			name   string
			mutate func(*kitty.Window)
		}{
			{"at_prompt", func(w *kitty.Window) { w.AtPrompt = false }},
			{"in_alternate_screen", func(w *kitty.Window) { w.InAlternateScreen = true }},
			{"title", func(w *kitty.Window) { w.Title = "agy" }},
			{"cwd", func(w *kitty.Window) { w.Cwd = "/tmp/other" }},
			{"cmdline", func(w *kitty.Window) { w.Cmdline = []string{"/bin/bash"} }},
			{"foreground_processes", func(w *kitty.Window) {
				w.ForegroundProcesses = []kitty.ForegroundProcess{
					{Cmdline: []string{"agy"}, Cwd: "/tmp/work", PID: 200},
				}
			}},
			{"program_status", func(w *kitty.Window) {
				w.ProgramStatus = []kitty.ProgramStatus{
					{App: "antigravity", State: "working", Title: "Thinking"},
				}
			}},
		}

		for _, tc := range mutations {
			w := base()
			tc.mutate(w)
			if got := windowMetaSignature(w); got == baseSig {
				t.Fatalf("mutation %q did not change windowMetaSignature (%q)", tc.name, got)
			}
		}
	})
}

func TestWebSocketMetadataChangePushesFrame(t *testing.T) {
	prevInterval := wsMetaFetchInterval
	wsMetaFetchInterval = 40 * time.Millisecond
	t.Cleanup(func() { wsMetaFetchInterval = prevInterval })

	dir := testTempDir(t)
	fk := startTestKitty(t, dir, "kitty-meta")
	fk.mu.Lock()
	fk.screenText = "static screen output"
	fk.windows = []kitty.Window{
		{
			ID:                7,
			Title:             "agy",
			Cwd:               "/tmp/work",
			Columns:           100,
			Lines:             30,
			PID:               555,
			AtPrompt:          false,
			InAlternateScreen: true,
			Cmdline:           []string{"-zsh"},
			ForegroundProcesses: []kitty.ForegroundProcess{
				{Cmdline: []string{"agy"}, Cwd: "/tmp/work", PID: 777},
			},
			ProgramStatus: []kitty.ProgramStatus{
				{App: "antigravity", State: "idle", Title: "Ready"},
			},
		},
	}
	fk.mu.Unlock()

	const tok = "meta-secret"
	srv := NewServer(Config{
		Token:        tok,
		SocketGlob:   filepath.Join(dir, "kitty-*"),
		PingInterval: 500 * time.Millisecond,
		PongWait:     2 * time.Second,
	})
	ts := httptest.NewServer(srv)
	defer ts.Close()

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + fmt.Sprintf(
		"/ws/window?socket=%s&id=7&token=%s",
		url.QueryEscape(fk.socketPath),
		url.QueryEscape(tok),
	)
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("ws dial: %v", err)
	}
	defer conn.Close()

	// 1. Verify initial frame carries explicit false/true booleans and process metadata.
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, initialRaw, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("read initial raw frame: %v", err)
	}
	var initialMap map[string]any
	if err := json.Unmarshal(initialRaw, &initialMap); err != nil {
		t.Fatalf("unmarshal initial raw map: %v", err)
	}
	if v, ok := initialMap["at_prompt"]; !ok || v != false {
		t.Fatalf("initial frame missing explicit at_prompt=false: %s", string(initialRaw))
	}
	if v, ok := initialMap["in_alternate_screen"]; !ok || v != true {
		t.Fatalf("initial frame missing explicit in_alternate_screen=true: %s", string(initialRaw))
	}

	var initial wsScreenMsg
	if err := json.Unmarshal(initialRaw, &initial); err != nil {
		t.Fatalf("unmarshal initial wsScreenMsg: %v", err)
	}
	if initial.AtPrompt == nil || *initial.AtPrompt != false ||
		initial.InAlternateScreen == nil || *initial.InAlternateScreen != true ||
		initial.ForegroundProcesses == nil || len(*initial.ForegroundProcesses) != 1 || (*initial.ForegroundProcesses)[0].Cmdline[0] != "agy" ||
		initial.Cmdline == nil || len(*initial.Cmdline) != 1 || (*initial.Cmdline)[0] != "-zsh" ||
		initial.ProgramStatus == nil || len(*initial.ProgramStatus) != 1 || (*initial.ProgramStatus)[0].App != "antigravity" {
		t.Fatalf("unexpected initial metadata frame: %+v", initial)
	}

	// 2. Flip AtPrompt/InAlternateScreen and clear ProgramStatus WITHOUT changing ANSI screenText.
	fk.mu.Lock()
	fk.windows[0].AtPrompt = true
	fk.windows[0].InAlternateScreen = false
	fk.windows[0].Title = "zsh"
	fk.windows[0].ForegroundProcesses = []kitty.ForegroundProcess{
		{Cmdline: []string{"-zsh"}, Cwd: "/tmp/work", PID: 555},
	}
	fk.windows[0].ProgramStatus = nil
	fk.mu.Unlock()

	var (
		updated    wsScreenMsg
		updatedRaw []byte
	)
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		_ = conn.SetReadDeadline(deadline)
		_, raw, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("read metadata update frame: %v", err)
		}
		updatedRaw = raw
		updated = wsScreenMsg{}
		if err := json.Unmarshal(raw, &updated); err != nil {
			t.Fatalf("unmarshal metadata update frame: %v", err)
		}
		if updated.Type == "screen" &&
			updated.AtPrompt != nil && *updated.AtPrompt &&
			updated.InAlternateScreen != nil && !*updated.InAlternateScreen &&
			updated.Title == "zsh" &&
			updated.ForegroundProcesses != nil && len(*updated.ForegroundProcesses) == 1 && (*updated.ForegroundProcesses)[0].Cmdline[0] == "-zsh" &&
			updated.ProgramStatus != nil && len(*updated.ProgramStatus) == 0 {
			var rawFields map[string]json.RawMessage
			if err := json.Unmarshal(raw, &rawFields); err != nil {
				t.Fatalf("unmarshal updated raw fields: %v", err)
			}
			psRaw, ok := rawFields["program_status"]
			if !ok || string(psRaw) != "[]" {
				t.Fatalf("expected explicit \"program_status\":[] when cleared, got exists=%v raw=%q (%s)", ok, string(psRaw), string(raw))
			}
			if _, ok := rawFields["foreground_processes"]; !ok {
				t.Fatalf("expected explicit \"foreground_processes\" key in updated frame: %s", string(raw))
			}
			if _, ok := rawFields["cmdline"]; !ok {
				t.Fatalf("expected explicit \"cmdline\" key in updated frame: %s", string(raw))
			}
			return
		}
	}
	t.Fatalf("timed out waiting for metadata-triggered frame update; last frame: %s", string(updatedRaw))
}

func TestTailANSILines(t *testing.T) {
	t.Run("empty input", func(t *testing.T) {
		got, total, trunc := tailANSILines("", 10)
		if got != "" || total != 0 || trunc {
			t.Fatalf("got (%q, %d, %v), want (\"\", 0, false)", got, total, trunc)
		}
	})

	t.Run("under and at limit preserves exact text", func(t *testing.T) {
		in := "line1\nline2\nline3\n"
		for _, maxLines := range []int{0, 3, 10} {
			got, total, trunc := tailANSILines(in, maxLines)
			if got != in || total != 3 || trunc {
				t.Fatalf("maxLines=%d: got (%q, %d, %v), want (%q, 3, false)", maxLines, got, total, trunc, in)
			}
		}
	})

	t.Run("over limit with and without trailing newline", func(t *testing.T) {
		got, total, trunc := tailANSILines("l1\nl2\nl3\nl4\n", 2)
		if got != "l3\nl4\n" || total != 4 || !trunc {
			t.Fatalf("trailing newline: got (%q, %d, %v), want (\"l3\\nl4\\n\", 4, true)", got, total, trunc)
		}

		got, total, trunc = tailANSILines("l1\nl2\nl3\nl4", 2)
		if got != "l3\nl4" || total != 4 || !trunc {
			t.Fatalf("no trailing newline: got (%q, %d, %v), want (\"l3\\nl4\", 4, true)", got, total, trunc)
		}
	})

	t.Run("preserves active SGR across cut boundary and respects resets", func(t *testing.T) {
		// Bold + 24-bit fg + 256-color bg + reverse active across cut; OSC title ignored.
		in := "\x1b]0;title\x1b[31m\x07\x1b[1;7;38;2;255;128;0;48;5;235mhead1\nhead2\ntail1\ntail2\x1b[0m\n"
		got, total, trunc := tailANSILines(in, 2)
		want := "\x1b[1;7;38;2;255;128;0;48;5;235mtail1\ntail2\x1b[0m\n"
		if got != want || total != 4 || !trunc {
			t.Fatalf("SGR preservation: got (%q, %d, %v), want (%q, 4, true)", got, total, trunc, want)
		}

		// Full reset before cut produces no prefix.
		resetIn := "\x1b[1;31mhead1\x1b[0m\nhead2\ntail1\n"
		got, total, trunc = tailANSILines(resetIn, 1)
		if got != "tail1\n" || total != 3 || !trunc {
			t.Fatalf("reset before cut: got (%q, %d, %v), want (\"tail1\\n\", 3, true)", got, total, trunc)
		}

		// Partial reset (fg reset 39 keeps bold 1) and colon-subparam curly underline.
		partialIn := "\x1b[1;4:3;31mhead1\x1b[39m\ntail1\n"
		got, total, trunc = tailANSILines(partialIn, 1)
		wantPartial := "\x1b[1;4:3mtail1\n"
		if got != wantPartial || total != 2 || !trunc {
			t.Fatalf("partial reset: got (%q, %d, %v), want (%q, 2, true)", got, total, trunc, wantPartial)
		}
	})
}

func TestHTTPGetWindowTextMaxLines(t *testing.T) {
	dir := testTempDir(t)
	fk := startTestKitty(t, dir, "kitty-http-sb")
	fk.mu.Lock()
	fk.scrollback = "\x1b[32mline1\nline2\nline3\nline4\x1b[0m\n"
	fk.mu.Unlock()

	const tok = "http-sb-secret"
	srv := NewServer(Config{
		Token:      tok,
		SocketGlob: filepath.Join(dir, "kitty-*"),
	})

	doGet := func(rawQuery string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/api/window/text?"+rawQuery, nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		rr := httptest.NewRecorder()
		srv.ServeHTTP(rr, req)
		return rr
	}

	q := url.Values{}
	q.Set("socket", fk.socketPath)
	q.Set("id", "7")
	q.Set("extent", "all")
	q.Set("max_lines", "2")
	rr := doGet(q.Encode())
	if rr.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
	}
	var resp struct {
		Text       string `json:"text"`
		Truncated  bool   `json:"truncated"`
		TotalLines int    `json:"total_lines"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	want := "\x1b[32mline3\nline4\x1b[0m\n"
	if resp.Text != want || !resp.Truncated || resp.TotalLines != 4 {
		t.Fatalf("unexpected max_lines response: %+v, want text=%q truncated=true total_lines=4", resp, want)
	}

	// Invalid max_lines -> 400
	q.Set("max_lines", "-5")
	rr = doGet(q.Encode())
	if rr.Code != http.StatusBadRequest {
		t.Fatalf("negative max_lines: got %d, want 400", rr.Code)
	}
}

func TestWebSocketScrollbackAsyncBoundedAndStaleDrop(t *testing.T) {
	dir := testTempDir(t)
	fk := startTestKitty(t, dir, "kitty-ws-sb")
	fk.mu.Lock()
	fk.windows = []kitty.Window{
		{ID: 7, PID: 101, Title: "win-7", Cwd: "/tmp/7", Columns: 100, Lines: 30},
		{ID: 8, PID: 102, Title: "win-8", Cwd: "/tmp/8", Columns: 100, Lines: 30},
	}
	fk.screenText = "live-screen"
	fk.scrollback = "\x1b[1;34ml1\nl2\nl3\nl4\nl5\x1b[0m\n"
	fk.scrollbackDelay = 180 * time.Millisecond
	fk.mu.Unlock()

	const tok = "ws-sb-secret"
	srv := NewServer(Config{
		Token:        tok,
		SocketGlob:   filepath.Join(dir, "kitty-*"),
		PingInterval: 500 * time.Millisecond,
		PongWait:     2 * time.Second,
	})
	ts := httptest.NewServer(srv)
	defer ts.Close()

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + fmt.Sprintf(
		"/ws/window?socket=%s&id=7&token=%s",
		url.QueryEscape(fk.socketPath),
		url.QueryEscape(tok),
	)
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("ws dial: %v", err)
	}
	defer conn.Close()

	// Drain initial screen frame.
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var first wsScreenMsg
	if err := conn.ReadJSON(&first); err != nil {
		t.Fatalf("read initial frame: %v", err)
	}

	// 1. Send slow get_scrollback with max_lines=2 immediately followed by ping.
	//    Verify pong arrives BEFORE scrollback (non-blocking reader loop), and scrollback is sliced with SGR preserved.
	if err := conn.WriteJSON(wsClientMsg{Type: "get_scrollback", MaxLines: 2}); err != nil {
		t.Fatalf("write get_scrollback: %v", err)
	}
	if err := conn.WriteJSON(wsClientMsg{Type: "ping"}); err != nil {
		t.Fatalf("write ping: %v", err)
	}

	var (
		gotPongBeforeSB bool
		gotSB           bool
		sbMsg           wsScrollbackMsg
	)
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) && !gotSB {
		_ = conn.SetReadDeadline(deadline)
		_, raw, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("read ws msg: %v", err)
		}
		var header struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal(raw, &header); err != nil {
			t.Fatalf("unmarshal header: %v", err)
		}
		switch header.Type {
		case "pong":
			if !gotSB {
				gotPongBeforeSB = true
			}
		case "scrollback":
			if err := json.Unmarshal(raw, &sbMsg); err != nil {
				t.Fatalf("unmarshal scrollback: %v", err)
			}
			gotSB = true
		}
	}
	if !gotPongBeforeSB {
		t.Fatal("expected pong to arrive while slow get_scrollback was in flight")
	}
	wantANSI := "\x1b[1;34ml4\nl5\x1b[0m\n"
	if sbMsg.WindowID != 7 || sbMsg.ANSI != wantANSI || !sbMsg.Truncated || sbMsg.TotalLines != 5 || sbMsg.Cols != 100 || sbMsg.Rows != 30 {
		t.Fatalf("unexpected scrollback msg: %+v, want ansi=%q truncated=true total_lines=5", sbMsg, wantANSI)
	}

	// 2. Send get_scrollback on window 7, then immediately switch_window to window 8.
	//    The stale window-7 scrollback must be dropped cleanly.
	if err := conn.WriteJSON(wsClientMsg{Type: "get_scrollback", MaxLines: 2}); err != nil {
		t.Fatalf("write second get_scrollback: %v", err)
	}
	time.Sleep(20 * time.Millisecond)
	if err := conn.WriteJSON(wsClientMsg{Type: "switch_window", Socket: fk.socketPath, ID: 8}); err != nil {
		t.Fatalf("write switch_window: %v", err)
	}

	var switchedTo8 bool
	waitEnd := time.Now().Add(450 * time.Millisecond)
	for time.Now().Before(waitEnd) {
		_ = conn.SetReadDeadline(waitEnd)
		_, raw, err := conn.ReadMessage()
		if err != nil {
			// Read deadline expiry is expected once window 8 screen frame arrived and no stale scrollback came.
			break
		}
		var header struct {
			Type     string `json:"type"`
			WindowID int    `json:"window_id"`
		}
		if err := json.Unmarshal(raw, &header); err != nil {
			t.Fatalf("unmarshal header: %v", err)
		}
		if header.Type == "scrollback" && header.WindowID == 7 {
			t.Fatalf("received stale scrollback for window 7 after switching to window 8: %s", string(raw))
		}
		if header.Type == "screen" && header.WindowID == 8 {
			switchedTo8 = true
		}
	}
	if !switchedTo8 {
		t.Fatal("expected screen frame for window 8 after switch_window")
	}
}
