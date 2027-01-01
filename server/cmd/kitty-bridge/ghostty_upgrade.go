package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/stonega/kitty-mobile/server/internal/ghostty"
	"golang.org/x/sys/unix"
)

// Older updaters replace the binary and restart the service without running
// any new installer code. Check on normal startup too, before creating a token.
func checkGhosttyUpgrade(bin, release, mode string, updating bool, out io.Writer, zh bool) {
	if !filepath.IsAbs(bin) || filepath.Base(bin) != "kitty-bridge" ||
		strings.ContainsAny(bin, "\r\n\x00\t$`\\\"'") {
		return
	}
	// A temporary download, go run or an in-tree build is not a stable shell.
	if !updating && !installedBridge(bin) {
		return
	}

	mode = strings.ToLower(strings.TrimSpace(mode))
	enabled := (mode == "" || mode == "auto" || mode == "ghostty") && envBool("KITTY_BRIDGE_GHOSTTY_AUTO_CONFIG", true)
	err := migrateGhostty(bin, release, updating, enabled, out, zh)
	if err != nil {
		t := (&uiModel{zh: zh}).t
		fmt.Fprintf(out, t("Ghostty setup skipped (%v). Review with kitty-bridge setup -backend ghostty.\n",
			"已跳过 Ghostty 自动配置（%v）。请运行 kitty-bridge setup -backend ghostty 检查。\n"), err)
	}
}

func installedBridge(bin string) bool {
	// On macOS the same installation can be reached via /var and /private/var.
	current, err := os.Stat(bin)
	if err != nil || !current.Mode().IsRegular() {
		return false
	}
	matches := func(path string) bool {
		info, err := os.Stat(path)
		return err == nil && os.SameFile(current, info)
	}
	home, err := os.UserHomeDir()
	if err == nil && matches(filepath.Join(home, ".local", "bin", "kitty-bridge")) {
		return true
	}
	path, err := exec.LookPath("kitty-bridge")
	return err == nil && matches(path)
}

func migrateGhostty(bin, release string, updating, enabled bool, out io.Writer, zh bool) error {
	tokenPath, err := tokenFilePath()
	if err != nil {
		return err
	}
	dir := filepath.Dir(tokenPath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	// Serialize the foreground updater and the newly started background service.
	state, err := os.OpenFile(filepath.Join(dir, "ghostty-upgrade"), os.O_RDWR|os.O_CREATE|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0o600)
	if err != nil {
		return err
	}
	defer state.Close()
	if err := unix.Flock(int(state.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		if errors.Is(err, unix.EWOULDBLOCK) {
			return nil
		}
		return err
	}
	data, err := io.ReadAll(io.LimitReader(state, 256))
	if err != nil {
		return err
	}
	previous := strings.TrimSpace(string(data))
	if previous == "done" || (previous != "" && !newerVersion(previous, release)) {
		return nil
	}
	record := func(value string) error {
		if _, err := state.WriteAt([]byte(value), 0); err != nil {
			return err
		}
		return state.Truncate(int64(len(value)))
	}
	// A fresh install still uses the setup wizard. An existing pairing without
	// a version stamp predates this migration.
	// Record opt-outs before restart as the service may have a different environment.
	if !enabled || (!updating && previous == "" && existingToken("") == "") || !ghostty.AppInstalled() {
		return record(release)
	}

	plan := ghostty.InspectConfig(bin)
	if plan.Err != nil {
		return plan.Err
	}
	t := (&uiModel{zh: zh}).t
	switch {
	case plan.AlreadyConfigured && !plan.AppleScriptDisabled:
		// Remember this even if the user later removes the wrapper.
	case plan.ManualSetupOnly || plan.NeedsConfirm || plan.AppleScriptDisabled:
		fmt.Fprintln(out, t("Kept your Ghostty startup settings. Review them with kitty-bridge setup -backend ghostty.",
			"已保留 Ghostty 启动设置。请运行 kitty-bridge setup -backend ghostty 检查。"))
	default:
		backup, err := plan.ApplyUpgrade()
		if err != nil {
			return err
		}
		if backup != "" {
			fmt.Fprintf(out, t("Ghostty backup %q\n", "Ghostty 备份 %q\n"), backup)
		}
		fmt.Fprintf(out, t("Enabled kitty-bridge wrap in %q. Reload Ghostty and open a new tab to share it with paired devices.\n",
			"已在 %q 启用 kitty-bridge wrap。请重新加载 Ghostty 配置并打开新标签页，即可在已配对设备上访问。\n"), plan.TargetPath)
	}
	return record("done")
}
