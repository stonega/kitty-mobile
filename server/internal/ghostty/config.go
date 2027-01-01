package ghostty

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"golang.org/x/sys/unix"
)

// ConfigPaths returns Ghostty's configuration file lookup paths in load order
// (lowest to highest precedence; later files override earlier ones).
func ConfigPaths() []string {
	return configPathsForOS(runtime.GOOS)
}

func configPathsForOS(goos string) []string {
	home, err := os.UserHomeDir()
	var paths []string

	xdg := strings.TrimSpace(os.Getenv("XDG_CONFIG_HOME"))
	if xdg != "" {
		paths = append(paths,
			filepath.Join(xdg, "ghostty", "config"),
			filepath.Join(xdg, "ghostty", "config.ghostty"),
		)
	} else if err == nil && home != "" {
		paths = append(paths,
			filepath.Join(home, ".config", "ghostty", "config"),
			filepath.Join(home, ".config", "ghostty", "config.ghostty"),
		)
	}

	if goos == "darwin" && err == nil && home != "" {
		appSupport := filepath.Join(home, "Library", "Application Support", "com.mitchellh.ghostty")
		paths = append(paths,
			filepath.Join(appSupport, "config"),
			filepath.Join(appSupport, "config.ghostty"),
		)
	}
	return paths
}

// SystemAppPaths lists macOS system application bundle locations checked by
// DetectInstalled. Tests may override this slice to isolate from the host OS.
var SystemAppPaths = []string{"/Applications/Ghostty.app"}

// DetectInstalled reports whether Ghostty is installed or configured locally
// and returns the highest-precedence existing config path (if any).
func DetectInstalled() (installed bool, activeConfig string) {
	for _, p := range ConfigPaths() {
		if info, err := os.Stat(p); err == nil && info.Mode().IsRegular() {
			activeConfig = p
		}
	}
	return activeConfig != "" || AppInstalled(), activeConfig
}

// AppInstalled requires the application itself. A leftover config is useful
// during manual setup but isn't a reason to change it on upgrade.
func AppInstalled() bool {
	if _, err := exec.LookPath("ghostty"); err == nil {
		return true
	}
	if runtime.GOOS == "darwin" {
		for _, appPath := range SystemAppPaths {
			if info, err := os.Stat(appPath); err == nil && info.IsDir() {
				return true
			}
		}
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			if info, err := os.Stat(filepath.Join(home, "Applications", "Ghostty.app")); err == nil && info.IsDir() {
				return true
			}
		}
	}
	return false
}

// ConfigPlan captures the inspected state of Ghostty's configuration files and
// the safe edit needed to enable `kitty-bridge wrap`.
type ConfigPlan struct {
	TargetPath          string
	Exists              bool
	Original            []byte
	AlreadyConfigured   bool
	ExistingCommand     string
	ExistingCommandFile string
	AppleScriptDisabled bool
	ManualSetupOnly     bool // command overrides and includes need user review on upgrade
	ProposedLines       string
	NeedsConfirm        bool
	Err                 error
}

// FormatLaunchCommand formats the command string for Ghostty's AppleScript
// `surface configuration` `command` property. Unlike `config.ghostty`,
// AppleScript `surface configuration.command` does not accept the `direct:`
// prefix, so this returns `<bridgeBin> wrap` (quoting bridgeBin when it
// contains spaces or shell metacharacters).
func FormatLaunchCommand(bridgeBin string) string {
	bridgeBin = strings.TrimSpace(bridgeBin)
	if bridgeBin == "" {
		bridgeBin = "kitty-bridge"
	}
	if strings.ContainsAny(bridgeBin, " \t\"'\\$`|&;<>()*?~") {
		return fmt.Sprintf("%q wrap", bridgeBin)
	}
	return bridgeBin + " wrap"
}

// FormatWrapCommandValue formats the value for Ghostty's `command` setting in
// `config.ghostty` (without `command = `).
// When existingCommand is non-empty, it is preserved after `--`.
func FormatWrapCommandValue(bridgeBin, existingCommand string) string {
	bridgeBin = strings.TrimSpace(bridgeBin)
	if bridgeBin == "" {
		bridgeBin = "kitty-bridge"
	}
	existing := strings.TrimSpace(existingCommand)
	// Strip Ghostty's own direct:/shell: prefix if wrapping a previous command.
	existing = strings.TrimPrefix(existing, "direct:")
	existing = strings.TrimPrefix(existing, "shell:")
	existing = strings.TrimSpace(existing)

	hasSpaces := strings.ContainsAny(bridgeBin, " \t\"'\\")
	if existing == "" {
		if hasSpaces {
			return fmt.Sprintf("%q wrap", bridgeBin)
		}
		return fmt.Sprintf("direct:%s wrap", bridgeBin)
	}
	if hasSpaces {
		return fmt.Sprintf("%q wrap -- %s", bridgeBin, existing)
	}
	if !strings.ContainsAny(existing, "\"'`$|&;<>()*?~") {
		return fmt.Sprintf("direct:%s wrap -- %s", bridgeBin, existing)
	}
	return fmt.Sprintf("%s wrap -- %s", bridgeBin, existing)
}

