package api

import (
	"bytes"
	"context"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestDevAuth(t *testing.T) {
	for _, test := range []struct {
		token, header, origin string
		status                int
	}{
		{"secret", "", "", 401},
		{"secret", "Bearer secret", "https://other.example", 401},
		{"", "Bearer ", "", 401},
		{"secret", "Bearer secret", "", 200},
	} {
		s := NewServer(Config{Token: test.token, SocketGlob: filepath.Join(t.TempDir(), "none-*")})
		for _, path := range []string{"/api/dev/services", "/ws/dev/preview", "/ws/dev/adb"} {
			if test.status == 200 && path != "/api/dev/services" {
				continue
			}
			r := httptest.NewRequest(http.MethodGet, path+"?token=secret", nil)
			r.Header.Set("Authorization", test.header)
			r.Header.Set("Origin", test.origin)
			w := httptest.NewRecorder()
			s.ServeHTTP(w, r)
			if w.Code != test.status || w.Header().Get("Access-Control-Allow-Origin") != "" || w.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
			}
		}
	}
}

func TestNoArbitraryPreviewPort(t *testing.T) {
	srv := httptest.NewServer(NewServer(Config{Token: "test"}))
	defer srv.Close()
	c, r, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"/ws/dev/preview?id=127.0.0.1:9000", http.Header{"Authorization": {"Bearer test"}})
	if err == nil {
		c.Close()
		t.Fatal("caller-supplied host was accepted")
	}
	if r == nil || r.StatusCode != 404 {
		t.Fatal(err)
	}
}

func TestADBRequestValidation(t *testing.T) {
	dir := t.TempDir()
	called := filepath.Join(dir, "called")
	if err := os.WriteFile(filepath.Join(dir, "adb"), []byte("#!/bin/sh\ntouch "+called+"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	srv := httptest.NewServer(NewServer(Config{Token: "test"}))
	defer srv.Close()
	for _, request := range []string{`{"mode":"shell"}`, `{"mode":"pair","code":"1234"}`, `{"mode":"pair","code":"1234567"}`, `{"mode":"pair","code":"12;345"}`} {
		c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"/ws/dev/adb", http.Header{"Authorization": {"Bearer test"}})
		if err != nil {
			t.Fatal(err)
		}
		c.SetReadDeadline(time.Now().Add(time.Second))
		if err = c.WriteMessage(websocket.TextMessage, []byte(request)); err != nil {
			t.Fatal(err)
		}
		if _, _, err = c.ReadMessage(); err == nil {
			t.Fatal("accepted", request)
		}
		c.Close()
	}
	if _, err := os.Stat(called); !os.IsNotExist(err) {
		t.Fatal("unexpected adb invocation")
	}
}

func TestDevStream(t *testing.T) {
	s := NewServer(Config{})
	client, peer := net.Pipe()
	defer peer.Close()
	peer.SetDeadline(time.Now().Add(5 * time.Second))
	result := make(chan string, 1)
	done := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(done)
		ws, err := s.upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		s.pipe(ws, client, result)
	}))
	defer srv.Close()
	c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetReadDeadline(time.Now().Add(5 * time.Second))
	in := []byte("GET / HTTP/1.1\r\nHost: 127.0.0.1:1234\r\n\r\n")
	if err := c.WriteMessage(websocket.BinaryMessage, in); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, len(in))
	if _, err := io.ReadFull(peer, buf); err != nil || !bytes.Equal(buf, in) {
		t.Fatal(err)
	}
	result <- "connected"
	var msg map[string]string
	if err := c.ReadJSON(&msg); err != nil || msg["state"] != "connected" {
		t.Fatal(msg, err)
	}
	data := bytes.Repeat([]byte{0, 255, 42, 77}, 123456)
	go func() { _, _ = peer.Write(data); peer.Close() }()
	var got []byte
	for len(got) < len(data) {
		op, part, err := c.ReadMessage()
		if err != nil || op != websocket.BinaryMessage {
			t.Fatal(err)
		}
		got = append(got, part...)
	}
	if !bytes.Equal(got, data) {
		t.Fatal("corrupt binary stream")
	}
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("stream stayed open after EOF")
	}
}

