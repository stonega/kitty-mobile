package ghostty

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestConfigPathsPrecedence(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("HOME", tmp)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(tmp, "xdg"))

	paths := ConfigPaths()
	if len(paths) < 2 {
		t.Fatalf("expected at least 2 config paths, got %v", paths)
	}
	if paths[0] != filepath.Join(tmp, "xdg", "ghostty", "config") {
		t.Fatalf("paths[0] = %q", paths[0])
	}
	if paths[1] != filepath.Join(tmp, "xdg", "ghostty", "config.ghostty") {
		t.Fatalf("paths[1] = %q", paths[1])
	}
	if runtime.GOOS == "darwin" {
		if len(paths) != 4 {
			t.Fatalf("expected 4 macOS config paths, got %v", paths)
		}
		if !strings.HasSuffix(paths[2], filepath.Join("com.mitchellh.ghostty", "config")) ||
			!strings.HasSuffix(paths[3], filepath.Join("com.mitchellh.ghostty", "config.ghostty")) {
			t.Fatalf("unexpected macOS Application Support paths: %v", paths)
		}
	}
}

func TestInspectAndApplyFreshAndBackup(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("HOME", tmp)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(tmp, ".config"))

	// 1. Fresh install creates config.ghostty cleanly.
	plan := InspectConfig("/usr/local/bin/kitty-bridge")
	if plan.Err != nil {
		t.Fatalf("InspectConfig fresh: %v", plan.Err)
	}
	if plan.Exists || plan.AlreadyConfigured || plan.NeedsConfirm {
		t.Fatalf("unexpected fresh plan: %+v", plan)
	}
	if !strings.HasSuffix(plan.TargetPath, "config.ghostty") {
		t.Fatalf("expected config.ghostty target, got %q", plan.TargetPath)
	}
	if strings.TrimSpace(plan.ProposedLines) != "command = direct:/usr/local/bin/kitty-bridge wrap" {
		t.Fatalf("unexpected ProposedLines: %q", plan.ProposedLines)
	}

	backup, err := plan.Apply()
	if err != nil {
		t.Fatalf("Apply fresh: %v", err)
	}
	if backup != "" {
		t.Fatalf("fresh install should not create backup, got %q", backup)
	}

	// 2. Re-inspecting should be idempotent.
	plan2 := InspectConfig("/usr/local/bin/kitty-bridge")
	if !plan2.AlreadyConfigured || plan2.ProposedLines != "" {
		t.Fatalf("expected AlreadyConfigured after apply, got %+v", plan2)
	}
}

func TestInspectPreservesExistingCommandAndBacksUp(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("HOME", tmp)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(tmp, ".config"))

	cfgPath := filepath.Join(tmp, ".config", "ghostty", "config")
	if err := os.MkdirAll(filepath.Dir(cfgPath), 0o700); err != nil {
		t.Fatal(err)
	}
	orig := "theme = dark\ncommand = /opt/homebrew/bin/fish --login\nmacos-applescript = false\n"
	if err := os.WriteFile(cfgPath, []byte(orig), 0o600); err != nil {
		t.Fatal(err)
	}

	plan := InspectConfig("/usr/local/bin/kitty-bridge")
	if plan.Err != nil {
		t.Fatalf("InspectConfig: %v", plan.Err)
	}
	if !plan.Exists || !plan.NeedsConfirm || !plan.AppleScriptDisabled {
		t.Fatalf("expected Exists+NeedsConfirm+AppleScriptDisabled, got %+v", plan)
	}
	if plan.ExistingCommand != "/opt/homebrew/bin/fish --login" {
		t.Fatalf("ExistingCommand = %q", plan.ExistingCommand)
	}
	if !strings.Contains(plan.ProposedLines, "command = direct:/usr/local/bin/kitty-bridge wrap -- /opt/homebrew/bin/fish --login") {
		t.Fatalf("expected wrapped existing command, got %q", plan.ProposedLines)
	}
	if !strings.Contains(plan.ProposedLines, "macos-applescript = true") {
		t.Fatalf("expected macos-applescript = true, got %q", plan.ProposedLines)
	}

	backup, err := plan.Apply()
	if err != nil {
		t.Fatalf("Apply: %v", err)
	}
	if backup != cfgPath+".kitty-bridge.bak" {
		t.Fatalf("backup = %q, want %q", backup, cfgPath+".kitty-bridge.bak")
	}
	bakBytes, err := os.ReadFile(backup)
	if err != nil || string(bakBytes) != orig {
		t.Fatalf("backup content mismatch: %q, err=%v", string(bakBytes), err)
	}
	updated, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(updated), "wrap -- /opt/homebrew/bin/fish --login") {
		t.Fatalf("updated config missing wrapped command:\n%s", string(updated))
	}

	// Verify intervening edit protection.
	if err := os.WriteFile(cfgPath, []byte("modified externally\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := plan.Apply(); err == nil {
		t.Fatal("expected Apply to reject externally modified config")
	}
}

func TestFormatWrapCommandWithSpaces(t *testing.T) {
	got := FormatWrapCommand("/Applications/My Tools/kitty-bridge", "")
	want := `command = "/Applications/My Tools/kitty-bridge" wrap`
	if got != want {
		t.Fatalf("FormatWrapCommand = %q, want %q", got, want)
	}
}