// FormatWrapCommand formats the Ghostty `command = ...` line for kitty-bridge wrap.
// When existingCommand is non-empty, it is preserved after `--`.
func FormatWrapCommand(bridgeBin, existingCommand string) string {
	return "command = " + FormatWrapCommandValue(bridgeBin, existingCommand)
}

// splitFirstCommandToken parses the first shell-like token (supporting
// double-quoted and single-quoted paths with spaces) and returns it along
// with the remaining trimmed string.
func splitFirstCommandToken(s string) (token, rest string) {
	s = strings.TrimSpace(s)
	if s == "" {
		return "", ""
	}
	if s[0] == '"' || s[0] == '\'' {
		quote := s[0]
		var b strings.Builder
		escaped := false
		for i := 1; i < len(s); i++ {
			ch := s[i]
			if escaped {
				b.WriteByte(ch)
				escaped = false
				continue
			}
			if quote == '"' && ch == '\\' {
				escaped = true
				continue
			}
			if ch == quote {
				return b.String(), strings.TrimSpace(s[i+1:])
			}
			b.WriteByte(ch)
		}
		return b.String(), ""
	}
	idx := strings.IndexAny(s, " \t")
	if idx < 0 {
		return s, ""
	}
	return s[:idx], strings.TrimSpace(s[idx+1:])
}

func isWrapCommand(val string) bool {
	trimmed := strings.TrimSpace(val)
	trimmed = strings.TrimPrefix(trimmed, "direct:")
	trimmed = strings.TrimPrefix(trimmed, "shell:")
	bin, rest := splitFirstCommandToken(trimmed)
	if bin == "" || rest == "" {
		return false
	}
	subcmd, _ := splitFirstCommandToken(rest)
	base := filepath.Base(bin)
	return (base == "kitty-bridge" || strings.HasPrefix(base, "kitty-bridge.")) && subcmd == "wrap"
}

func (p *ConfigPlan) inspectSettings(raw, path, goos string) {
	for line := range strings.SplitSeq(raw, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		key, val, ok := strings.Cut(trimmed, "=")
		if !ok {
			continue
		}
		key = strings.TrimSpace(key)
		val = strings.TrimSpace(val)
		switch key {
		case "command":
			p.ManualSetupOnly = true
			p.ExistingCommand = val
			p.ExistingCommandFile = ""
			if val != "" {
				p.ExistingCommandFile = path
			}
		case "initial-command", "config-file":
			p.ManualSetupOnly = true
		case "macos-applescript":
			if goos == "darwin" {
				p.AppleScriptDisabled = strings.EqualFold(val, "false")
			}
		}
	}
}

// InspectConfig scans all Ghostty config files in precedence order and builds
// a safe, non-destructive ConfigPlan to configure `kitty-bridge wrap`.
func InspectConfig(bridgeBin string) ConfigPlan {
	return inspectConfigForOS(bridgeBin, runtime.GOOS)
}

func inspectConfigForOS(bridgeBin, goos string) ConfigPlan {
	paths := configPathsForOS(goos)
	var plan ConfigPlan

	for _, p := range paths {
		f, err := os.OpenFile(p, os.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				continue
			}
			plan.TargetPath = p
			plan.Err = err
			return plan
		}
		info, statErr := f.Stat()
		if statErr != nil {
			_ = f.Close()
			plan.TargetPath = p
			plan.Err = statErr
			return plan
		}
		if !info.Mode().IsRegular() {
			_ = f.Close()
			continue
		}
		data, readErr := io.ReadAll(f)
		_ = f.Close()
		if readErr != nil {
			plan.TargetPath = p
			plan.Err = readErr
			return plan
		}

		plan.TargetPath = p
		plan.Exists = true
		plan.Original = data
		plan.inspectSettings(string(data), p, goos)
	}

	if !plan.Exists {
		// Default to XDG config.ghostty when no config exists yet.
		if len(paths) >= 2 {
			plan.TargetPath = paths[1]
		} else if len(paths) == 1 {
			plan.TargetPath = paths[0]
		} else {
			plan.Err = errors.New("could not determine Ghostty config path")
			return plan
		}
	}

	if isWrapCommand(plan.ExistingCommand) {
		plan.ExistingCommand = ""
		plan.ExistingCommandFile = ""
		plan.AlreadyConfigured = true
		if plan.AppleScriptDisabled {
			plan.ProposedLines = "macos-applescript = true\n"
			plan.NeedsConfirm = true
		}
		return plan
	}

	plan.NeedsConfirm = plan.ExistingCommand != ""

	var lines strings.Builder
	lines.WriteString(FormatWrapCommand(bridgeBin, plan.ExistingCommand))
	lines.WriteByte('\n')
	if plan.AppleScriptDisabled {
		lines.WriteString("macos-applescript = true\n")
	}
	plan.ProposedLines = lines.String()
	return plan
}

