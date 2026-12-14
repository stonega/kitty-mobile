package preview

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func awaitStatus(t *testing.T, s *Store, id, want string) Request {
	t.Helper()
	for stop := time.Now().Add(3 * time.Second); time.Now().Before(stop); time.Sleep(time.Millisecond) {
		r, ok := s.Status(id, false)
		if !ok {
			t.Fatal("request disappeared")
		}
		if r.Status != "pending" {
			if r.Status != want {
				t.Fatalf("got %q, want %q", r.Status, want)
			}
			return r
		}
	}
	t.Fatal("request still pending")
	return Request{}
}

func allowPreview(context.Context, Request) (bool, error) { return true, nil }

func TestPromptDeadlineRejectsLateConfirmation(t *testing.T) {
	dir := t.TempDir()
	synctest.Test(t, func(t *testing.T) {
		s := NewWithAccess(nil, AccessConfig{Policy: Ask, Confirm: func(ctx context.Context, req Request) (bool, error) {
			<-ctx.Done()
			return true, nil
		}})
		r, err := s.Request(Scope{dir, "directory"}, false)
		if err != nil {
			t.Fatal(err)
		}
		time.Sleep(2 * time.Minute)
		synctest.Wait()
		status, ok := s.Status(r.ID, false)
		if !ok || status.Status != "expired" || len(s.Access().Grants) != 0 {
			t.Fatal(status)
		}
	})
}

