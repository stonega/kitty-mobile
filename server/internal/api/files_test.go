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
