package main

import (
	"flag"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	tea "charm.land/bubbletea/v2"
)

func TestMaintenanceFlags(t *testing.T) {
	parse := func(args string) (maintenanceOptions, error) {
		fs := flag.NewFlagSet("kitty-bridge", flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		fs.Bool("version", false, "")
		fs.String("addr", "", "")
		fs.String("backend", "auto", "")
		return parseMaintenance(fs, strings.Fields(args))
	}
	for args, want := range map[string]maintenanceOptions{
		"":                                    {},
		"-addr 127.0.0.1:8787":                {},
		"setup":                               {action: setupCommand},
		"setup -backend ghostty --dry-run":    {action: setupCommand, dryRun: true},
		"start":                               {action: startCommand},
		"restart":                             {action: restartCommand},
		"stop":                                {action: stopCommand},
		"--start":                             {action: startCommand},
		"-setup --dry-run":                    {action: setupCommand, dryRun: true},
		"-uninstall-service":                  {action: serviceOnly, yes: true},
		"uninstall":                           {action: uninstall},
		"-uninstall --purge-config --dry-run": {action: purge, dryRun: true},
		"uninstall -purge-config -yes":        {action: purge, yes: true},
		"--reset-config":                      {action: resetConfig},
		"reinstall --install-dir /opt/demo":   {action: reinstall, installDir: "/opt/demo"},
	} {
		got, err := parse(args)
		if err != nil || got != want {
			t.Errorf("%q = %+v, %v, want %+v", args, got, err, want)
		}
	}
	for _, args := range []string{"uninstal", "qrcode", "-qrcode", "--yes", "-dry-run", "-purge-config", "-reinstall -purge-config",
		"status", "--status", "start --stop", "restart --yes", "stop --dry-run", "start --addr :8000", "status --dry-run", "status --addr :8888",
		"-tui", "setup --yes", "setup --addr 127.0.0.1:0", "setup --uninstall", "setup --install-dir dir",
		"uninstall -backend ghostty", "setup -backend ghostty -addr :8080",
		"uninstall --reinstall", "reset-config -version", "uninstall -addr 127.0.0.1:0", "-uninstall extra",
		"-uninstall-service --purge-config", "-reset-config --install-dir dir", "uninstall --yes=false extra"} {
		if _, err := parse(args); err == nil {
			t.Errorf("accepted %s", args)
		}
	}
}

func TestMaintenanceMenu(t *testing.T) {
	key := func(r rune) tea.KeyPressMsg { return tea.KeyPressMsg{Code: r} }
	m := &uiModel{page: home, zh: true, port: "8787", height: 28, width: 80}
	m.Update(key(tea.KeyEnter))
	if m.page != menuPage || !strings.Contains(m.View().Content, "安装与维护…") {
		t.Fatalf("Enter from home should open menu with Maintenance, got page=%v:\n%s", m.page, m.View().Content)
	}
	selectMenuItem(t, m, "maintenance")
	if m.page != maintenancePage || !strings.Contains(m.View().Content, "卸载并删除配置") || !strings.Contains(m.View().Content, "重装当前版本") {
		t.Fatalf("missing maintenance submenu:\n%s", m.View().Content)
	}
	// Esc goes back to menuPage, second Esc goes back to home.
	m.Update(key(tea.KeyEsc))
	if m.page != menuPage {
		t.Fatal("Esc from maintenancePage should return to menuPage")
	}
	m.Update(key(tea.KeyEsc))
	if m.page != home {
		t.Fatal("Esc from menuPage should return to home")
	}

	// Selecting Back item returns to menuPage without triggering any action.
	m.page = maintenancePage
	m.cursor = 0
	selectMenuItem(t, m, "back")
	if m.page != menuPage || m.maintenance.action != "" {
		t.Fatal("Back should return to menuPage without selecting a maintenance action")
	}

	for _, want := range []string{reinstall, resetConfig, uninstall, purge} {
		sub := &uiModel{page: maintenancePage, port: "8787", height: 28, width: 80}
		cmd := selectMenuItem(t, sub, want)
		if cmd == nil || sub.maintenance.action != want || sub.maintenance.yes {
			t.Fatalf("selecting %q must still require confirmation, got %+v", want, sub.maintenance)
		}
	}
}

func TestMaintenanceUnderSeparateHome(t *testing.T) {
	home := isolateTestHome(t)
	token, err := tokenFilePath()
	if err != nil || !strings.HasPrefix(token, home+string(os.PathSeparator)) {
		t.Fatalf("expected isolated token path, got %q, %v", token, err)
	}
	if err := saveToken(token, "test-only"); err != nil {
		t.Fatal(err)
	}
	run := func(args ...string) {
		t.Helper()
		opt, err := parseMaintenance(flag.NewFlagSet("kitty-bridge", flag.ContinueOnError), args)
		if err != nil {
			t.Fatal(err)
		}
		if err := opt.run(false); err != nil {
			t.Fatal(err)
		}
	}
	run("uninstall", "--purge-config", "--dry-run", "--yes")
	run("uninstall", "--yes")
	if got := existingToken(""); got != "test-only" {
		t.Fatal("dry run or normal uninstall removed pairing")
	}
	run("-reset-config", "-yes")
	backups, err := filepath.Glob(filepath.Join(filepath.Dir(filepath.Dir(token)), "kitty-mobile.backup-*", "kitty-mobile", "token"))
	if err != nil || len(backups) != 1 || existingToken("") != "" {
		t.Fatalf("reset did not move the token into a backup: %v %v", backups, err)
	}
	if err := saveToken(token, "fresh"); err != nil {
		t.Fatal(err)
	}
	run("uninstall", "--purge-config", "--yes")
	if _, err := os.Stat(filepath.Dir(token)); !os.IsNotExist(err) {
		t.Fatal("confirmed purge left the config directory in place")
	}
	if got, err := os.ReadFile(backups[0]); err != nil || string(got) != "test-only\n" {
		t.Fatal("purge affected a backup")
	}
}

func TestConfigBackupAndPurge(t *testing.T) {
	home := t.TempDir()
	dir := filepath.Join(home, "kitty-mobile")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	files := []string{"env", "device.key", "token", "preview-grants-test.json"}
	for _, name := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(name), 0600); err != nil {
			t.Fatal(err)
		}
	}
	// An independent foreground process can still be serving the old token.
	lock := filepath.Join(dir, ".listener-test.lock")
	release := holdSessionLock(lock)
	if _, err := clearConfig(dir, true); err == nil {
		t.Fatal("purged an active bridge")
	}
	release()
	backup, err := clearConfig(dir, false)
	if err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(backup); err != nil || info.Mode().Perm()&0077 != 0 {
		t.Fatalf("insecure backup %v, %v", info, err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("configured directory still exists")
	}
	for _, name := range files {
		data, err := os.ReadFile(filepath.Join(backup, "kitty-mobile", name))
		if err != nil || string(data) != name {
			t.Fatalf("missing %s in backup", name)
		}
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	original := filepath.Join(backup, "kitty-mobile", "token")
	if err := os.Symlink(original, filepath.Join(dir, "token")); err != nil {
		t.Fatal(err)
	}
	if _, err := clearConfig(dir, true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(original); err != nil {
		t.Fatal("purge followed a symlink")
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("purged directory still exists")
	}
	if _, err := clearConfig(dir, true); err != nil {
		t.Fatal("absent config should be harmless", err)
	}
	if err := os.Symlink(backup, dir); err != nil {
		t.Fatal(err)
	}
	if _, err := clearConfig(dir, true); err == nil {
		t.Fatal("accepted symlink as config directory")
	}
	if _, err := clearConfig(backup, true); err == nil {
		t.Fatal("accepted unrelated directory tree")
	}
}

func TestInstallCopyAndGuard(t *testing.T) {
	dir := t.TempDir()
	source := filepath.Join(dir, "source")
	target := filepath.Join(dir, "bin", "kitty-bridge")
	if err := os.WriteFile(source, []byte("local test"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := installCopy(source, target); err != nil {
		t.Fatal(err)
	}
	if err := checkInstallTarget(target, source); err == nil {
		t.Fatal("unrelated file would be replaced")
	}
	if err := checkInstallTarget(target, target); err != nil {
		t.Fatal(err)
	}
	if err := installCopy(target, target); err != nil {
		t.Fatal(err)
	}
	if err := installCopy(filepath.Join(dir, "missing"), target); err == nil {
		t.Fatal("missing source accepted")
	}
	if contents, err := os.ReadFile(target); err != nil || string(contents) != "local test" {
		t.Fatalf("copy damaged, %q %v", contents, err)
	}
	if info, err := os.Stat(target); err != nil || info.Mode().Perm() != 0755 {
		t.Fatalf("invalid mode %v, %v", info, err)
	}
	link := filepath.Join(dir, "link")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	if err := checkInstallTarget(link, target); err == nil {
		t.Fatal("accepted install symlink")
	}
}
