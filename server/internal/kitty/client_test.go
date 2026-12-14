package kitty

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type recordedReq struct {
	Async   string         `json:"async"`
	Cmd     string         `json:"cmd"`
	Version []int          `json:"version"`
	Payload map[string]any `json:"payload"`
}

type fakeKittyServer struct {
	socketPath string
	ln         net.Listener
	mu         sync.Mutex
	requests   []recordedReq
	handler    func(req recordedReq) (ok bool, data any, errMsg string)
	rawReply   []byte // if non-nil, write verbatim instead of DCS JSON
}

func startFakeKitty(t *testing.T, dir, name string, handler func(req recordedReq) (bool, any, string)) *fakeKittyServer {
	t.Helper()
	sockPath := filepath.Join(dir, name)
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatalf("listen unix %s: %v", sockPath, err)
	}
	f := &fakeKittyServer{
		socketPath: sockPath,
		ln:         ln,
		handler:    handler,
	}
	go f.serve()
	t.Cleanup(func() {
		_ = ln.Close()
		_ = os.Remove(sockPath)
	})
	return f
}

func (f *fakeKittyServer) serve() {
	prefix := []byte(dcsPrefix)
	suffix := []byte(dcsSuffix)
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
			var req recordedReq
			if err := json.Unmarshal(raw[start+len(prefix):end], &req); err != nil {
				return
			}
			f.mu.Lock()
			f.requests = append(f.requests, req)
			rawReply := f.rawReply
			handler := f.handler
			f.mu.Unlock()

			if rawReply != nil {
				_, _ = c.Write(rawReply)
				return
			}

			ok, data, errMsg := handler(req)
			resp := map[string]any{"ok": ok}
			if data != nil {
				resp["data"] = data
			}
			if errMsg != "" {
				resp["error"] = errMsg
			}
			body, _ := json.Marshal(resp)
			var out bytes.Buffer
			out.WriteString(dcsPrefix)
			out.Write(body)
			out.WriteString(dcsSuffix)
			_, _ = c.Write(out.Bytes())
		}(conn)
	}
}

func (f *fakeKittyServer) lastRequest() (recordedReq, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.requests) == 0 {
		return recordedReq{}, false
	}
	return f.requests[len(f.requests)-1], true
}

