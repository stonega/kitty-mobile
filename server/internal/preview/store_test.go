package preview

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestFileKinds(t *testing.T) {
	for name, want := range map[string]string{
		"README.md": "markdown", "file.tsx": "code", "file.png": "image", "clip.MP4": "video",
		"trace.log": "text", "test.toml": "config", "recording.m4a": "audio", "drawing.svg": "svg",
		"file.tsv": "table", "demo.patch": "diff", "index.html": "html", "graph.mmd": "mermaid",
		"demo.ipynb": "notebook", "release.tar.gz": "archive", "doc.xlsx": "office", "data.db": "sqlite",
		"report.PDF": "unsupported",
	} {
		if got := kind(name); got != want {
			t.Errorf("%s: %s", name, got)
		}
	}
}
func TestPreviewScopeAndLifetime(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "project")
	docs := filepath.Join(root, "docs")
	if err := os.MkdirAll(docs, 0700); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{"project/app.ts", "project/docs/guide.md", "project/.env.test", "outside.md"} {
		if err := os.WriteFile(filepath.Join(dir, p), []byte("let x=0"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(dir, filepath.Join(root, "link")); err != nil {
		t.Fatal(err)
	}
	s := New([]string{root})
	session := Session{Socket: "test", Window: 7, PID: 9}
	if New(nil).Enabled() || New([]string{"", "/"}).Enabled() {
		t.Fatal("unexpected global access")
	}
	for _, unsafe := range []string{"../outside.md", "link/outside.md", ".env.test", "file://elsewhere/app.ts", "app.ts\x00", "//remote/app.ts"} {
		if _, err := s.Open(session, root, unsafe, ""); err == nil {
			t.Fatalf("opened %s", unsafe)
		}
	}
	info, err := s.Open(session, root, "docs/guide.md", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Open(Session{PID: 4}, dir, "../app.ts", info.ID); err == nil {
		t.Fatal("foreign parent accepted")
	}
	if _, err = s.Open(session, dir, "../app.ts", info.ID); err != nil {
		t.Fatal(err)
	}
	e := s.entries[info.ID]
	e.used = time.Now().Add(-16 * time.Minute)
	s.entries[info.ID] = e
	if _, ok := s.lookup(info.ID, false); ok {
		t.Fatal("expired ID accepted")
	}
}
