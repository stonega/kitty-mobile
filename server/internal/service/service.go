package service

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

const (
	SystemdUnitName = "kitty-bridge.service"
	LaunchdLabel    = "com.kitty-mobile.bridge"
	LaunchdFilename = "com.kitty-mobile.bridge.plist"
)

// Runner executes an external command and returns combined output and error.
type Runner func(name string, args ...string) (string, error)

// Config controls service installation, removal, and status checks.
// Zero values are resolved from the current host environment.
type Config struct {
	OS             string
	HomeDir        string
	ConfigDir      string
	ExecutablePath string
	Run            Runner
	OverwriteEnv   bool
	UseSavedSetup  bool   // Supervise connections saved by kitty-bridge setup.
	TailscalePort  uint16 // Zero keeps the default service configuration.
	PreviewPolicy  string
	PreviewRoots   []string
}

// Pin the private mode in the service definition, preserving any existing
// env file while overriding its LAN and Cloudflare settings.
func (cfg Config) bridgeArgs() []string {
	args := []string{"-qr=false"}
	if cfg.UseSavedSetup {
		args = append(args, "-saved")
	}
	if cfg.PreviewPolicy != "" {
		args = append(args, "-preview-policy="+cfg.PreviewPolicy)
	}
	for _, root := range cfg.PreviewRoots {
		args = append(args, "-preview-root="+root)
	}
	if cfg.TailscalePort != 0 {
		args = append(args, "-tailscale", fmt.Sprintf("-addr=127.0.0.1:%d", cfg.TailscalePort),
			"-tunnel=false", "-tunnel-name=", "-public-url=")
	}
	return args
}