func shortTempDir(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "km-kitty-*")
	if err != nil {
		t.Fatalf("mkdirtemp: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return dir
}

func TestDCSFramingAndUnframing(t *testing.T) {
	frame, err := encodeCommandFrame("ls", map[string]any{"match": "id:1"})
	if err != nil {
		t.Fatalf("encodeCommandFrame: %v", err)
	}
	if !bytes.HasPrefix(frame, []byte(dcsPrefix)) {
		t.Fatalf("missing DCS prefix: %q", frame)
	}
	if !bytes.HasSuffix(frame, []byte(dcsSuffix)) {
		t.Fatalf("missing DCS suffix: %q", frame)
	}
	inner := frame[len(dcsPrefix) : len(frame)-len(dcsSuffix)]
	var decoded recordedReq
	if err := json.Unmarshal(inner, &decoded); err != nil {
		t.Fatalf("unmarshal encoded frame: %v", err)
	}
	if decoded.Cmd != "ls" || decoded.Payload["match"] != "id:1" {
		t.Fatalf("unexpected decoded frame: %+v", decoded)
	}

	t.Run("valid response frame", func(t *testing.T) {
		raw := []byte(dcsPrefix + `{"ok":true,"data":"hello"}` + dcsSuffix)
		data, err := decodeResponseFrame("get-text", raw)
		if err != nil {
			t.Fatalf("decodeResponseFrame: %v", err)
		}
		if string(data) != `"hello"` {
			t.Fatalf("got %s, want %q", data, "hello")
		}
	})

	t.Run("missing prefix or suffix", func(t *testing.T) {
		if _, err := decodeResponseFrame("ls", []byte(`{"ok":true}`)); err == nil {
			t.Fatal("expected error for missing DCS framing")
		}
		if _, err := decodeResponseFrame("ls", []byte(dcsPrefix+`{"ok":true}`)); err == nil {
			t.Fatal("expected error for missing DCS suffix")
		}
		if _, err := decodeResponseFrame("ls", []byte(dcsPrefix+dcsSuffix)); err == nil {
			t.Fatal("expected error for empty DCS body")
		}
	})

	t.Run("malformed json", func(t *testing.T) {
		raw := []byte(dcsPrefix + `{not-json` + dcsSuffix)
		if _, err := decodeResponseFrame("ls", raw); err == nil {
			t.Fatal("expected error for malformed JSON")
		}
	})

	t.Run("kitty error response", func(t *testing.T) {
		raw := []byte(dcsPrefix + `{"ok":false,"error":"No matching window"}` + dcsSuffix)
		_, err := decodeResponseFrame("get-text", raw)
		if err == nil || !strings.Contains(err.Error(), "No matching window") {
			t.Fatalf("expected kitty error, got %v", err)
		}
	})

	t.Run("kitty error response with empty message", func(t *testing.T) {
		raw := []byte(dcsPrefix + `{"ok":false}` + dcsSuffix)
		_, err := decodeResponseFrame("get-text", raw)
		if err == nil || !strings.Contains(err.Error(), "unknown kitty remote control error") {
			t.Fatalf("expected default unknown error, got %v", err)
		}
	})
}

func TestDiscoverAndAllowSocket(t *testing.T) {
	dir := shortTempDir(t)
	s1 := startFakeKitty(t, dir, "kitty-100", func(req recordedReq) (bool, any, string) {
		return true, nil, ""
	})
	// Regular file matching glob must be ignored
	regFile := filepath.Join(dir, "kitty-regular")
	if err := os.WriteFile(regFile, []byte("not a socket"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Socket not matching glob
	otherSock := startFakeKitty(t, dir, "other-200", func(req recordedReq) (bool, any, string) {
		return true, nil, ""
	})

	glob := filepath.Join(dir, "kitty-*")
	sockets, err := DiscoverSockets(glob)
	if err != nil {
		t.Fatalf("DiscoverSockets: %v", err)
	}
	if len(sockets) != 1 || sockets[0] != s1.socketPath {
		t.Fatalf("got sockets %v, want [%s]", sockets, s1.socketPath)
	}

	if !IsAllowedSocket(glob, s1.socketPath) {
		t.Fatalf("expected %s to be allowed", s1.socketPath)
	}
	if IsAllowedSocket(glob, regFile) {
		t.Fatalf("regular file %s must not be allowed", regFile)
	}
	if IsAllowedSocket(glob, otherSock.socketPath) {
		t.Fatalf("socket outside glob %s must not be allowed", otherSock.socketPath)
	}
	if IsAllowedSocket(glob, "") {
		t.Fatal("empty socket path must not be allowed")
	}
}

func TestFakeUnixSocketCommands(t *testing.T) {
	dir := shortTempDir(t)

	sampleOSWindows := []OSWindow{
		{
			ID:        1,
			IsActive:  true,
			IsFocused: true,
			Tabs: []Tab{
				{
					ID:        10,
					Title:     "main",
					IsActive:  true,
					IsFocused: true,
					Layout:    "tall",
					Windows: []Window{
						{
							ID:      42,
							Title:   "nvim",
							Cwd:     "/home/stone/project",
							Columns: 120,
							Lines:   40,
							PID:     1234,
						},
					},
				},
			},
		},
	}

	fake := startFakeKitty(t, dir, "kitty-main", func(req recordedReq) (bool, any, string) {
		switch req.Cmd {
		case "ls":
			b, _ := json.Marshal(sampleOSWindows)
			return true, string(b), ""
		case "get-text":
			if req.Payload["match"] == "id:999" {
				return false, nil, "window 999 not found"
			}
			return true, "\x1b[32mhello\x1b[0m\n", ""
		case "send-text":
			return true, nil, ""
		case "send-key":
			return true, nil, ""
		case "focus-window":
			return true, nil, ""
		case "launch":
			if req.Payload["type"] == "tab" {
				return true, "77", "" // test stringified integer ID
			}
			return true, 76, "" // test JSON integer ID
		case "close-window":
			if req.Payload["match"] == "id:999" {
				return false, nil, "no such window"
			}
			return true, nil, ""
		case "focus-tab":
			if req.Payload["match"] == "id:999" {
				return false, nil, "no such tab"
			}
			return true, nil, ""
		case "close-tab":
			if req.Payload["match"] == "id:999" {
				return false, nil, "no such tab"
			}
			return true, nil, ""
		case "set-window-title":
			if req.Payload["match"] == "id:999" {
				return false, nil, "no such window"
			}
			return true, nil, ""
		case "scroll-window":
			if req.Payload["match"] == "id:999" {
				return false, nil, "no such window"
			}
			return true, nil, ""
		default:
			return false, nil, "unsupported cmd: " + req.Cmd
		}
	})

	ctx := context.Background()

	t.Run("ls and ListInstances and GetWindowMeta", func(t *testing.T) {
		osWins, err := ListOSWindows(ctx, fake.socketPath)
		if err != nil {
			t.Fatalf("ListOSWindows: %v", err)
		}
		if len(osWins) != 1 || len(osWins[0].Tabs) != 1 || osWins[0].Tabs[0].Windows[0].ID != 42 {
			t.Fatalf("unexpected osWins: %+v", osWins)
		}

		instances, err := ListInstances(ctx, filepath.Join(dir, "kitty-*"))
		if err != nil {
			t.Fatalf("ListInstances: %v", err)
		}
		if len(instances) != 1 || instances[0].Name != "kitty-main" {
			t.Fatalf("unexpected instances: %+v", instances)
		}

		meta, err := GetWindowMeta(ctx, fake.socketPath, 42)
		if err != nil {
			t.Fatalf("GetWindowMeta: %v", err)
		}
		if meta.Title != "nvim" || meta.Columns != 120 || meta.Lines != 40 {
			t.Fatalf("unexpected meta: %+v", meta)
		}

		if _, err := GetWindowMeta(ctx, fake.socketPath, 999); err == nil {
			t.Fatal("expected error for missing window id")
		}
	})

	t.Run("ls with direct array data", func(t *testing.T) {
		directFake := startFakeKitty(t, dir, "kitty-direct", func(req recordedReq) (bool, any, string) {
			return true, sampleOSWindows, ""
		})
		osWins, err := ListOSWindows(ctx, directFake.socketPath)
		if err != nil {
			t.Fatalf("ListOSWindows direct array: %v", err)
		}
		if len(osWins) != 1 || osWins[0].ID != 1 {
			t.Fatalf("unexpected osWins: %+v", osWins)
		}
	})

	t.Run("get-text", func(t *testing.T) {
		txt, err := GetText(ctx, fake.socketPath, 42, "", true, true)
		if err != nil {
			t.Fatalf("GetText: %v", err)
		}
		if txt != "\x1b[32mhello\x1b[0m\n" {
			t.Fatalf("unexpected text: %q", txt)
		}
		req, _ := fake.lastRequest()
		if req.Cmd != "get-text" || req.Payload["extent"] != "screen" || req.Payload["match"] != "id:42" {
			t.Fatalf("unexpected get-text req: %+v", req)
		}

		if _, err := GetText(ctx, fake.socketPath, 999, "all", false, false); err == nil {
			t.Fatal("expected error from kitty for id:999")
		}
	})

	t.Run("send-text", func(t *testing.T) {
		// Empty text is a no-op
		if err := SendText(ctx, fake.socketPath, 42, "", ""); err != nil {
			t.Fatalf("SendText empty: %v", err)
		}

		input := "echo hi\n"
		if err := SendText(ctx, fake.socketPath, 42, input, "auto"); err != nil {
			t.Fatalf("SendText: %v", err)
		}
		req, _ := fake.lastRequest()
		if req.Cmd != "send-text" || req.Payload["match"] != "id:42" || req.Payload["bracketed_paste"] != "auto" {
			t.Fatalf("unexpected send-text req: %+v", req)
		}
		wantData := "base64:" + base64.StdEncoding.EncodeToString([]byte(input))
		if req.Payload["data"] != wantData {
			t.Fatalf("got data %v, want %s", req.Payload["data"], wantData)
		}
	})

	t.Run("send-key", func(t *testing.T) {
		// Whitespace-only keys are a no-op
		if err := SendKey(ctx, fake.socketPath, 42, []string{" ", ""}); err != nil {
			t.Fatalf("SendKey empty: %v", err)
		}

		if err := SendKey(ctx, fake.socketPath, 42, []string{" ctrl+c ", "", "enter"}); err != nil {
			t.Fatalf("SendKey: %v", err)
		}
		req, _ := fake.lastRequest()
		if req.Cmd != "send-key" || req.Payload["match"] != "id:42" {
			t.Fatalf("unexpected send-key req: %+v", req)
		}
		keys, _ := req.Payload["keys"].([]any)
		if len(keys) != 2 || keys[0] != "ctrl+c" || keys[1] != "enter" {
			t.Fatalf("unexpected keys: %+v", keys)
		}
	})

	t.Run("focus-window", func(t *testing.T) {
		if err := FocusWindow(ctx, fake.socketPath, 42); err != nil {
			t.Fatalf("FocusWindow: %v", err)
		}
		req, _ := fake.lastRequest()
		if req.Cmd != "focus-window" || req.Payload["match"] != "id:42" {
			t.Fatalf("unexpected focus-window req: %+v", req)
		}
	})

	t.Run("launch window and tab", func(t *testing.T) {
		id, err := LaunchWindow(ctx, fake.socketPath, LaunchOptions{Cwd: "/tmp", Title: "dev"})
		if err != nil {
			t.Fatalf("LaunchWindow default: %v", err)
		}
		if id != 76 {
			t.Fatalf("got id %d, want 76", id)
		}
		req, _ := fake.lastRequest()
		if req.Cmd != "launch" || req.Payload["type"] != "window" || req.Payload["cwd"] != "/tmp" || req.Payload["window_title"] != "dev" {
			t.Fatalf("unexpected launch req: %+v", req)
		}
		if _, hasTabTitle := req.Payload["tab_title"]; hasTabTitle {
			t.Fatalf("window launch should not set tab_title: %+v", req.Payload)
		}

		tabID, err := LaunchWindow(ctx, fake.socketPath, LaunchOptions{Cwd: "/home", Title: "logs", Type: "tab"})
		if err != nil {
			t.Fatalf("LaunchWindow tab: %v", err)
		}
		if tabID != 77 {
			t.Fatalf("got tab id %d, want 77", tabID)
		}
		req, _ = fake.lastRequest()
		if req.Payload["type"] != "tab" || req.Payload["tab_title"] != "logs" || req.Payload["window_title"] != "logs" {
			t.Fatalf("unexpected tab launch req: %+v", req)
		}
		if _, hasLocation := req.Payload["location"]; hasLocation {
			t.Fatalf("launch without location should omit location key: %+v", req.Payload)
		}

		splitID, err := LaunchWindow(ctx, fake.socketPath, LaunchOptions{Cwd: "/tmp", Title: "pane", Type: "window", Location: "vsplit"})
		if err != nil {
			t.Fatalf("LaunchWindow vsplit: %v", err)
		}
		if splitID != 76 {
			t.Fatalf("got split id %d, want 76", splitID)
		}
		req, _ = fake.lastRequest()
		if req.Payload["type"] != "window" || req.Payload["location"] != "vsplit" {
			t.Fatalf("unexpected vsplit launch req: %+v", req)
		}
	})

	t.Run("close-window", func(t *testing.T) {
		if err := CloseWindow(ctx, fake.socketPath, 42); err != nil {
			t.Fatalf("CloseWindow: %v", err)
		}
		req, _ := fake.lastRequest()
		if req.Cmd != "close-window" || req.Payload["match"] != "id:42" {
			t.Fatalf("unexpected close-window req: %+v", req)
		}
		if err := CloseWindow(ctx, fake.socketPath, 999); err == nil {
			t.Fatal("expected error closing unknown window")
		}
	})

	t.Run("focus-tab", func(t *testing.T) {
		if err := FocusTab(ctx, fake.socketPath, 10); err != nil {
			t.Fatalf("FocusTab: %v", err)
		}
		req, _ := fake.lastRequest()
		if req.Cmd != "focus-tab" || req.Payload["match"] != "id:10" {
			t.Fatalf("unexpected focus-tab req: %+v", req)
		}
		if err := FocusTab(ctx, fake.socketPath, 999); err == nil {
			t.Fatal("expected error focusing unknown tab")
		}
	})

	t.Run("close-tab", func(t *testing.T) {
		if err := CloseTab(ctx, fake.socketPath, 10); err != nil {
			t.Fatalf("CloseTab: %v", err)
		}
		req, _ := fake.lastRequest()
		if req.Cmd != "close-tab" || req.Payload["match"] != "id:10" {
			t.Fatalf("unexpected close-tab req: %+v", req)
		}
		if err := CloseTab(ctx, fake.socketPath, 999); err == nil {
			t.Fatal("expected error closing unknown tab")
		}
	})

	t.Run("set-window-title", func(t *testing.T) {
		if err := SetWindowTitle(ctx, fake.socketPath, 42, "agent-build"); err != nil {
			t.Fatalf("SetWindowTitle: %v", err)
		}
		req, _ := fake.lastRequest()
		if req.Cmd != "set-window-title" || req.Payload["match"] != "id:42" || req.Payload["title"] != "agent-build" {
			t.Fatalf("unexpected set-window-title req: %+v", req)
		}

		// Empty title resets window title
		if err := SetWindowTitle(ctx, fake.socketPath, 42, ""); err != nil {
			t.Fatalf("SetWindowTitle empty: %v", err)
		}
		req, _ = fake.lastRequest()
		if req.Cmd != "set-window-title" || req.Payload["match"] != "id:42" || req.Payload["title"] != "" {
			t.Fatalf("unexpected empty set-window-title req: %+v", req)
		}

		if err := SetWindowTitle(ctx, fake.socketPath, 999, "nope"); err == nil {
			t.Fatal("expected error setting title on unknown window")
		}
	})

	t.Run("scroll-window", func(t *testing.T) {
		cases := []struct {
			name   string
			amount any
			want   []any
		}{
			{name: "page_up", amount: "page_up", want: []any{"page_up"}},
			{name: "page_down", amount: "page_down", want: []any{"page_down"}},
			{name: "home maps to start", amount: "home", want: []any{"start"}},
			{name: "end", amount: "end", want: []any{"end"}},
			{name: "positive int", amount: 5, want: []any{float64(5), "v"}},
			{name: "negative int", amount: -10, want: []any{float64(-10), "v"}},
			{name: "whole float64", amount: float64(3), want: []any{float64(3), "v"}},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				if err := ScrollWindow(ctx, fake.socketPath, 42, tc.amount); err != nil {
					t.Fatalf("ScrollWindow(%v): %v", tc.amount, err)
				}
				req, ok := fake.lastRequest()
				if !ok || req.Cmd != "scroll-window" || req.Payload["match"] != "id:42" {
					t.Fatalf("unexpected scroll-window req: %+v", req)
				}
				gotAmt, ok := req.Payload["amount"].([]any)
				if !ok || len(gotAmt) != len(tc.want) {
					t.Fatalf("got amount %#v, want %#v", req.Payload["amount"], tc.want)
				}
				for i := range tc.want {
					if gotAmt[i] != tc.want[i] {
						t.Fatalf("amount[%d] = %#v, want %#v", i, gotAmt[i], tc.want[i])
					}
				}
			})
		}

		invalidAmounts := []any{nil, "", "sideways", 1.5, true, []any{}}
		for _, bad := range invalidAmounts {
			if err := ScrollWindow(ctx, fake.socketPath, 42, bad); err == nil {
				t.Fatalf("expected error for invalid amount %#v", bad)
			}
		}

		if err := ScrollWindow(ctx, fake.socketPath, 999, "page_up"); err == nil {
			t.Fatal("expected error scrolling unknown window")
		}
	})

	t.Run("invalid response frame over socket", func(t *testing.T) {
		badFake := startFakeKitty(t, dir, "kitty-bad", nil)
		badFake.rawReply = []byte("garbage without dcs")
		_, err := SendCommand(ctx, badFake.socketPath, "ls", nil)
		if err == nil || errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("expected invalid frame error, got %v", err)
		}
	})
}