func TestRememberDirectoryAndRevoke(t *testing.T) {
	dir := t.TempDir()
	project := filepath.Join(dir, "project")
	if err := os.Mkdir(project, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(project, "demo.md")
	if err := os.WriteFile(path, []byte("ok"), 0600); err != nil {
		t.Fatal(err)
	}
	cfg := AccessConfig{Policy: Ask, GrantFile: GrantFile(dir, "pair-1"), Confirm: allowPreview}
	s := NewWithAccess(nil, cfg)
	_, err := s.Open(Session{}, project, "demo.md", "")
	var ask *Required
	if !errors.As(err, &ask) || len(ask.Choices) != 3 || ask.Choices[1].Path != project || ask.Choices[2].Path != dir {
		t.Fatal(ask)
	}
	req, err := s.Request(ask.Choices[1].Scope, true)
	if err != nil {
		t.Fatal(err)
	}
	awaitStatus(t, s, req.ID, "approved")
	fi, err := os.Stat(cfg.GrantFile)
	if err != nil || fi.Mode().Perm() != 0600 {
		t.Fatal(fi, err)
	}
	s.Close()
	for _, other := range []AccessConfig{{Policy: Ask, GrantFile: GrantFile(dir, "pair-2")}, {Policy: Manual, GrantFile: cfg.GrantFile}} {
		if len(NewWithAccess(nil, other).Access().Grants) != 0 {
			t.Fatal("leaked grant")
		}
	}
	s = NewWithAccess(nil, cfg)
	info, err := s.Open(Session{}, project, path, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Revoke(req.ID); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.lookup(info.ID, false); ok {
		t.Fatal("revoked handle usable")
	}
	if len(NewWithAccess(nil, cfg).Access().Grants) != 0 {
		t.Fatal("revoked grant reloaded")
	}
}

func TestFileOnlyAndExpiry(t *testing.T) {
	dir := t.TempDir()
	for _, file := range []string{"a.txt", "b.txt"} {
		if err := os.WriteFile(filepath.Join(dir, file), []byte("ok"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	cfg := AccessConfig{Policy: Ask, GrantFile: GrantFile(dir, "token"), Confirm: allowPreview}
	s := NewWithAccess(nil, cfg)
	req, err := s.Request(Scope{filepath.Join(dir, "a.txt"), "file"}, false)
	if err != nil {
		t.Fatal(err)
	}
	if r := awaitStatus(t, s, req.ID, "approved"); time.Until(time.UnixMilli(r.ExpiresAt)) < 59*time.Minute {
		t.Fatal(r)
	}
	if len(NewWithAccess(nil, cfg).Access().Grants) > 0 {
		t.Fatal("saved temporary grant")
	}
	info, err := s.Open(Session{}, dir, "a.txt", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Open(Session{}, dir, "b.txt", info.ID); err == nil {
		t.Fatal("sibling allowed")
	}
	s.mu.Lock()
	s.access.grants[0].ExpiresAt = time.Now().Add(-time.Second).UnixMilli()
	s.mu.Unlock()
	if _, ok := s.lookup(info.ID, false); ok || len(s.Access().Grants) > 0 {
		t.Fatal("expired grant usable")
	}
}

func TestRepeatedRequestsAndLifetimeUpgrade(t *testing.T) {
	dir := t.TempDir()
	target := Scope{dir, "directory"}
	cfg := AccessConfig{Policy: Ask, GrantFile: GrantFile(dir, "test"), Confirm: allowPreview}
	s := NewWithAccess(nil, cfg)
	r, err := s.Request(target, false)
	if err != nil {
		t.Fatal(err)
	}
	awaitStatus(t, s, r.ID, "approved")
	same, err := s.Request(target, false)
	if err != nil || same.ID != r.ID || same.Status != "approved" {
		t.Fatal(same, err)
	}
	s.mu.Lock()
	s.access.nextPrompt = time.Time{}
	s.mu.Unlock()
	upgraded, err := s.Request(target, true)
	if err != nil || upgraded.Status != "pending" {
		t.Fatal(upgraded, err)
	}
	awaitStatus(t, s, upgraded.ID, "approved")
	state := s.Access()
	if len(state.Grants) != 1 || !state.Grants[0].Persistent {
		t.Fatal(state)
	}
	if err := s.Revoke(state.Grants[0].ID); err != nil {
		t.Fatal(err)
	}
	if len(s.Access().Grants) > 0 || len(NewWithAccess(nil, cfg).Access().Grants) > 0 {
		t.Fatal("duplicate grant survived revocation")
	}
}

func TestAutomaticPolicyRequiresNarrowLiveDirectory(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	project := filepath.Join(home, "project")
	if err := os.Mkdir(project, 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(project, "main.ts")
	if err := os.WriteFile(file, []byte("ok"), 0600); err != nil {
		t.Fatal(err)
	}
	s := NewWithAccess(nil, AccessConfig{Policy: Auto, Current: func(context.Context, Session, string) bool { return true }})
	for _, cwd := range []string{home, filepath.Dir(home), "/", "", filepath.Join(home, "other")} {
		_, err := s.Open(Session{}, cwd, file, "")
		var required *Required
		if !errors.As(err, &required) {
			t.Fatal(cwd, err)
		}
	}
	info, err := s.Open(Session{}, project, file, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Open(Session{}, home, file, info.ID); err == nil {
		t.Fatal("stale automatic parent accepted")
	}
}

func TestNoImplicitGrant(t *testing.T) {
	dir := t.TempDir()
	home := filepath.Join(dir, "home")
	t.Setenv("HOME", home)
	scope := Scope{filepath.Join(home, "project"), "directory"}
	if err := os.MkdirAll(scope.Path, 0700); err != nil {
		t.Fatal(err)
	}
	s := NewWithAccess(nil, AccessConfig{Policy: Ask, Confirm: allowPreview})
	for _, path := range []string{"", "/", "/etc", "/proc/123", "//host/share", dir, home, "relative", home + "/.ssh", home + "/.env.local", home + "/.git/config", home + "/a\nb", home + "/a\u202eb"} {
		if _, err := s.Request(Scope{path, "directory"}, false); err == nil {
			t.Fatal(path)
		}
		if _, err := s.Open(Session{}, "", path, ""); !errors.Is(err, denied) {
			t.Fatal("should not offer a request", path, err)
		}
	}
	if _, err := New(nil).Request(scope, false); err == nil {
		t.Fatal("manual policy allowed prompts")
	}
	for _, status := range []string{"denied", "dialog", "storage", "unavailable"} {
		t.Run(status, func(t *testing.T) {
			s := NewWithAccess(nil, AccessConfig{Policy: Ask, Confirm: func(context.Context, Request) (bool, error) {
				if status == "dialog" {
					return false, errors.New("no desktop")
				}
				return status != "denied", nil
			}})
			target := scope
			if status == "unavailable" {
				link := filepath.Join(home, "link")
				if err := os.Symlink(home, link); err != nil {
					t.Fatal(err)
				}
				target.Path = filepath.Join(link, "project")
			}
			req, err := s.Request(target, status == "storage")
			if err != nil {
				t.Fatal(err)
			}
			awaitStatus(t, s, req.ID, status)
			if len(s.Access().Grants) != 0 {
				t.Fatal("unexpected grant")
			}
		})
	}
}

func TestCancelPendingAndShutdown(t *testing.T) {
	for _, shutdown := range []bool{false, true} {
		done := make(chan struct{})
		cfg := AccessConfig{Policy: Ask, Confirm: func(ctx context.Context, r Request) (bool, error) {
			<-ctx.Done()
			close(done)
			return true, nil
		}}
		s := NewWithAccess(nil, cfg)
		target := Scope{t.TempDir(), "directory"}
		r, err := s.Request(target, false)
		if err != nil || s.Access().Pending == nil {
			t.Fatal(r, err)
		}
		if _, err := s.Request(target, true); !errors.Is(err, ErrBusy) {
			t.Fatal("duplicate prompt")
		}
		if shutdown {
			s.Close()
		} else {
			s.Status(r.ID, true)
		}
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Fatal("desktop dialog not cancelled")
		}
		awaitStatus(t, s, r.ID, "cancelled")
		if state := s.Access(); state.Pending != nil || len(state.Grants) > 0 {
			t.Fatal(state)
		}
	}
}

func TestDesktopPromptScope(t *testing.T) {
	t.Setenv("LC_ALL", "C")
	msg := dialogMessage(Request{Grant: Grant{Scope: Scope{"/tmp/projects/a & b", "directory"}, Persistent: true}})
	for _, term := range []string{"all devices", "/tmp/projects/a & b", "subfolders", "until revoked"} {
		if !strings.Contains(msg, term) {
			t.Error(msg)
		}
	}
}
