package main

import (
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/stonega/kitty-mobile/server/internal/ghostty"
)

func ghosttyUpgradeHome(t *testing.T, installed bool) (bin, config string) {
	t.Helper()
	home := isolateTestHome(t)
	dir := filepath.Join(home, "bin dir")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	t.Setenv("KITTY_BRIDGE_GHOSTTY_AUTO_CONFIG", "")
	originalApps := ghostty.SystemAppPaths
	ghostty.SystemAppPaths = nil
	t.Cleanup(func() { ghostty.SystemAppPaths = originalApps })
	if installed {
		if err := os.WriteFile(filepath.Join(dir, "ghostty"), []byte("#!/bin/sh\nexit 1\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	bin = filepath.Join(dir, "kitty-bridge")
	if err := os.WriteFile(bin, []byte("old-binary"), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin, filepath.Join(home, ".config", "ghostty", "config.ghostty")
}

func TestGhosttyUpgradeRecognizesSymlinkedInstallDirectory(t *testing.T) {
	bin, _ := ghosttyUpgradeHome(t, true)
	dir := t.TempDir()
	alias := filepath.Join(dir, "alias")
	if err := os.Symlink(filepath.Dir(bin), alias); err != nil {
		t.Fatal(err)
	}
	if !installedBridge(filepath.Join(alias, "kitty-bridge")) {
		t.Fatal("failed to recognize the installed bridge through a directory symlink")
	}
	other := filepath.Join(dir, "kitty-bridge")
	if err := os.WriteFile(other, []byte("another build"), 0o755); err != nil {
		t.Fatal(err)
	}
	if installedBridge(other) {
		t.Fatal("mistook another build for the installed bridge")
	}
}

func TestGhosttyUpgradeLegacyService(t *testing.T) {
	bin, config := ghosttyUpgradeHome(t, true)
	token, err := tokenFilePath()
	if err != nil {
		t.Fatal(err)
	}
	if err := saveToken(token, "existing-pairing"); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(config), 0o700); err != nil {
		t.Fatal(err)
	}
	original := "font-size = 16\n# command = fish\n"
	if err := os.WriteFile(config, []byte(original), 0o644); err != nil {
		t.Fatal(err)
	}
	check := func(path, want string) {
		t.Helper()
		if got, err := os.ReadFile(path); err != nil || string(got) != want {
			t.Fatalf("%s = %q, %v, want %q", path, got, err, want)
		}
	}
	var out strings.Builder
	checkGhosttyUpgrade(bin, "v0.24.0", "auto", false, &out, false)
	if !strings.Contains(out.String(), "Reload Ghostty") {
		t.Fatal(out.String())
	}
	check(config+".kitty-bridge.bak", original)
	check(token, "existing-pairing\n")
	plan := ghostty.InspectConfig(bin)
	if !plan.AlreadyConfigured || !strings.Contains(string(plan.Original), ghostty.FormatWrapCommand(bin, "")) {
		t.Fatalf("missing installed wrapper: %+v", plan)
	}
	checkGhosttyUpgrade(bin, "v0.25.0", "ghostty", true, io.Discard, false)
	check(config, string(plan.Original))

	// Removing the managed block must preserve edits and never re-enable it later.
	edited := "theme = light\n"
	if err := os.WriteFile(config, append(plan.Original, edited...), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := ghostty.RemoveUpgradeConfig("/another/kitty-bridge"); err != nil {
		t.Fatal(err)
	}
	check(config, string(plan.Original)+edited)
	if err := ghostty.RemoveUpgradeConfig(bin); err != nil {
		t.Fatal(err)
	}
	checkGhosttyUpgrade(bin, "v0.26.0", "auto", false, io.Discard, false)
	check(config, original+edited)
}

func TestGhosttyUpgradeOnlyOnNewRelease(t *testing.T) {
	bin, config := ghosttyUpgradeHome(t, true)
	checkGhosttyUpgrade(bin, "v0.24.0", "auto", false, io.Discard, false)
	if _, err := loadOrCreateToken(""); err != nil {
		t.Fatal(err)
	}
	for _, v := range []string{"0.24.0", "0.23.0"} {
		checkGhosttyUpgrade(bin, v, "auto", false, io.Discard, false)
		if _, err := os.Stat(config); !os.IsNotExist(err) {
			t.Fatalf("unexpected config on fresh install, restart or downgrade: %v", err)
		}
	}
	checkGhosttyUpgrade(bin, "v0.25.0", "auto", false, io.Discard, false)
	if !ghostty.InspectConfig(bin).AlreadyConfigured {
		t.Fatal("upgrade did not enable Ghostty")
	}
}

func TestGhosttyUpgradeRespectsUserSettings(t *testing.T) {
	for _, tc := range []struct {
		name, mode, settings string
	}{
		{"uninstalled", "auto", "theme = dark"},
		{"opt-out", "auto", "theme = dark"},
		{"kitty only", "kitty", "theme = dark"},
		{"tmux only", "tmux", "theme = dark"},
		{"custom shell", "auto", "command = /bin/fish --login"},
		{"reset", "ghostty", "command ="},
		{"initial command", "auto", "initial-command = tmux"},
		{"include", "auto", "config-file = ?shell.conf"},
		{"already configured", "auto", "command = direct:/usr/bin/kitty-bridge wrap"},
		{"disabled AppleScript", "auto", "macos-applescript = false"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.name == "disabled AppleScript" && runtime.GOOS != "darwin" {
				t.Skip("macOS-only setting")
			}
			bin, config := ghosttyUpgradeHome(t, tc.name != "uninstalled")
			if tc.name == "opt-out" {
				t.Setenv("KITTY_BRIDGE_GHOSTTY_AUTO_CONFIG", "0")
			}
			if err := os.MkdirAll(filepath.Dir(config), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(config, []byte(tc.settings), 0o600); err != nil {
				t.Fatal(err)
			}
			checkGhosttyUpgrade(bin, "v0.24.0", tc.mode, true, io.Discard, false)
			t.Setenv("KITTY_BRIDGE_GHOSTTY_AUTO_CONFIG", "")
			checkGhosttyUpgrade(bin, "v0.24.0", "auto", false, io.Discard, false)
			if got, err := os.ReadFile(config); err != nil || string(got) != tc.settings {
				t.Fatalf("unexpected edit: %q, %v", got, err)
			}
			if _, err := os.Stat(config + ".kitty-bridge.bak"); !os.IsNotExist(err) {
				t.Fatal("unexpected backup")
			}
		})
	}
}

func TestGhosttyUpgradeIsRecoverable(t *testing.T) {
	bin, config := ghosttyUpgradeHome(t, true)
	if err := os.MkdirAll(filepath.Dir(config), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("unmanaged", config); err != nil {
		t.Fatal(err)
	}
	var out strings.Builder
	checkGhosttyUpgrade(bin, "v0.24.0", "auto", true, &out, true)
	if !strings.Contains(out.String(), "kitty-bridge setup -backend ghostty") {
		t.Fatal("expected a nonfatal warning")
	}
	if err := os.Remove(config); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(config, []byte("theme = dark"), 0o600); err != nil {
		t.Fatal(err)
	}
	backup := config + ".kitty-bridge.bak"
	if err := os.WriteFile(backup, []byte("old backup"), 0o600); err != nil {
		t.Fatal(err)
	}
	checkGhosttyUpgrade(bin, "v0.24.0", "auto", true, &out, true)
	if !ghostty.InspectConfig(bin).AlreadyConfigured {
		t.Fatal("failed migration was not retried")
	}
	if got, err := os.ReadFile(backup); err != nil || string(got) != "old backup" {
		t.Fatalf("previous backup lost: %q, %v", got, err)
	}
}