func TestParseKittyColors(t *testing.T) {
	t.Run("parses full palette including tab and border colors", func(t *testing.T) {
		raw := strings.Join([]string{
			"foreground                #cdd6f4",
			"background                #1e1e2e",
			"cursor                    #f5e0dc",
			"selection_foreground      #1e1e2e",
			"selection_background      #f5e0dc",
			"active_tab_foreground     #11111b",
			"active_tab_background     #cba6f7",
			"active_border_color       #b4befe",
			"inactive_border_color     none",
			"color0                    #45475a",
			"color1                    #f38ba8",
			"color2                    #a6e3a1",
			"color3                    #f9e2af",
			"color4                    #89b4fa",
			"color5                    #f5c2e7",
			"color6                    #94e2d5",
			"color7                    #bac2de",
			"color8                    #585b70",
			"color9                    #f38ba8",
			"color10                   #a6e3a1",
			"color11                   #f9e2af",
			"color12                   #89b4fa",
			"color13                   #f5c2e7",
			"color14                   #94e2d5",
			"color15                   #a6adc8",
		}, "\n")

		c := ParseKittyColors(raw)
		if c == nil {
			t.Fatal("expected non-nil ThemeColors")
		}
		if c.Background != "#1e1e2e" || c.Foreground != "#cdd6f4" || c.Cursor != "#f5e0dc" {
			t.Fatalf("unexpected core colors: %+v", c)
		}
		if c.SelectionBackground != "#f5e0dc" || c.SelectionForeground != "#1e1e2e" {
			t.Fatalf("unexpected selection colors: %+v", c)
		}
		if c.ActiveTabBackground != "#cba6f7" {
			t.Fatalf("ActiveTabBackground = %q, want #cba6f7", c.ActiveTabBackground)
		}
		if c.ActiveTabForeground != "#11111b" {
			t.Fatalf("ActiveTabForeground = %q, want #11111b", c.ActiveTabForeground)
		}
		if c.ActiveBorderColor != "#b4befe" {
			t.Fatalf("ActiveBorderColor = %q, want #b4befe", c.ActiveBorderColor)
		}
		if c.Black != "#45475a" || c.BrightWhite != "#a6adc8" {
			t.Fatalf("unexpected ANSI colors: black=%q brightWhite=%q", c.Black, c.BrightWhite)
		}

		// Verify JSON field names match xterm.js / mobile contract
		encoded, err := json.Marshal(c)
		if err != nil {
			t.Fatalf("marshal ThemeColors: %v", err)
		}
		var asMap map[string]string
		if err := json.Unmarshal(encoded, &asMap); err != nil {
			t.Fatalf("unmarshal ThemeColors map: %v", err)
		}
		if asMap["activeTabBackground"] != "#cba6f7" || asMap["activeTabForeground"] != "#11111b" || asMap["activeBorderColor"] != "#b4befe" {
			t.Fatalf("unexpected JSON keys/values: %+v", asMap)
		}
	})

	t.Run("ignores non-hex values and returns nil when empty", func(t *testing.T) {
		raw := "background none\nactive_tab_background none\nactive_border_color none\n"
		if c := ParseKittyColors(raw); c != nil {
			t.Fatalf("expected nil for non-hex values, got %+v", c)
		}
		if c := ParseKittyColors(""); c != nil {
			t.Fatalf("expected nil for empty string, got %+v", c)
		}
	})
}