// Use a real TLS socket and SDK subprocess boundary, with no attached device
// or developer credentials. The stub can only dial the per-test loopback port.
func TestADBWebSocketLifecycle(t *testing.T) {
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "adb"), []byte("#!/bin/sh\nexec \"$KITTY_TEST_SDK\" -test.run='^TestADBFixture$' -- \"$@\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KITTY_TEST_SDK", exe)
	t.Setenv("KITTY_TEST_DISCONNECT", filepath.Join(dir, "closed"))
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	t.Setenv("GORACE", "atexit_sleep_ms=0")
	s := NewServer(Config{Token: "test"})
	srv := httptest.NewTLSServer(s)
	defer srv.Close()
	dialer := websocket.Dialer{TLSClientConfig: srv.Client().Transport.(*http.Transport).TLSClientConfig}
	for _, mode := range []string{"pair", "connect"} {
		c, _, err := dialer.Dial("wss"+strings.TrimPrefix(srv.URL, "https")+"/ws/dev/adb", http.Header{"Authorization": {"Bearer test"}})
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		c.SetReadDeadline(time.Now().Add(8 * time.Second))
		request := map[string]string{"mode": mode}
		if mode == "pair" {
			request["code"] = "012345"
		}
		if err = c.WriteJSON(request); err != nil {
			t.Fatal(err)
		}
		var opening, answer map[string]string
		if err = c.ReadJSON(&opening); err != nil || opening["state"] != "start" || !strings.HasPrefix(opening["address"], "127.0.0.1:") {
			t.Fatal(opening, err)
		}
		op, data, err := c.ReadMessage()
		if err != nil || op != websocket.BinaryMessage || string(data) != "ping" {
			t.Fatal(err, string(data))
		}
		if err = c.WriteMessage(websocket.BinaryMessage, []byte("pong")); err != nil {
			t.Fatal(err)
		}
		if err = c.ReadJSON(&answer); err != nil || answer["state"] != mode+"ed" {
			t.Fatal(answer, err)
		}
		if mode == "connect" {
			ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
			s.CloseADB(ctx)
			cancel()
			b, err := os.ReadFile(os.Getenv("KITTY_TEST_DISCONNECT"))
			if err != nil || string(b) != opening["address"] {
				t.Fatal("failed to remove exact ADB serial", err)
			}
		}
	}
}

func TestADBFixture(t *testing.T) {
	if os.Getenv("KITTY_TEST_SDK") == "" {
		t.Skip("subprocess helper")
	}
	args := flag.Args()
	if len(args) < 2 {
		os.Exit(1)
	}
	var c net.Conn
	switch args[0] {
	case "connect", "pair":
		if len(args) != 2 || !strings.HasPrefix(args[1], "127.0.0.1:") {
			os.Exit(1)
		}
		if args[0] == "pair" {
			b, _ := io.ReadAll(os.Stdin)
			if string(b) != "012345\n" {
				os.Exit(1)
			}
		}
		var err error
		c, err = net.DialTimeout("tcp", args[1], time.Second)
		if err != nil {
			os.Exit(1)
		}
		c.SetDeadline(time.Now().Add(5 * time.Second))
		io.WriteString(c, "ping")
		buf := make([]byte, 4)
		if _, err = io.ReadFull(c, buf); err != nil || string(buf) != "pong" {
			os.Exit(1)
		}
		if args[0] == "pair" {
			fmt.Println("Successfully paired to", args[1])
		} else {
			fmt.Println("connected to", args[1])
		}
	case "-s":
		if len(args) != 3 || args[2] != "get-state" {
			os.Exit(1)
		}
		fmt.Println("device")
	case "disconnect":
		if err := os.WriteFile(os.Getenv("KITTY_TEST_DISCONNECT"), []byte(args[1]), 0600); err != nil {
			os.Exit(1)
		}
	default:
		os.Exit(1)
	}
	os.Exit(0)
}
