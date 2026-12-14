package main

import (
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	tea "charm.land/bubbletea/v2"
	lg "charm.land/lipgloss/v2"
)

const setupGlob = "/tmp/kitty-*"

func setupModel(t *testing.T, path string) *uiModel {
	t.Helper()
	m := testModel(t)
	t.Setenv("KITTY_CONF", path)
	m.base.SocketGlob = setupGlob
	m.page = setupPage
	m.Init()
	return m
}

func TestSetupReviewAndCancel(t *testing.T) {
	for _, key := range []rune{'s', tea.KeyEsc} {
		path := filepath.Join(t.TempDir(), "kitty", "kitty.conf")
		m := setupModel(t, path)
		if s := setupReport(true, setupGlob); !strings.Contains(s, "仅预览") || !strings.Contains(s, "allow_remote_control socket-only") {
			t.Fatal(s)
		}
		press(m, tea.KeyEnter)
		if m.page != setupPage {
			t.Fatal("Enter bypassed review")
		}
		m.Update(tea.WindowSizeMsg{Width: 40, Height: 6})
		if !strings.Contains(m.View().Content, "Enlarge") {
			t.Fatal("no warning for clipped settings")
		}
		press(m, 'y')
		press(m, key)
		if key == 's' && m.page != picker || key == tea.KeyEsc && m.page != exiting || m.session != nil {
			t.Fatal("unexpected result after skip or cancel")
		}
		if _, err := os.Stat(filepath.Dir(path)); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("setup wrote settings without confirmation")
		}
	}
}

func TestSetupNewAndExistingConfig(t *testing.T) {
	for _, original := range []string{"", "font_size 12\nallow_remote_control socket-only"} {
		path := filepath.Join(t.TempDir(), "kitty.conf")
		if original != "" {
			if err := os.WriteFile(path, []byte(original), 0644); err != nil {
				t.Fatal(err)
			}
		}
		m := setupModel(t, path)
		view := m.View()
		if view.AltScreen || !strings.Contains(view.Content, "listen_on unix:/tmp/kitty") || strings.Contains(view.Content, "font_size") {
			t.Fatalf("unexpected review: %q", view.Content)
		}
		press(m, 'y')
		if !m.setup.applied || !strings.Contains(m.View().Content, "new Kitty process") {
			t.Fatalf("setup failed: %s", m.View().Content)
		}
		private := path
		if original != "" {
			private = m.setup.backup
			if b, err := os.ReadFile(private); err != nil || string(b) != original {
				t.Fatalf("incorrect backup %q, %v", b, err)
			}
		}
		if info, err := os.Stat(private); err != nil || info.Mode().Perm() != 0600 {
			t.Fatal("expected private file")
		}
		m.Init()
		press(m, 'y')
		press(m, tea.KeyEnter)
		if m.page != picker || m.session != nil || m.setup.original != nil {
			t.Fatal("setup must lead to an offline picker")
		}
		got, err := os.ReadFile(path)
		if err != nil || !strings.HasPrefix(string(got), original) || strings.Count(string(got), "allow_remote_control socket-only\n") != 1 ||
			strings.Count(string(got), "listen_on unix:/tmp/kitty\n") != 1 || strings.Count(string(got), "# Added") != 1 {
			t.Fatalf("config after rerun: %q, %v", got, err)
		}
	}
}

func TestSetupRemoteChoices(t *testing.T) {
	m := setupModel(t, filepath.Join(t.TempDir(), "kitty.conf"))
	press(m, 's') // Skip editing Kitty, without opening a listener.
	view := m.View().Content
	for _, label := range []string{"1  Cloudflare · Quick", "2  Cloudflare · Named", "3  Tailscale", "S  Skip remote"} {
		if !strings.Contains(view, label) {
			t.Fatalf("missing %q in %s", label, view)
		}
	}
	if m.session != nil || !m.setupRemote || strings.Contains(view, "Advanced settings") {
		t.Fatal("setup should ask for one optional remote route")
	}
	press(m, tea.KeyUp)
	if m.mode != lan {
		t.Fatal("skip must be keyboard-selectable")
	}
	for i, want := range []connection{quickTunnel, namedTunnel, tailnet} {
		press(m, '1'+rune(i))
		if m.mode != want || m.session != nil {
			t.Fatalf("wrong setup selection %d", i+1)
		}
	}
	press(m, '2')
	press(m, tea.KeyEnter)
	if m.page != failed || m.session != nil {
		t.Fatal("missing named configuration must not start another connection")
	}
	press(m, tea.KeyEsc)
	press(m, '1')
	press(m, tea.KeyEnter)
	press(m, tea.KeyEnter)
	if m.page != confirmPublic || m.session != nil || !m.setupRemote {
		t.Fatal("a public tunnel still requires confirmation")
	}
	press(m, tea.KeyEsc)
	press(m, tea.KeyEsc)
	if m.page != setupPage || m.session != nil {
		t.Fatal("expected to return to Kitty settings")
	}
}

