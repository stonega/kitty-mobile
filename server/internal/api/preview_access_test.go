package api

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/kitty"
	"github.com/stonega/kitty-mobile/server/internal/preview"
)

func TestPreviewAccessFlow(t *testing.T) {
	dir := t.TempDir()
	project := filepath.Join(dir, "project")
	if err := os.Mkdir(project, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(project, "video.mp4")
	if err := os.WriteFile(path, []byte("abc"), 0600); err != nil {
		t.Fatal(err)
	}
	fk := startTestKitty(t, dir, "kitty-access")
	setWindow := func(cwd string) {
		fk.mu.Lock()
		defer fk.mu.Unlock()
		fk.windows = []kitty.Window{{ID: 7, PID: 555, Cwd: cwd}}
	}
	setWindow(project)
	confirm := make(chan bool, 1)
	cfg := Config{SocketGlob: filepath.Join(dir, "kitty-*"), Token: "test", PreviewAccess: preview.AccessConfig{Policy: preview.Ask, Confirm: func(ctx context.Context, req preview.Request) (bool, error) {
		select {
		case value := <-confirm:
			return value, nil
		case <-ctx.Done():
			return false, ctx.Err()
		}
	}}}
	s := NewServer(cfg)
	defer s.ClosePreviews()
	call := func(method, route string, data any, status int, out any) {
		t.Helper()
		body, _ := json.Marshal(data)
		for _, auth := range []string{"", "Origin", "Bearer test"} {
			r := httptest.NewRequest(method, "/api/preview/"+route+"?token=test", strings.NewReader(string(body)))
			if auth == "Origin" {
				r.Header.Set("Origin", "https://example.invalid")
				r.Header.Set("Authorization", "Bearer test")
			} else {
				r.Header.Set("Authorization", auth)
			}
			if method == "GET" {
				r.Header.Set("Range", "bytes=1-2")
			}
			w := httptest.NewRecorder()
			s.ServeHTTP(w, r)
			if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Access-Control-Allow-Origin") != "" {
				t.Fatal("not private")
			}
			if auth != "Bearer test" {
				if w.Code != 401 {
					t.Fatalf("untrusted %s: %d", route, w.Code)
				}
				continue
			}
			if w.Code != status {
				t.Fatalf("%s %s: %d expected %d: %s", method, route, w.Code, status, w.Body.String())
			}
			if out != nil && json.Unmarshal(w.Body.Bytes(), out) != nil {
				t.Fatal(w.Body.String())
			}
		}
	}
	open := map[string]any{"id": 7, "pid": 555, "socket": fk.socketPath, "cwd": project, "path": "video.mp4"}
	var required preview.Required
	call("POST", "open", open, 403, &required)
	if len(required.Choices) < 2 || required.Choices[0].Path != path {
		t.Fatal(required)
	}
	var state preview.Access
	call("GET", "access", nil, 200, &state)
	if state.Pending != nil {
		t.Fatal("preview open triggered a prompt")
	}
	call("POST", "requests", map[string]any{"path": path, "kind": "file", "status": "approved"}, 400, nil)
	call("POST", "requests", preview.Scope{Path: "/etc", Kind: "directory"}, 403, nil)
	var req preview.Request
	call("POST", "requests", required.Choices[0].Scope, 202, &req)
	call("GET", "access", nil, 200, &state)
	if state.Pending == nil || state.Pending.ID != req.ID || len(state.Grants) != 0 {
		t.Fatal(state)
	}
	call("POST", "open", open, 403, nil)
	confirm <- true
	for stop := time.Now().Add(2 * time.Second); time.Now().Before(stop); time.Sleep(time.Millisecond) {
		call("GET", "requests/"+req.ID, nil, 200, &req)
		if req.Status != "pending" {
			break
		}
	}
	if req.Status != "approved" {
		t.Fatal(req)
	}
	var retry preview.Request
	call("POST", "requests", required.Choices[0].Scope, 200, &retry)
	if retry.Status != "approved" || retry.ID != req.ID {
		t.Fatal(retry)
	}
	var info preview.Info
	call("POST", "open", open, 200, &info)
	call("GET", info.ID, nil, 206, nil)
	call("DELETE", "grants/"+req.ID, nil, 204, nil)
	call("GET", info.ID, nil, 410, nil)
	call("POST", "open", open, 403, nil)
	cfg.PreviewAccess.Policy = preview.Auto
	s = NewServer(cfg)
	defer s.ClosePreviews()
	open["cwd"] = dir
	call("POST", "open", open, 409, nil)
	open["cwd"] = project
	open["path"] = filepath.Join(dir, "outside.png")
	call("POST", "open", open, 403, nil)
	open["path"] = path
	call("POST", "open", open, 200, &info)
	call("GET", info.ID, nil, 206, nil)
	setWindow(dir)
	call("GET", info.ID, nil, 410, nil)
	call("POST", "requests", required.Choices[1].Scope, 202, &req)
	call("DELETE", "requests/"+req.ID, nil, 200, &req)
	if req.Status != "cancelled" {
		t.Fatal(req)
	}
}