// Apply writes the planned Ghostty config additions safely, creating a private
// backup at <target>.kitty-bridge.bak before modifying an existing file.
func (p ConfigPlan) Apply() (backupPath string, err error) {
	return p.apply("# Added by kitty-mobile\n")
}

const upgradeHeader = "# Added by kitty-mobile on upgrade\n"

// ApplyUpgrade never replaces a user's launch command or changes AppleScript
// permissions. Mark just this block so uninstall can undo it independently.
func (p ConfigPlan) ApplyUpgrade() (string, error) {
	if p.ManualSetupOnly || p.NeedsConfirm || p.AppleScriptDisabled || p.AlreadyConfigured {
		return "", p.Err
	}
	return p.apply(upgradeHeader)
}

func (p ConfigPlan) apply(header string) (backupPath string, err error) {
	if p.Err != nil {
		return "", p.Err
	}
	if p.ProposedLines == "" {
		return "", nil
	}
	if err := os.MkdirAll(filepath.Dir(p.TargetPath), 0o700); err != nil {
		return "", err
	}

	flags := os.O_RDWR | os.O_APPEND | unix.O_NOFOLLOW | unix.O_NONBLOCK
	if !p.Exists {
		flags |= os.O_CREATE | os.O_EXCL
	}
	f, err := os.OpenFile(p.TargetPath, flags, 0o600)
	if err != nil {
		return "", err
	}
	defer f.Close()

	if p.Exists {
		info, err := f.Stat()
		if err != nil {
			return "", err
		}
		if !info.Mode().IsRegular() {
			return "", errors.New("Ghostty config file changed")
		}
		current, err := io.ReadAll(f)
		if err != nil {
			return "", err
		}
		if !bytes.Equal(current, p.Original) {
			return "", errors.New("Ghostty config file changed since review")
		}
		backupPath = p.TargetPath + ".kitty-bridge.bak"
		// A previous backup (or symlink) must never be overwritten.
		backup, err := os.OpenFile(backupPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if errors.Is(err, os.ErrExist) {
			backup, err = os.CreateTemp(filepath.Dir(p.TargetPath), filepath.Base(backupPath)+".*")
		}
		if err != nil {
			return "", err
		}
		backupPath = backup.Name()
		_, err = backup.Write(current)
		closeErr := backup.Close()
		if err != nil {
			return "", err
		}
		if closeErr != nil {
			return "", closeErr
		}
	}

	block := header + p.ProposedLines
	if len(p.Original) > 0 && p.Original[len(p.Original)-1] != '\n' {
		block = "\n" + block
	}
	if _, err := f.WriteString(block); err != nil {
		return backupPath, err
	}
	return backupPath, f.Sync()
}

// RemoveUpgradeConfig only removes our unedited block for this installation.
// Restoring the entire backup would discard unrelated edits made since upgrade.
func RemoveUpgradeConfig(bin string) error {
	block := []byte(upgradeHeader + FormatWrapCommand(bin, "") + "\n")
	for _, path := range ConfigPaths() {
		info, err := os.Lstat(path)
		if errors.Is(err, os.ErrNotExist) || (err == nil && !info.Mode().IsRegular()) {
			continue
		}
		if err != nil {
			return err
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		at := bytes.Index(data, block)
		if at < 0 || (at > 0 && data[at-1] != '\n') {
			continue
		}
		if err := removeUpgradeBlock(path, data, at, len(block), info.Mode().Perm()); err != nil {
			return err
		}
	}
	return nil
}

func removeUpgradeBlock(path string, data []byte, at, size int, perm os.FileMode) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".kitty-bridge-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(bytes.Join([][]byte{data[:at], data[at+size:]}, nil))
	if err == nil {
		err = tmp.Chmod(perm)
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	current, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if !bytes.Equal(data, current) {
		return errors.New("Ghostty configuration changed during uninstall")
	}
	return os.Rename(tmp.Name(), path)
}
