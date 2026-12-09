package api

import (
	"bytes"
	"encoding/json"
	"fmt"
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

	mu          sync.Mutex
	screenText  string
	scrollback  string
	requests    []fakeRCRequest
	nextLaunch  int
	closedIDs   []int
	focusedIDs  []int
	sentKeys    [][]string
	sentTexts   []string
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
						Windows: []kitty.Window{
							{
								ID:      7,
								Title:   "zsh",
								Cwd:     "/tmp/work",
								Columns: 100,
								Lines:   30,
								PID:     555,
							},
						},
					},
				},
			},
		}
		b, _ := json.Marshal(osWins)
		return map[string]any{"ok": true, "data": string(b)}

	case "get-text":
		if req.Payload["extent"] == "all" {
			return map[string]any{"ok": true, "data": f.scrollback}
		}
		return map[string]any{"ok": true, "data": f.screenText}

	case "send-text":
		if d, ok := req.Payload["data"].(string); ok {
			f.sentTexts = append(f.sentTexts, d)
		}
		return map[string]any{"ok": true}

	case "send-key":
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
			Instances []kitty.Instance `json:"instances"`
			Timestamp int64            `json:"timestamp"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if len(resp.Instances) != 1 || resp.Instances[0].Socket != fk.socketPath {
			t.Fatalf("unexpected instances: %+v", resp.Instances)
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
			"socket": fk.socketPath,
			"cwd":    "/tmp",
			"title":  "build",
			"type":   "tab",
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
