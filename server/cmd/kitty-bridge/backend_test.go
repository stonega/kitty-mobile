package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stonega/kitty-mobile/server/internal/backend"
)

func TestBuildBackendModes(t *testing.T) {
	for _, tc := range []struct {
		mode string
		want []string
	}{
		{"", []string{"kitty", "tmux"}},
		{"auto", []string{"kitty", "tmux"}},
		{"kitty", []string{"kitty"}},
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
