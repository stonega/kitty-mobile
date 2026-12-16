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
	s := New([]string{root}, nil)
	session := Session{Socket: "test", Window: 7, PID: 9}
	if New([]string{}, nil).Enabled() || New([]string{"", "/"}, nil).Enabled() {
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
	if _, err = s.Open(session, dir, "../app.ts", info.ID); err == nil {
		t.Fatal("stale working directory accepted")
	}
	if _, err = s.Open(session, root, "../app.ts", info.ID); err != nil {
		t.Fatal(err)
	}
	e := s.entries[info.ID]
	e.used = time.Now().Add(-16 * time.Minute)
	s.entries[info.ID] = e
	if _, ok := s.lookup(info.ID, false); ok {
		t.Fatal("expired ID accepted")
	}
}

func TestDarwinPreviewPaths(t *testing.T) {
	s := New(nil, nil)
	for _, dir := range []string{"db", "log", "lib", "run"} {
		for _, prefix := range []string{"/var/", "/private/var/"} {
			path := prefix + dir + "/example.txt"
			if s.allows(previewPath(path, "darwin")) {
				t.Errorf("allowed %q", path)
			}
		}
	}
	for _, root := range []string{"/tmp", "/var", "/var/folders/project"} {
		scoped := New([]string{previewPath(root, "darwin")}, nil)
		if !scoped.allows("/private"+root+"/file") || scoped.allows("/private"+root+"2/file") {
			t.Errorf("incorrect scope for %q", root)
		}
		if previewPath(root, "linux") != root {
			t.Errorf("unexpected alias for %q", root)
		}
	}
}

func TestDefaultPreviews(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	project := filepath.Join(home, "project")
	if err := os.Mkdir(project, 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"readme.md", "project/file.txt", ".env.local", "private.pem", "device.key", "token", "preview-grants-old.json", "a\u202eb"} {
		if err := os.WriteFile(filepath.Join(home, name), []byte("ok"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(home, filepath.Join(project, "link")); err != nil {
		t.Fatal(err)
	}
	s := New(nil, nil)
	if !s.Enabled() {
		t.Fatal("previews disabled by default")
	}
	for _, name := range []string{"file.txt", "~/readme.md", "../readme.md", filepath.Join(home, "readme.md")} {
		if _, err := s.Open(Session{}, project, name, ""); err != nil {
			t.Errorf("open %q: %v", name, err)
		}
	}
	for _, name := range []string{"project", ".env.local", "private.pem", "device.key", "token", "preview-grants-old.json", "a\u202eb", "project/link/readme.md"} {
		if _, err := s.Open(Session{}, home, name, ""); err == nil {
			t.Errorf("opened %q", name)
		}
	}
	for _, path := range []string{"/etc/hosts", "/proc/self/status", "/sys/kernel", "/dev/null", "/private/etc/hosts", "/var/log/system.log"} {
		if s.allows(path) {
			t.Errorf("allowed %q", path)
		}
	}
}
