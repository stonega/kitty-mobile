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

	plan := inspectConfigForOS("/usr/local/bin/kitty-bridge", "darwin")
	if plan.Err != nil {
		t.Fatalf("inspectConfigForOS(darwin): %v", plan.Err)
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
	bin := "/Applications/My Tools/kitty-bridge"
	got := FormatWrapCommand(bin, "")
	want := `command = "/Applications/My Tools/kitty-bridge" wrap`
	if got != want {
		t.Fatalf("FormatWrapCommand = %q, want %q", got, want)
	}

	// Regression: re-inspecting after Apply with spaces in binary path must be idempotent.
	tmp := t.TempDir()
	t.Setenv("HOME", tmp)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(tmp, ".config"))
	plan := InspectConfig(bin)
	if plan.Err != nil || plan.AlreadyConfigured {
		t.Fatalf("unexpected initial plan: %+v", plan)
	}
	if _, err := plan.Apply(); err != nil {
		t.Fatalf("Apply: %v", err)
	}
	plan2 := InspectConfig(bin)
	if !plan2.AlreadyConfigured || plan2.ProposedLines != "" || plan2.NeedsConfirm {
		t.Fatalf("expected idempotent AlreadyConfigured for spaced binary path, got %+v", plan2)
	}
}

func TestInspectConfigPrecedenceCommentsAndCommandReset(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("HOME", tmp)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(tmp, ".config"))

	dir := filepath.Join(tmp, ".config", "ghostty")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	// Lower-precedence config sets custom command and disables AppleScript.
	if err := os.WriteFile(filepath.Join(dir, "config"), []byte(
		"command = /opt/homebrew/bin/fish\nmacos-applescript = false\n",
	), 0o600); err != nil {
		t.Fatal(err)
	}
	// Higher-precedence config.ghostty has only a COMMENT mentioning macos-applescript
	// and explicitly resets `command =` to empty.
	if err := os.WriteFile(filepath.Join(dir, "config.ghostty"), []byte(
		"# macos-applescript = true\ncommand =\n",
	), 0o600); err != nil {
		t.Fatal(err)
	}

	plan := inspectConfigForOS("/usr/local/bin/kitty-bridge", "darwin")
	if plan.Err != nil {
		t.Fatalf("inspectConfigForOS(darwin): %v", plan.Err)
	}
	if !plan.AppleScriptDisabled {
		t.Fatal("comment mentioning macos-applescript in higher-precedence file must not clear AppleScriptDisabled")
	}
	if plan.ExistingCommand != "" || plan.NeedsConfirm {
		t.Fatalf("explicit empty `command =` in higher-precedence file should reset ExistingCommand, got %+v", plan)
	}
	if !strings.Contains(plan.ProposedLines, "macos-applescript = true") {
		t.Fatalf("expected macos-applescript = true in ProposedLines, got %q", plan.ProposedLines)
	}
	if strings.Contains(plan.ProposedLines, "fish") {
		t.Fatalf("reset command should not wrap earlier fish command: %q", plan.ProposedLines)
	}
}

func TestInspectConfigLinuxSkipsAppleScriptAndUsesXDG(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("HOME", tmp)
	xdg := filepath.Join(tmp, "xdg")
	t.Setenv("XDG_CONFIG_HOME", xdg)

	if got := FormatWrapCommandValue("/Users/js/.local/bin/kitty-bridge", ""); got != "direct:/Users/js/.local/bin/kitty-bridge wrap" {
		t.Fatalf("FormatWrapCommandValue = %q", got)
	}
	if got := FormatLaunchCommand("/Users/js/.local/bin/kitty-bridge"); got != "/Users/js/.local/bin/kitty-bridge wrap" || strings.HasPrefix(got, "direct:") {
		t.Fatalf("FormatLaunchCommand = %q; must not have direct: prefix", got)
	}
	if got := FormatLaunchCommand("/Applications/My Tools/kitty-bridge"); got != `"/Applications/My Tools/kitty-bridge" wrap` {
		t.Fatalf("FormatLaunchCommand(spaces) = %q", got)
	}
	if got := FormatLaunchCommand(""); got != "kitty-bridge wrap" {
		t.Fatalf("FormatLaunchCommand(empty) = %q", got)
	}

	paths := configPathsForOS("linux")
	if len(paths) != 2 {
		t.Fatalf("expected 2 XDG paths on linux, got %v", paths)
	}
	if paths[1] != filepath.Join(xdg, "ghostty", "config.ghostty") {
		t.Fatalf("paths[1] = %q", paths[1])
	}

	// Fresh Linux install targets $XDG_CONFIG_HOME/ghostty/config.ghostty.
	fresh := inspectConfigForOS("/usr/local/bin/kitty-bridge", "linux")
	if fresh.Err != nil || fresh.TargetPath != paths[1] || fresh.AppleScriptDisabled {
		t.Fatalf("unexpected fresh linux plan: %+v", fresh)
	}

	// Existing Linux config with macos-applescript = false must NOT warn or append macos-applescript = true.
	cfgPath := filepath.Join(xdg, "ghostty", "config.ghostty")
	if err := os.MkdirAll(filepath.Dir(cfgPath), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(cfgPath, []byte("macos-applescript = false\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	plan := inspectConfigForOS("/usr/local/bin/kitty-bridge", "linux")
	if plan.Err != nil {
		t.Fatalf("inspectConfigForOS(linux): %v", plan.Err)
	}
	if plan.AppleScriptDisabled {
		t.Fatal("expected AppleScriptDisabled=false on linux")
	}
	if strings.Contains(plan.ProposedLines, "macos-applescript") {
		t.Fatalf("linux ProposedLines must not include macos-applescript: %q", plan.ProposedLines)
	}

	// Once wrapped on Linux, macos-applescript = false must still be AlreadyConfigured with no confirm.
	if _, err := plan.Apply(); err != nil {
		t.Fatalf("Apply linux: %v", err)
	}
	plan2 := inspectConfigForOS("/usr/local/bin/kitty-bridge", "linux")
	if !plan2.AlreadyConfigured || plan2.AppleScriptDisabled || plan2.NeedsConfirm || plan2.ProposedLines != "" {
		t.Fatalf("expected clean AlreadyConfigured on linux, got %+v", plan2)
	}
}

func TestUpgradePreservesDisabledAppleScriptAcrossConfigFiles(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	paths := configPathsForOS("darwin")
	for path, original := range map[string]string{
		paths[0]: "macos-applescript = false\n",
		paths[3]: "font-size = 12\n",
	} {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(original), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	plan := inspectConfigForOS("/usr/local/bin/kitty-bridge", "darwin")
	if !plan.AppleScriptDisabled || plan.TargetPath != paths[3] {
		t.Fatalf("unexpected plan: %+v", plan)
	}
	if backup, err := plan.ApplyUpgrade(); err != nil || backup != "" {
		t.Fatalf("unexpected backup %q or error %v", backup, err)
	}
	if got, err := os.ReadFile(paths[3]); err != nil || string(got) != "font-size = 12\n" {
		t.Fatalf("user settings changed: %q, %v", got, err)
	}
}
