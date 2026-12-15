package api

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stonega/kitty-mobile/server/internal/kitty"
	"github.com/stonega/kitty-mobile/server/internal/preview"
)

func TestDirectPreview(t *testing.T) {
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
	s := NewServer(Config{SocketGlob: filepath.Join(dir, "kitty-*"), Token: "test"})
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
	var info preview.Info
	call("POST", "open", open, 200, &info)
	if info.Path != path {
		t.Fatal(info)
	}
	call("GET", info.ID, nil, 206, nil)
	open["cwd"] = dir
	call("POST", "open", open, 409, nil)
	open["cwd"] = project
	outside := filepath.Join(dir, "outside.png")
	if err := os.WriteFile(outside, []byte("image"), 0600); err != nil {
		t.Fatal(err)
	}
	open["path"] = outside
	call("POST", "open", open, 200, &info)
	if info.Path != outside {
		t.Fatal(info)
	}
	call("GET", info.ID, nil, 206, nil)
	setWindow(dir)
	call("GET", info.ID, nil, 410, nil)

	s = NewServer(Config{SocketGlob: filepath.Join(dir, "kitty-*"), Token: "test", PreviewRoots: []string{}})
	call("POST", "open", open, 403, nil)
}