func defaultRunner(name string, args ...string) (string, error) {
	cmd := exec.Command(name, args...)
	out, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

func resolveConfig(cfg Config) (Config, error) {
	if cfg.OS == "" {
		cfg.OS = runtime.GOOS
	}
	homeExplicit := cfg.HomeDir != ""
	if !homeExplicit {
		home, err := os.UserHomeDir()
		if err != nil {
			return cfg, fmt.Errorf("resolve home directory: %w", err)
		}
		cfg.HomeDir = home
	}
	if cfg.ConfigDir == "" {
		if !homeExplicit {
			if xdg := strings.TrimSpace(os.Getenv("XDG_CONFIG_HOME")); xdg != "" {
				cfg.ConfigDir = xdg
			}
		}
		if cfg.ConfigDir == "" {
			cfg.ConfigDir = filepath.Join(cfg.HomeDir, ".config")
		}
	}
	if cfg.ExecutablePath == "" {
		exe, err := os.Executable()
		if err != nil {
			return cfg, fmt.Errorf("resolve executable path: %w", err)
		}
		if resolved, err := filepath.EvalSymlinks(exe); err == nil {
			exe = resolved
		}
		cfg.ExecutablePath = exe
	}
	if cfg.Run == nil {
		cfg.Run = defaultRunner
	}
	return cfg, nil
}

// EnvFilePath returns the path to the bridge environment file.
func EnvFilePath(configDir string) string {
	return filepath.Join(configDir, "kitty-mobile", "env")
}

// SystemdUnitPath returns the path to the Linux systemd user unit file.
func SystemdUnitPath(configDir string) string {
	return filepath.Join(configDir, "systemd", "user", SystemdUnitName)
}

// LaunchdPlistPath returns the path to the macOS launchd user agent plist.
func LaunchdPlistPath(homeDir string) string {
	return filepath.Join(homeDir, "Library", "LaunchAgents", LaunchdFilename)
}

// CloudflaredConfigPath returns the path to ~/.cloudflared/config.yml.
func CloudflaredConfigPath(homeDir string) string {
	return filepath.Join(homeDir, ".cloudflared", "config.yml")
}

func fileExists(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && !fi.IsDir()
}

// RenderEnvFile renders the contents of ~/.config/kitty-mobile/env.
func RenderEnvFile(hasCloudflaredConfig bool) string {
	var b strings.Builder
	b.WriteString("# Kitty Mobile Bridge environment configuration\n")
	if hasCloudflaredConfig {
		b.WriteString("# Auto-detected ~/.cloudflared/config.yml\n")
		b.WriteString("KITTY_BRIDGE_TUNNEL=1\n")
	} else {
		b.WriteString("# Uncomment to enable Cloudflare Tunnel or customize listen address:\n")
		b.WriteString("# KITTY_BRIDGE_TUNNEL=1\n")
		b.WriteString("# KITTY_BRIDGE_ADDR=0.0.0.0:8787\n")
	}
	return b.String()
}

// EnsureEnvFile creates envPath if it does not exist (or if overwrite is true).
// If envPath already exists and overwrite is false, the existing file is preserved.
func EnsureEnvFile(envPath, cloudflaredCfgPath string, overwrite bool) (created bool, tunnelAutoEnabled bool, err error) {
	if !overwrite && fileExists(envPath) {
		return false, false, nil
	}
	hasCF := fileExists(cloudflaredCfgPath)
	if err := os.MkdirAll(filepath.Dir(envPath), 0o700); err != nil {
		return false, false, fmt.Errorf("create env directory: %w", err)
	}
	content := RenderEnvFile(hasCF)
	if err := os.WriteFile(envPath, []byte(content), 0o600); err != nil {
		return false, false, fmt.Errorf("write env file %s: %w", envPath, err)
	}
	return true, hasCF, nil
}

// RenderSystemdUnit renders the systemd user unit file pointing to execPath and envPath.
func RenderSystemdUnit(execPath, envPath string, args []string) string {
	// Keep each configured path a single literal argument, including spaces,
	// environment variable references and systemd specifiers.
	escaped := make([]string, len(args))
	for i, arg := range args {
		escaped[i] = systemdEscape(arg)
	}
	return fmt.Sprintf(`[Unit]
Description=Kitty Mobile Bridge Daemon
Documentation=https://github.com/stonega/kitty-mobile
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=-%s
ExecStart=%s %s
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
`, systemdEscape(envPath), systemdEscape(execPath), strings.Join(escaped, " "))
}

func systemdEscape(value string) string {
	escaped := strings.NewReplacer("%", "%%", "$", "$$").Replace(value)
	if strings.ContainsAny(value, " \t\r\n\\\"'%$") {
		return strconv.Quote(escaped)
	}
	return escaped
}

func xmlEscape(s string) string {
	var buf bytes.Buffer
	_ = xml.EscapeText(&buf, []byte(s))
	return buf.String()
}

// RenderLaunchdPlist renders the macOS launchd user agent plist.
func RenderLaunchdPlist(execPath, homeDir string, enableTunnel bool, args []string) string {
	var arguments strings.Builder
	for _, arg := range args {
		fmt.Fprintf(&arguments, "    <string>%s</string>\n", xmlEscape(arg))
	}
	var envEntries strings.Builder
	envEntries.WriteString("    <key>PATH</key>\n")
	envEntries.WriteString("    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>\n")
	if enableTunnel {
		envEntries.WriteString("    <key>KITTY_BRIDGE_TUNNEL</key>\n")
		envEntries.WriteString("    <string>1</string>\n")
	}

	outLog := filepath.Join(homeDir, "Library", "Logs", "kitty-bridge.log")
	errLog := filepath.Join(homeDir, "Library", "Logs", "kitty-bridge.err.log")

	return fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>%s</string>
  <key>ProgramArguments</key>
  <array>
    <string>%s</string>
%s  </array>
  <key>EnvironmentVariables</key>
  <dict>
%s  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>%s</string>
  <key>StandardErrorPath</key>
  <string>%s</string>
</dict>
</plist>
`, LaunchdLabel, xmlEscape(execPath), arguments.String(), envEntries.String(), xmlEscape(outLog), xmlEscape(errLog))
}

// Install writes the platform user service definition and enables/starts it.
func Install(cfg Config) (string, error) {
	cfg, err := resolveConfig(cfg)
	if err != nil {
		return "", err
	}

	switch cfg.OS {
	case "linux":
		return installLinux(cfg)
	case "darwin":
		return installDarwin(cfg)
	default:
		return "", fmt.Errorf("unsupported operating system %q (supported: linux, darwin)", cfg.OS)
	}
}

func installLinux(cfg Config) (string, error) {
	envPath := EnvFilePath(cfg.ConfigDir)
	cfPath := CloudflaredConfigPath(cfg.HomeDir)
	if cfg.TailscalePort != 0 || cfg.UseSavedSetup {
		cfPath = ""
	}
	createdEnv, tunnelAuto, err := EnsureEnvFile(envPath, cfPath, cfg.OverwriteEnv)
	if err != nil {
		return "", err
	}

	unitPath := SystemdUnitPath(cfg.ConfigDir)
	if err := os.MkdirAll(filepath.Dir(unitPath), 0o755); err != nil {
		return "", fmt.Errorf("create systemd user dir: %w", err)
	}
	unitContent := RenderSystemdUnit(cfg.ExecutablePath, envPath, cfg.bridgeArgs())
	if err := os.WriteFile(unitPath, []byte(unitContent), 0o644); err != nil {
		return "", fmt.Errorf("write systemd unit %s: %w", unitPath, err)
	}

	if out, err := cfg.Run("systemctl", "--user", "daemon-reload"); err != nil {
		return "", fmt.Errorf("systemctl --user daemon-reload failed: %w (%s)", err, out)
	}
	if cfg.TailscalePort != 0 || cfg.UseSavedSetup {
		// enable --now alone leaves an already running process with old settings in place.
		for _, action := range []string{"enable", "restart"} {
			if out, err := cfg.Run("systemctl", "--user", action, SystemdUnitName); err != nil {
				return "", fmt.Errorf("systemctl --user %s %s failed: %w (%s)", action, SystemdUnitName, err, out)
			}
		}
	} else if out, err := cfg.Run("systemctl", "--user", "enable", "--now", SystemdUnitName); err != nil {
		return "", fmt.Errorf("systemctl --user enable --now %s failed: %w (%s)", SystemdUnitName, err, out)
	}

	var msg strings.Builder
	fmt.Fprintf(&msg, "Installed and started %s\n", SystemdUnitName)
	fmt.Fprintf(&msg, "  Unit: %s\n", unitPath)
	fmt.Fprintf(&msg, "  Binary: %s\n", cfg.ExecutablePath)
	if createdEnv {
		if tunnelAuto {
			fmt.Fprintf(&msg, "  Env: %s (auto-enabled KITTY_BRIDGE_TUNNEL=1 from ~/.cloudflared/config.yml)", envPath)
		} else {
			fmt.Fprintf(&msg, "  Env: %s (created)", envPath)
		}
	} else {
		fmt.Fprintf(&msg, "  Env: %s (preserved existing)", envPath)
	}
	return msg.String(), nil
}

func installDarwin(cfg Config) (string, error) {
	cfPath := CloudflaredConfigPath(cfg.HomeDir)
	hasCF := cfg.TailscalePort == 0 && !cfg.UseSavedSetup && fileExists(cfPath)

	plistPath := LaunchdPlistPath(cfg.HomeDir)
	if err := os.MkdirAll(filepath.Dir(plistPath), 0o755); err != nil {
		return "", fmt.Errorf("create LaunchAgents dir: %w", err)
	}
	if err := os.MkdirAll(filepath.Join(cfg.HomeDir, "Library", "Logs"), 0o755); err != nil {
		return "", fmt.Errorf("create Logs dir: %w", err)
	}

	plistContent := RenderLaunchdPlist(cfg.ExecutablePath, cfg.HomeDir, hasCF, cfg.bridgeArgs())
	if err := os.WriteFile(plistPath, []byte(plistContent), 0o644); err != nil {
		return "", fmt.Errorf("write launchd plist %s: %w", plistPath, err)
	}

	// Best-effort unload before loading so updates reload cleanly.
	_, _ = cfg.Run("launchctl", "unload", plistPath)
	if out, err := cfg.Run("launchctl", "load", "-w", plistPath); err != nil {
		return "", fmt.Errorf("launchctl load -w %s failed: %w (%s)", plistPath, err, out)
	}

	var msg strings.Builder
	fmt.Fprintf(&msg, "Installed and loaded %s\n", LaunchdLabel)
	fmt.Fprintf(&msg, "  Plist: %s\n", plistPath)
	fmt.Fprintf(&msg, "  Binary: %s", cfg.ExecutablePath)
	if hasCF {
		msg.WriteString("\n  Tunnel: auto-enabled KITTY_BRIDGE_TUNNEL=1 from ~/.cloudflared/config.yml")
	}
	return msg.String(), nil
}

// A foreground-only installation has no user service to manage. In particular,
// don't contact the user's service manager when operating on a separate home.
func installed(cfg Config) (bool, error) {
	var path string
	switch cfg.OS {
	case "linux":
		path = SystemdUnitPath(cfg.ConfigDir)
	case "darwin":
		path = LaunchdPlistPath(cfg.HomeDir)
	default:
		return false, fmt.Errorf("unsupported operating system %q (supported: linux, darwin)", cfg.OS)
	}
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !info.Mode().IsRegular() {
		return false, fmt.Errorf("expected a regular service file at %q", path)
	}
	return true, nil
}

type State int

const (
	NotInstalled State = iota
	Stopped
	Running
	Loaded // launchd can keep a job loaded between restarts.
	Unknown
)

// Inspect checks the user service without exposing its environment or logs.
func Inspect(cfg Config) State {
	cfg, err := resolveConfig(cfg)
	if err != nil {
		return Unknown
	}
	ok, err := installed(cfg)
	if err != nil {
		return Unknown
	}
	if !ok {
		return NotInstalled
	}
	if cfg.OS == "linux" {
		out, err := cfg.Run("systemctl", "--user", "is-active", SystemdUnitName)
		switch {
		case err == nil:
			return Running
		case out == "inactive" || out == "failed":
			return Stopped
		}
	} else {
		target := fmt.Sprintf("gui/%d/%s", os.Getuid(), LaunchdLabel)
		if _, err := cfg.Run("launchctl", "print", target); err == nil {
			return Loaded
		} else if _, err := cfg.Run("launchctl", "print", fmt.Sprintf("gui/%d", os.Getuid())); err == nil {
			return Stopped
		}
	}
	return Unknown
}

// Control only affects the installed user service. Leave autostart unchanged.
func Control(cfg Config, action string) error {
	if action != "start" && action != "stop" && action != "restart" {
		return errors.New("invalid service action")
	}
	cfg, err := resolveConfig(cfg)
	if err != nil {
		return err
	}
	if ok, err := installed(cfg); err != nil {
		return err
	} else if !ok {
		return errors.New("service is not installed")
	}
	if action == "restart" {
		return RestartIfRunning(cfg)
	}
	if cfg.OS == "linux" {
		_, err = cfg.Run("systemctl", "--user", action, SystemdUnitName)
	} else {
		domain := fmt.Sprintf("gui/%d", os.Getuid())
		if action == "start" {
			_, err = cfg.Run("launchctl", "bootstrap", domain, LaunchdPlistPath(cfg.HomeDir))
		} else {
			_, err = cfg.Run("launchctl", "bootout", domain+"/"+LaunchdLabel)
		}
	}
	return err
}

// RestartIfRunning picks up a replaced executable without rewriting a user's
// service, enabling autostart, or starting an inactive Linux service.
func RestartIfRunning(cfg Config) error {
	cfg, err := resolveConfig(cfg)
	if err != nil {
		return err
	}
	if ok, err := installed(cfg); err != nil || !ok {
		return err
	}
	if cfg.OS == "linux" {
		_, err = cfg.Run("systemctl", "--user", "try-restart", SystemdUnitName)
	} else {
		target := fmt.Sprintf("gui/%d/%s", os.Getuid(), LaunchdLabel)
		if _, err := cfg.Run("launchctl", "print", target); err != nil {
			return nil // The agent is not loaded.
		}
		_, err = cfg.Run("launchctl", "kickstart", "-k", target)
	}
	return err
}

// Uninstall disables/stops and removes the platform user service definition.
func Uninstall(cfg Config) (string, error) {
	cfg, err := resolveConfig(cfg)
	if err != nil {
		return "", err
	}
	if ok, err := installed(cfg); err != nil {
		return "", err
	} else if !ok {
		return "No kitty-bridge user service installed.", nil
	}

	switch cfg.OS {
	case "linux":
		unitPath := SystemdUnitPath(cfg.ConfigDir)
		if _, err := cfg.Run("systemctl", "--user", "disable", "--now", SystemdUnitName); err != nil {
			return "", fmt.Errorf("stop and disable %s: %w", SystemdUnitName, err)
		}
		if err := os.Remove(unitPath); err != nil && !errors.Is(err, os.ErrNotExist) {
			return "", fmt.Errorf("remove systemd unit %s: %w", unitPath, err)
		}
		if _, err := cfg.Run("systemctl", "--user", "daemon-reload"); err != nil {
			return "", fmt.Errorf("reload user services: %w", err)
		}
		return fmt.Sprintf("Uninstalled %s (%s removed; env/token files preserved)", SystemdUnitName, unitPath), nil

	case "darwin":
		plistPath := LaunchdPlistPath(cfg.HomeDir)
		if _, err := cfg.Run("launchctl", "unload", "-w", plistPath); err != nil {
			return "", fmt.Errorf("unload %s: %w", LaunchdLabel, err)
		}
		if err := os.Remove(plistPath); err != nil && !errors.Is(err, os.ErrNotExist) {
			return "", fmt.Errorf("remove launchd plist %s: %w", plistPath, err)
		}
		return fmt.Sprintf("Uninstalled %s (%s removed)", LaunchdLabel, plistPath), nil

	default:
		return "", fmt.Errorf("unsupported operating system %q (supported: linux, darwin)", cfg.OS)
	}
}

// Status reports whether the user autostart service is installed and its runtime status.
func Status(cfg Config) (string, error) {
	cfg, err := resolveConfig(cfg)
	if err != nil {
		return "", err
	}

	switch cfg.OS {
	case "linux":
		unitPath := SystemdUnitPath(cfg.ConfigDir)
		if !fileExists(unitPath) {
			return fmt.Sprintf("%s is not installed (%s not found)", SystemdUnitName, unitPath), nil
		}
		out, err := cfg.Run("systemctl", "--user", "status", SystemdUnitName, "--no-pager")
		if err != nil && out == "" {
			return "", fmt.Errorf("systemctl --user status %s failed: %w", SystemdUnitName, err)
		}
		return out, nil

	case "darwin":
		plistPath := LaunchdPlistPath(cfg.HomeDir)
		if !fileExists(plistPath) {
			return fmt.Sprintf("%s is not installed (%s not found)", LaunchdLabel, plistPath), nil
		}
		out, err := cfg.Run("launchctl", "list", LaunchdLabel)
		if err != nil && out == "" {
			return fmt.Sprintf("%s is installed at %s but not currently loaded", LaunchdLabel, plistPath), nil
		}
		return out, nil

	default:
		return "", fmt.Errorf("unsupported operating system %q (supported: linux, darwin)", cfg.OS)
	}
}
