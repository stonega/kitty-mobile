package main

import (
	"bufio"
	"debug/buildinfo"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/stonega/kitty-mobile/server/internal/ghostty"
	"github.com/stonega/kitty-mobile/server/internal/service"
	"golang.org/x/term"
)

const (
	setupCommand   = "setup"
	startCommand   = "start"
	restartCommand = "restart"
	stopCommand    = "stop"
	reinstall      = "reinstall"
	serviceOnly    = "uninstall-service"
	resetConfig    = "reset-config"
	uninstall      = "uninstall"
	purge          = "purge-config"
)

type maintenanceOptions struct {
	action, installDir string
	yes, dryRun        bool
}

// Accept both "kitty-bridge uninstall" and the existing single-dash CLI style.
// Never let a misspelled maintenance command fall through to starting a server.
func parseMaintenance(fs *flag.FlagSet, args []string) (maintenanceOptions, error) {
	var opt maintenanceOptions
	actions := []string{setupCommand, startCommand, restartCommand, stopCommand, reinstall, serviceOnly, resetConfig, uninstall}
	for _, name := range actions {
		if len(args) > 0 && args[0] == name {
			args = append([]string{"-" + name}, args[1:]...)
			break
		}
	}
	fs.Bool(setupCommand, false, "Configure the bridge, then choose whether to start it and print the pairing QR")
	fs.Bool(startCommand, false, "Start the saved background bridge or installed user service")
	fs.Bool(restartCommand, false, "Restart the background bridge or installed user service")
	fs.Bool(stopCommand, false, "Stop the background bridge or installed user service")
	fs.Bool(reinstall, false, "Reinstall this build locally and restart the running user service")
	fs.Bool(serviceOnly, false, "Disable and remove only the user service")
	fs.Bool(resetConfig, false, "Remove autostart and move pairing and settings to a private backup")
	fs.Bool(uninstall, false, "Remove the user service and installed binary, keeping configuration")
	removeConfig := fs.Bool(purge, false, "With -uninstall, permanently delete the bridge configuration directory")
	fs.StringVar(&opt.installDir, "install-dir", "", "Installation directory for reinstall or uninstall (default ~/.local/bin)")
	fs.BoolVar(&opt.yes, "yes", false, "Confirm a maintenance action without prompting")
	fs.BoolVar(&opt.dryRun, "dry-run", false, "Preview setup or maintenance without making changes")
	if err := fs.Parse(args); err != nil {
		return opt, err
	}
	if fs.NArg() != 0 {
		return opt, fmt.Errorf("unexpected argument %q (see -help)", fs.Arg(0))
	}
	maintenance, other := false, ""
	fs.Visit(func(f *flag.Flag) {
		switch f.Name {
		case setupCommand, startCommand, restartCommand, stopCommand, reinstall, serviceOnly, resetConfig, uninstall, purge, "install-dir", "yes", "dry-run":
			maintenance = true
		case "backend":
			if fs.Lookup(setupCommand).Value.String() != "true" {
				other = f.Name
			}
		default:
			other = f.Name
		}
	})
	if !maintenance {
		return opt, nil
	}
	if other != "" {
		return opt, fmt.Errorf("cannot combine maintenance with -%s", other)
	}
	for _, name := range actions {
		if fs.Lookup(name).Value.String() == "true" {
			if opt.action != "" {
				return opt, errors.New("choose only one maintenance action")
			}
			opt.action = name
		}
	}
	if opt.action == "" {
		return opt, errors.New("choose setup, start, restart, stop, uninstall, reset-config, reinstall or uninstall-service")
	}
	if (opt.action == startCommand || opt.action == restartCommand || opt.action == stopCommand) && (opt.yes || opt.dryRun) {
		return opt, fmt.Errorf("%s does not accept --yes or --dry-run", opt.action)
	}
	if opt.action == setupCommand && opt.yes {
		return opt, errors.New("setup requires interactive review, use setup --dry-run to check settings")
	}
	if opt.installDir != "" && opt.action != reinstall && opt.action != uninstall {
		return opt, errors.New("-install-dir requires -reinstall or -uninstall")
	}
	if *removeConfig {
		if opt.action != uninstall {
			return opt, errors.New("-purge-config requires -uninstall")
		}
		opt.action = purge
	}
	// Preserve the original noninteractive -uninstall-service command.
	if opt.action == serviceOnly {
		opt.yes = true
	}
	return opt, nil
}