func TestSetupSkipRemoteAndPairRunningBridge(t *testing.T) {
	m := setupModel(t, filepath.Join(t.TempDir(), "kitty.conf"))
	press(m, 'y')
	press(m, tea.KeyEnter)
	m.port = "0"
	advance(t, m, press(m, 's'))
	if m.page != online || m.mode != lan || m.setupRemote || m.hidden || m.options().quick || m.options().tailscale {
		t.Fatal("skipping remote access must start only Wi-Fi pairing")
	}
	if m.info.pair.URL != "" && !strings.Contains(m.qr, "=^.^=") {
		t.Fatal("missing kitty QR")
	}
	_, port, err := net.SplitHostPort(m.info.addr)
	if err != nil {
		t.Fatal(err)
	}
	other := &uiModel{base: m.base, page: setupPage, port: port, width: 80, height: 24}
	other.Init()
	press(other, tea.KeyEnter)
	press(other, 's')
	if other.page != pairExisting || other.hidden || other.session != nil || other.setupRemote {
		t.Fatal("expected the existing listener's pairing view without pressing P")
	}
	if other.info.pair.URL != "" && !strings.Contains(other.View().Content, "=^.^=") {
		t.Fatal("existing bridge QR should be visible")
	}
}

func TestSetupProtectsCustomConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "kitty.conf")
	m := setupModel(t, path)
	write := func(s string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(s), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("font_size 12")
	press(m, 'y')
	if m.setup.err == nil {
		t.Fatal("created over a new file")
	}
	for _, conf := range []string{"allow_remote_control no", "listen_on tcp:localhost:8000", "include private.conf", "listen_on unix:/tmp/other"} {
		press(m, 'r')
		write(conf)
		press(m, 'y')
		if m.setup.err == nil && m.setup.conflict == "" {
			t.Fatal("accepted an unreviewed edit")
		}
		press(m, 'r')
		if m.setup.conflict == "" || m.setup.additions != "" {
			t.Fatal("expected manual review for", conf)
		}
		press(m, 'y')
		if b, err := os.ReadFile(path); err != nil || string(b) != conf {
			t.Fatal("overwrote", conf)
		}
	}
	if plan := inspectSetup("/tmp/other-*"); plan.conflict != "" || plan.additions != "allow_remote_control socket-only\n" {
		t.Fatal("custom socket not recognized")
	}
	link := path + ".link"
	if err := os.Symlink(path, link); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KITTY_CONF", link)
	if inspectSetup(setupGlob).err == nil {
		t.Fatal("followed a symlink")
	}
}

func TestSetupConfigLocation(t *testing.T) {
	home := t.TempDir()
	for _, name := range []string{"XDG_CONFIG_HOME", "KITTY_CONFIG_DIRECTORY", "KITTY_CONF"} {
		t.Setenv(name, "")
	}
	for _, tc := range []struct{ key, value, want string }{
		{"HOME", home, ".config/kitty/kitty.conf"},
		{"XDG_CONFIG_HOME", filepath.Join(home, "xdg"), "xdg/kitty/kitty.conf"},
		{"KITTY_CONFIG_DIRECTORY", filepath.Join(home, "custom dir"), "custom dir/kitty.conf"},
		{"KITTY_CONF", filepath.Join(home, "personal.conf"), "personal.conf"},
	} {
		t.Setenv(tc.key, tc.value)
		if got, err := kittyConfigPath(); err != nil || got != filepath.Join(home, tc.want) {
			t.Fatalf("%s: %q, %v", tc.key, got, err)
		}
	}
}

func TestInlinePickerAndPairingExit(t *testing.T) {
	for _, msg := range []tea.Msg{tea.KeyPressMsg{Code: 'q'}, exitRequest{}} {
		m := testModel(t)
		m.Update(tea.WindowSizeMsg{Width: 120, Height: 48})
		if view := m.View(); view.AltScreen || lg.Height(view.Content) > 12 {
			t.Fatal("picker should only use its own rows")
		}
		m.page = pairExisting
		m.qr = "test-qr"
		m.info.pair = pairingPayload{URL: "https://bridge.example", Token: "test-token"}
		if view := m.View(); view.AltScreen || !strings.Contains(view.Content, m.qr) {
			t.Fatal("expected inline code")
		}
		_, cmd := m.Update(msg)
		if cmd == nil || m.qr != "" || m.info.pair.Token != "" || m.View().Content != "" {
			t.Fatal("pairing QR left visible on exit")
		}
	}
}
