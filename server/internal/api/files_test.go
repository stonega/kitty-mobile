package api

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stonega/kitty-mobile/server/internal/preview"
)

func TestPreviewFiles(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "project")
	if err := os.MkdirAll(filepath.Join(root, "docs"), 0700); err != nil {
		t.Fatal(err)
	}
	fk := startTestKitty(t, dir, "kitty-preview")
	server := NewServer(Config{Token: "test", SocketGlob: filepath.Join(dir, "kitty-*"), PreviewRoots: []string{root}})
	request := func(method, route, body, auth, origin, ranges string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, route, strings.NewReader(body))
		r.Header.Set("Authorization", auth)
		r.Header.Set("Origin", origin)
		r.Header.Set("Range", ranges)
		w := httptest.NewRecorder()
		server.ServeHTTP(w, r)
		if w.Header().Get("Access-Control-Allow-Origin") != "" || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("preview response exposed or cached", method, route, w.Code, w.Header())
		}
		return w
	}
	open := func(path, parent string, pid int, want int) preview.Info {
		t.Helper()
		b, _ := json.Marshal(map[string]any{"socket": fk.socketPath, "id": 7, "pid": pid, "path": path, "parent": parent, "cwd": "/tmp/work"})
		w := request("POST", "/api/preview/open", string(b), "Bearer test", "", "")
		if w.Code != want {
			t.Fatalf("%q: got %d %s", path, w.Code, w.Body.String())
		}
		var info preview.Info
		if want == 200 && (json.Unmarshal(w.Body.Bytes(), &info) != nil || info.ID == "") {
			t.Fatal(w.Body.String())
		}
		return info
	}
	for _, pair := range [][2]string{{"", ""}, {"Bearer test", "https://browser.invalid"}, {"Bearer other", ""}} {
		if request("POST", "/api/preview/open?token=test", "{}", pair[0], pair[1], "").Code != 401 {
			t.Fatal("auth")
		}
	}
	for _, name := range []string{"demo 1.mp4", "docs/文档.md", ".env", ".env.local", "../private"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte("0123456789"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(".env", filepath.Join(root, "innocent.txt")); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{".env", ".env.local", "../private", "docs", "innocent.txt", "./missing"} {
		open(filepath.Join(root, name), "", 555, 404)
	}
	open(filepath.Join(root, "demo 1.mp4"), "", 556, 409)
	doc := open(filepath.Join(root, "docs/文档.md"), "", 555, 200)
	video := open("../demo 1.mp4", doc.ID, 555, 200)
	if doc.Kind != "markdown" || video.Kind != "video" {
		t.Fatal(doc, video)
	}
	url := "/api/preview/" + video.ID
	if request("GET", url+"?token=test", "", "", "", "").Code != 401 {
		t.Fatal("query auth")
	}
	for _, tc := range []struct {
		method, ranges string
		code           int
		body           string
	}{
		{"HEAD", "", 200, ""}, {"GET", "bytes=2-5", 206, "2345"}, {"GET", "bytes=-2", 206, "89"}, {"GET", "", 200, "0123456789"},
	} {
		w := request(tc.method, url, "", "Bearer test", "", tc.ranges)
		if w.Code != tc.code || w.Body.String() != tc.body || w.Header().Get("Content-Type") != "video/mp4" {
			t.Fatal(w)
		}
	}
	if request("GET", url, "", "Bearer test", "", "bytes=50-").Code != 416 {
		t.Fatal("invalid range")
	}
	if err := os.WriteFile(video.Path, []byte("updated"), 0600); err != nil {
		t.Fatal(err)
	}
	if request("GET", url, "", "Bearer test", "", "").Code != 409 {
		t.Fatal("stale file")
	}
	if request("DELETE", url, "", "Bearer test", "", "").Code != 204 || request("GET", url, "", "Bearer test", "", "").Code != 410 {
		t.Fatal("expired")
	}
	if data, err := os.ReadFile(video.Path); err != nil || !bytes.Equal(data, []byte("updated")) {
		t.Fatal(err, data)
	}
}

func TestPreviewListAndSaveAPI(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "project")
	if err := os.MkdirAll(filepath.Join(root, "notes"), 0700); err != nil {
		t.Fatal(err)
	}
	notePath := filepath.Join(root, "notes", "todo.md")
	if err := os.WriteFile(notePath, []byte("- item 1\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, ".env"), []byte("TOKEN=1"), 0600); err != nil {
		t.Fatal(err)
	}
	fk := startTestKitty(t, dir, "kitty-browser")
	server := NewServer(Config{Token: "test", SocketGlob: filepath.Join(dir, "kitty-*"), PreviewRoots: []string{root}})
	post := func(route string, payload map[string]any, auth, origin string) *httptest.ResponseRecorder {
		b, _ := json.Marshal(payload)
		r := httptest.NewRequest("POST", route, bytes.NewReader(b))
		if auth != "" {
			r.Header.Set("Authorization", auth)
		}
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		server.ServeHTTP(w, r)
		if w.Header().Get("Access-Control-Allow-Origin") != "" || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("exposed headers on %s: %v", route, w.Header())
		}
		return w
	}

	// Auth & Origin rejection
	if post("/api/preview/list", map[string]any{"socket": fk.socketPath, "id": 7, "pid": 555, "path": root}, "", "").Code != 401 {
		t.Fatal("expected 401 without auth")
	}
	if post("/api/preview/save", map[string]any{"socket": fk.socketPath, "id": 7, "pid": 555, "path": notePath, "content": "x"}, "Bearer test", "https://evil.invalid").Code != 401 {
		t.Fatal("expected 401 with Origin")
	}

	// List root directory
	w := post("/api/preview/list", map[string]any{"socket": fk.socketPath, "id": 7, "pid": 555, "path": root}, "Bearer test", "")
	if w.Code != 200 {
		t.Fatalf("list failed: %d %s", w.Code, w.Body.String())
	}
	var listing preview.Listing
	if err := json.Unmarshal(w.Body.Bytes(), &listing); err != nil {
		t.Fatal(err)
	}
	if listing.Path != root || len(listing.Entries) != 1 || listing.Entries[0].Name != "notes" || !listing.Entries[0].IsDir {
		t.Fatalf("unexpected listing: %+v", listing)
	}

	// Open then save with optimistic concurrency check
	openW := post("/api/preview/open", map[string]any{"socket": fk.socketPath, "id": 7, "pid": 555, "path": notePath, "cwd": "/tmp/work"}, "Bearer test", "")
	if openW.Code != 200 {
		t.Fatalf("open failed: %d %s", openW.Code, openW.Body.String())
	}
	var opened preview.Info
	if err := json.Unmarshal(openW.Body.Bytes(), &opened); err != nil {
		t.Fatal(err)
	}

	saveW := post("/api/preview/save", map[string]any{
		"socket": fk.socketPath, "id": 7, "pid": 555, "path": notePath,
		"cwd": "/tmp/work", "version": opened.Version, "content": "- item 1\n- item 2\n",
	}, "Bearer test", "")
	if saveW.Code != 200 {
		t.Fatalf("save failed: %d %s", saveW.Code, saveW.Body.String())
	}
	var saved preview.Info
	if err := json.Unmarshal(saveW.Body.Bytes(), &saved); err != nil || saved.ID == "" || saved.Version == opened.Version {
		t.Fatalf("unexpected saved response: %s", saveW.Body.String())
	}
	gotBytes, err := os.ReadFile(notePath)
	if err != nil || string(gotBytes) != "- item 1\n- item 2\n" {
		t.Fatalf("unexpected file content: %q %v", string(gotBytes), err)
	}

	// Stale version conflict returns 409 changed
	conflictW := post("/api/preview/save", map[string]any{
		"socket": fk.socketPath, "id": 7, "pid": 555, "path": notePath,
		"cwd": "/tmp/work", "version": opened.Version, "content": "conflict",
	}, "Bearer test", "")
	if conflictW.Code != 409 {
		t.Fatalf("expected 409 conflict, got %d %s", conflictW.Code, conflictW.Body.String())
	}
}