func (opt maintenanceOptions) run(zh bool) error {
	ui := uiModel{zh: zh}
	t := ui.t
	token, err := tokenFilePath()
	if err != nil {
		return err
	}
	dir := filepath.Dir(token)
	var bin, source string
	if opt.action == uninstall || opt.action == purge || opt.action == reinstall {
		if opt.installDir == "" {
			home, err := os.UserHomeDir()
			if err != nil {
				return err
			}
			opt.installDir = filepath.Join(home, ".local", "bin")
		}
		bin, err = filepath.Abs(filepath.Join(opt.installDir, "kitty-bridge"))
		if err != nil {
			return err
		}
		source, err = os.Executable()
		if err != nil {
			return err
		}
		if err := checkInstallTarget(bin, source); err != nil {
			return err
		}
	}
	if opt.action == resetConfig || opt.action == purge {
		if _, err := configEntries(dir); err != nil {
			return err
		}
	}
	switch opt.action {
	case reinstall:
		fmt.Printf(t("Reinstall this build at %q. Keep settings and restart the running user service.\n",
			"将当前版本重新安装到 %q。保留配置并重启正在运行的用户服务。\n"), bin)
	case serviceOnly:
		fmt.Println(t("Remove autostart and stop the user service. Keep the program and settings.",
			"停止用户服务并取消自启动，保留程序和配置。"))
	case resetConfig:
		fmt.Printf(t("Stop background bridges and remove the user service. Move %q to a private backup. Pair again on next start.\n",
			"停止后台桥接并移除用户服务，将 %q 移至私有备份。下次启动需重新配对。\n"), dir)
	case uninstall, purge:
		fmt.Printf(t("Stop background bridges, remove the user service and remove %q.\n", "停止后台桥接并移除用户服务，删除 %q。\n"), bin)
		if opt.action == purge {
			fmt.Printf(t("Permanently delete %q, including the token and device key.\n",
				"永久删除 %q，包括令牌和设备密钥。\n"), dir)
		} else {
			fmt.Printf(t("Keep settings and pairing in %q.\n", "保留 %q 中的设置和配对。\n"), dir)
		}
	default:
		return errors.New("unknown maintenance action")
	}
	if opt.dryRun {
		fmt.Println(t("Dry run. Nothing changed.", "仅预览，未做任何更改。"))
		return nil
	}
	if !opt.yes {
		if !term.IsTerminal(int(os.Stdin.Fd())) || !term.IsTerminal(int(os.Stdout.Fd())) {
			return errors.New(t("confirmation requires a terminal or explicit -yes", "需要在终端确认或明确指定 -yes"))
		}
		word := "yes"
		if opt.action == purge {
			word = "PURGE"
		}
		fmt.Printf(t("Type %s to continue or press Enter to cancel. ", "输入 %s 继续，直接回车取消。"), word)
		line, err := bufio.NewReader(os.Stdin).ReadString('\n')
		if err != nil || strings.TrimSpace(line) != word {
			fmt.Println(t("Cancelled.", "已取消。"))
			return nil
		}
	}
	if opt.action == reinstall {
		if err := installCopy(source, bin); err != nil {
			return err
		}
		if err := service.RestartIfRunning(service.Config{}); err != nil {
			return fmt.Errorf("installed %q but could not restart the user service: %w", bin, err)
		}
		fmt.Println(t("Reinstalled. Restart any foreground bridges manually.", "重装完成。请手动重启前台运行的桥接。"))
		return nil
	}
	if _, err := service.Uninstall(service.Config{}); err != nil {
		return err
	}
	if opt.action != serviceOnly {
		if err := stopSetupBridges(existingToken(os.Getenv("KITTY_BRIDGE_TOKEN"))); err != nil {
			return err
		}
	}
	if opt.action == resetConfig || opt.action == purge {
		backup, err := clearConfig(dir, opt.action == purge)
		if err != nil {
			return fmt.Errorf("user service removed, configuration cleanup failed: %w", err)
		}
		if backup != "" {
			fmt.Printf(t("Private backup at %q. Keep it safe.\n", "私有备份位于 %q，请妥善保管。\n"), backup)
		}
	}
	if opt.action == uninstall || opt.action == purge {
		if err := ghostty.RemoveUpgradeConfig(bin); err != nil {
			return fmt.Errorf("kept %q because Ghostty still needs it: %w", bin, err)
		}
		if err := os.Remove(bin); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	fmt.Println(t("Done. Separately launched foreground bridges must be stopped manually.", "已完成。单独启动的前台桥接需手动停止。"))
	return nil
}

// Don't overwrite or remove another program or follow an installation symlink.
func checkInstallTarget(bin, source string) error {
	target, err := os.Lstat(bin)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if target.Mode().IsRegular() {
		if src, err := os.Stat(source); err == nil && os.SameFile(src, target) {
			return nil
		}
		if bi, err := buildinfo.ReadFile(bin); err == nil && bi.Path == "github.com/stonega/kitty-mobile/server/cmd/kitty-bridge" {
			return nil
		}
	}
	return fmt.Errorf("refusing to replace or delete an unrecognized installation at %q", bin)
}

// Stage beside the installed binary so interrupted copies leave it intact.
func installCopy(source, bin string) error {
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()
	if err := os.MkdirAll(filepath.Dir(bin), 0755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(bin), ".kitty-bridge-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = io.Copy(tmp, in)
	if err == nil {
		err = tmp.Chmod(0755)
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), bin)
}

// This directory is also the project's name. A bad XDG_CONFIG_HOME must
// never turn an uninstall into a recursive removal of a checkout.
func configEntries(dir string) ([]os.DirEntry, error) {
	info, err := os.Lstat(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("refusing to manage non-directory or symlink %q", dir)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		if entry.IsDir() {
			return nil, fmt.Errorf("unexpected subdirectory in %q, check the configuration path", dir)
		}
	}
	return entries, nil
}

func clearConfig(dir string, permanent bool) (string, error) {
	entries, err := configEntries(dir)
	if err != nil || entries == nil {
		return "", err
	}
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasSuffix(name, ".lock") && sessionLockHeld(filepath.Join(dir, name)) {
			return "", errors.New("stop remaining foreground kitty-bridge processes and retry")
		}
	}
	if permanent {
		for _, entry := range entries {
			if err := os.Remove(filepath.Join(dir, entry.Name())); err != nil && !errors.Is(err, os.ErrNotExist) {
				return "", err
			}
		}
		return "", os.Remove(dir)
	}
	backup, err := os.MkdirTemp(filepath.Dir(dir), "kitty-mobile.backup-")
	if err != nil {
		return "", err
	}
	if err := os.Rename(dir, filepath.Join(backup, "kitty-mobile")); err != nil {
		os.Remove(backup)
		return "", err
	}
	return backup, nil
}
