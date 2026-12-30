package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stonega/kitty-mobile/server/internal/backend"
	"github.com/stonega/kitty-mobile/server/internal/ghostty"
)

func TestBuildBackendModes(t *testing.T) {
	isolateTestHome(t)
	for _, tc := range []struct {
		mode string
		want []string
	}{
		{"", []string{"kitty", "ghostty", "tmux"}},
		{"auto", []string{"kitty", "ghostty", "tmux"}},
		{"kitty", []string{"kitty"}},
		{"ghostty", []string{"ghostty"}},
		{"tmux", []string{"tmux"}},
	} {
		prov, err := buildBackend(tc.mode, "/tmp/kitty-*")
		if err != nil {
			t.Fatalf("buildBackend(%q): %v", tc.mode, err)
		}
		ep, ok := prov.(backend.EnabledBackendsProvider)
		if !ok {
			t.Fatalf("expected EnabledBackendsProvider for %q", tc.mode)
		}
		got := ep.EnabledNames()
		if strings.Join(got, ",") != strings.Join(tc.want, ",") {
			t.Fatalf("buildBackend(%q) enabled = %v, want %v", tc.mode, got, tc.want)
		}
	}
	if _, err := buildBackend("unknown", "/tmp/kitty-*"); err == nil {
		t.Fatal("expected error for invalid backend mode")
	}
}

func TestSetupGhosttyNativeModeAndBackup(t *testing.T) {
	m := testModel(t)
	home := os.Getenv("HOME")
	ghosttyCfg := filepath.Join(home, ".config", "ghostty", "config.ghostty")
	if err := os.MkdirAll(filepath.Dir(ghosttyCfg), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ghosttyCfg, []byte("theme = dark\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	report := setupReportForBackend(false, setupGlob, "ghostty")
	if !strings.Contains(report, "Step 1/4 · Ghostty settings") || !strings.Contains(report, "wrap") || !strings.Contains(report, "Dry run") {
		t.Fatalf("unexpected ghostty dry-run report:\n%s", report)
	}

	var out strings.Builder
	m.base.SocketGlob = setupGlob
	if err := runSetupWithBackend(m.base, "ghostty", strings.NewReader("allow\nquit\n"), &out, false); err != nil {
		t.Fatal(err)
	}
	got := out.String()
	if !strings.Contains(got, "Ghostty settings updated") || !strings.Contains(got, "Step 2 of 4 · Connections") {
		t.Fatalf("expected ghostty setup to update config and advance to Step 2:\n%s", got)
	}
	updated, err := os.ReadFile(ghosttyCfg)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(updated), "command = ") || !strings.Contains(string(updated), " wrap") {
		t.Fatalf("expected wrap command in ghostty config:\n%s", string(updated))
	}
	if _, err := os.Stat(ghosttyCfg + ".kitty-bridge.bak"); err != nil {
		t.Fatalf("expected backup file to exist: %v", err)
	}
}

func TestSetupGhosttyAndTmuxWithoutKitty(t *testing.T) {
	m := testModel(t)
	home := os.Getenv("HOME")
	// Simulate Ghostty config + tmux installed, with no Kitty installed and no kitty.conf.
	ghosttyCfg := filepath.Join(home, ".config", "ghostty", "config")
	if err := os.MkdirAll(filepath.Dir(ghosttyCfg), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ghosttyCfg, []byte("theme = dark\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	writeSetupTool(t, "tmux", `exit 0`)

	var out strings.Builder
	m.base.SocketGlob = setupGlob
	if err := runSetupWithBackend(m.base, "auto", strings.NewReader("quit\n"), &out, false); err != nil {
		t.Fatal(err)
	}
	got := out.String()
	if !strings.Contains(got, "Ghostty + tmux ready") || !strings.Contains(got, "Step 2 of 4 · Connections") {
		t.Fatalf("expected Ghostty + tmux to advance cleanly to Step 2 without Kitty:\n%s", got)
	}
	// Ensure kitty.conf was NOT created.
	if _, err := os.Stat(filepath.Join(home, ".config", "kitty", "kitty.conf")); !os.IsNotExist(err) {
		t.Fatalf("setup should not create kitty.conf when using Ghostty + tmux")
	}
}

func TestSetupTmuxBackendModeAndDryRun(t *testing.T) {
	origApps := ghostty.SystemAppPaths
	ghostty.SystemAppPaths = nil
	t.Cleanup(func() { ghostty.SystemAppPaths = origApps })

	m := testModel(t)
	writeSetupTool(t, "tmux", `exit 0`)

	report := setupReportForBackend(false, setupGlob, "tmux")
	if !strings.Contains(report, "tmux detected and ready") || !strings.Contains(report, "Dry run") {
		t.Fatalf("unexpected tmux dry-run report:\n%s", report)
	}

	var out strings.Builder
	m.base.SocketGlob = setupGlob
	if err := runSetupWithBackend(m.base, "tmux", strings.NewReader("quit\n"), &out, false); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "tmux backend ready") || !strings.Contains(out.String(), "Step 2 of 4") {
		t.Fatalf("expected -backend=tmux setup to advance to Step 2:\n%s", out.String())
	}
}

func TestSetupAutoSwitchesToGhosttyNative(t *testing.T) {
	m := testModel(t)
	home := os.Getenv("HOME")
	ghosttyCfg := filepath.Join(home, ".config", "ghostty", "config")
	if err := os.MkdirAll(filepath.Dir(ghosttyCfg), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ghosttyCfg, []byte("command = /opt/homebrew/bin/fish\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	var out strings.Builder
	m.base.SocketGlob = setupGlob
	// Choose setup-ghostty -> allow -> confirm allow -> quit at Step 2.
	if err := runSetupWithBackend(m.base, "auto", strings.NewReader("setup-ghostty\nallow\nallow\nquit\n"), &out, false); err != nil {
		t.Fatal(err)
	}
	got := out.String()
	if !strings.Contains(got, "Ghostty settings updated") || !strings.Contains(got, "Step 2 of 4 · Connections") {
		t.Fatalf("expected auto setup -> setup-ghostty to succeed:\n%s", got)
	}
	updated, err := os.ReadFile(ghosttyCfg)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(updated), "wrap -- /opt/homebrew/bin/fish") {
		t.Fatalf("expected existing command to be preserved via wrap --:\n%s", string(updated))
	}
}
