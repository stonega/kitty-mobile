package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/api"
	"github.com/stonega/kitty-mobile/server/internal/ghostty"
	"github.com/stonega/kitty-mobile/server/internal/service"
	"github.com/stonega/kitty-mobile/server/internal/tunnel"
	"golang.org/x/sys/unix"
)

type ghosttyTmuxStatus struct {
	ghosttyConfig string
	hasGhostty    bool
	hasTmux       bool
	plan          ghostty.ConfigPlan
}

func currentBridgeBinary() string {
	exe, err := os.Executable()
	if err == nil && exe != "" {
		if resolved, rerr := filepath.EvalSymlinks(exe); rerr == nil && resolved != "" {
			return resolved
		}
		return exe
	}
	return "kitty-bridge"
}

func ghosttyConfigPaths() []string {
	return ghostty.ConfigPaths()
}

func inspectGhosttyTmux() ghosttyTmuxStatus {
	var st ghosttyTmuxStatus
	st.hasGhostty, st.ghosttyConfig = ghostty.DetectInstalled()
	st.plan = ghostty.InspectConfig(currentBridgeBinary())
	if _, err := exec.LookPath("tmux"); err == nil {
		st.hasTmux = true
	}
	return st
}

func kittyBinaryInstalled() bool {
	_, err := exec.LookPath("kitty")
	return err == nil
}

// Keep the reviewed contents in memory. Never display arbitrary kitty.conf
// lines, which may contain passwords, commands or terminal control characters.
type setupPlan struct {
	path, additions string
	original        []byte
	exists          bool
	conflict        string
	overrides       string // Proposed lines that require a second confirmation.
	ghostty         ghosttyTmuxStatus
	err             error
}

func kittyConfigPath() (string, error) {
	if path := os.Getenv("KITTY_CONF"); path != "" {
		return filepath.Abs(path)
	}
	dir := os.Getenv("KITTY_CONFIG_DIRECTORY")
	if dir == "" {
		base := os.Getenv("XDG_CONFIG_HOME")
		if base == "" {
			home, err := os.UserHomeDir()
			if err != nil {
				return "", err
			}
			base = filepath.Join(home, ".config")
		}
		dir = filepath.Join(base, "kitty")
	}
	return filepath.Abs(filepath.Join(dir, "kitty.conf"))
}

func inspectSetup(glob string) setupPlan {
	path, err := kittyConfigPath()
	p := setupPlan{path: path, ghostty: inspectGhosttyTmux(), err: err}
	if err != nil {
		return p
	}
	f, err := os.OpenFile(path, os.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	switch {
	case err == nil:
		defer f.Close()
		info, err := f.Stat()
		if err != nil {
			p.err = err
			return p
		}
		if !info.Mode().IsRegular() {
			p.err = errors.New("expected a regular kitty.conf")
			return p
		}
		p.exists = true
		p.original, p.err = io.ReadAll(f)
		if p.err != nil {
			return p
		}
	case !errors.Is(err, os.ErrNotExist):
		p.err = err
		return p
	}

	var remote, listen string
	var includes bool
	for _, line := range strings.Split(string(p.original), "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		switch fields[0] {
		case "include", "globinclude", "geninclude", "envinclude":
			includes = true
		case "allow_remote_control", "listen_on":
			if len(fields) != 2 {
				p.conflict = fields[0]
				return p
			}
			if fields[0] == "allow_remote_control" {
				remote = fields[1]
			} else {
				listen = fields[1]
			}
		}
	}
	var conflicts []string
	switch remote {
	case "yes", "socket", "socket-only":
	default:
		if remote != "" {
			conflicts = append(conflicts, "allow_remote_control")
		}
		p.additions = "allow_remote_control socket-only\n"
	}
	// Kitty adds a process ID to Unix sockets configured in kitty.conf.
	matches := func(addr string) bool {
		match, _ := filepath.Match(glob, strings.TrimPrefix(addr, "unix:")+"-12345")
		return strings.HasPrefix(addr, "unix:") && match
	}
	if !matches(listen) {
		const defaultSocket = "unix:/tmp/kitty"
		if !matches(defaultSocket) {
			p.conflict, p.additions = "listen_on", ""
			return p
		}
		if listen != "" {
			conflicts = append(conflicts, "listen_on")
		}
		p.additions += "listen_on " + defaultSocket + "\n"
	}
	if includes && p.additions != "" {
		conflicts = append(conflicts, "include")
	}
	if len(conflicts) > 0 {
		p.conflict = strings.Join(conflicts, ", ")
		p.overrides, p.additions = p.additions, ""
	}
	return p
}

// Append only the reviewed lines. An intervening edit requires another review.
// Use exclusive creation for new configs and a private backup for existing ones.
func (p setupPlan) apply() (string, error) {
	if p.additions == "" || p.err != nil || p.conflict != "" {
		return "", errors.New("no applicable changes")
	}
	if err := os.MkdirAll(filepath.Dir(p.path), 0700); err != nil {
		return "", err
	}
	flags := os.O_RDWR | os.O_APPEND | unix.O_NOFOLLOW | unix.O_NONBLOCK
	if !p.exists {
		flags |= os.O_CREATE | os.O_EXCL
	}
	f, err := os.OpenFile(p.path, flags, 0600)
	if err != nil {
		return "", err
	}
	defer f.Close()
	var backup string
	if p.exists {
		info, err := f.Stat()
		if err != nil {
			return "", err
		}
		if !info.Mode().IsRegular() {
			return "", errors.New("kitty.conf changed")
		}
		current, err := io.ReadAll(f)
		if err != nil {
			return "", err
		}
		if !bytes.Equal(current, p.original) {
			return "", errors.New("kitty.conf changed")
		}
		b, err := os.CreateTemp(filepath.Dir(p.path), filepath.Base(p.path)+".bak.*")
		if err != nil {
			return "", err
		}
		backup = b.Name()
		_, err = b.Write(current)
		if closeErr := b.Close(); err == nil {
			err = closeErr
		}
		if err != nil {
			return "", err
		}
	}
	block := "# Added by kitty-mobile\n" + p.additions
	if len(p.original) > 0 && p.original[len(p.original)-1] != '\n' {
		block = "\n" + block
	}
	if _, err := f.WriteString(block); err != nil {
		return backup, err
	}
	return backup, f.Sync()
}

func setupReport(zh bool, glob string) string {
	return setupReportForBackend(zh, glob, "auto")
}

func setupReportForBackend(zh bool, glob, backendMode string) string {
	prov, err := buildBackend(backendMode, glob)
	if err != nil {
		prov = nil
	}
	m := uiModel{zh: zh, kitty: inspectTerminalStatus(context.Background(), prov)}
	if strings.EqualFold(strings.TrimSpace(backendMode), "ghostty") {
		gt := inspectGhosttyTmux()
		body := m.t("Step 1/4 · Ghostty settings", "步骤 1/4 · Ghostty 设置") + "\n" + m.ghosttyDetails(gt.plan)
		return body + "\n" + m.t("Dry run. Nothing changed.", "仅预览，未做任何更改。")
	}
	if strings.EqualFold(strings.TrimSpace(backendMode), "tmux") {
		gt := inspectGhosttyTmux()
		lines := []string{m.t("Step 1/4 · Terminal backend (Ghostty + tmux)", "步骤 1/4 · 终端后端（Ghostty + tmux）")}
		if gt.hasGhostty && gt.ghosttyConfig != "" {
			lines = append(lines, fmt.Sprintf("  Ghostty: %q", gt.ghosttyConfig))
		}
		if gt.hasTmux {
			lines = append(lines, "  "+m.t("tmux detected and ready. Start sessions inside tmux from Ghostty.", "已检测到 tmux 并就绪。请在 Ghostty 中通过 tmux 启动会话。"))
		} else {
			lines = append(lines, "  "+m.t("tmux not found in PATH. Install tmux to use Ghostty with kitty-bridge.", "未在 PATH 中找到 tmux。请先安装 tmux 以在 Ghostty 中使用 kitty-bridge。"))
		}
		return strings.Join(lines, "\n") + "\n" + m.t("Dry run. Nothing changed.", "仅预览，未做任何更改。")
	}
	body := m.setupPanel(inspectSetup(glob))
	return body + "\n" + m.t("Dry run. Nothing changed.", "仅预览，未做任何更改。")
}

func (m *uiModel) setupPanel(p setupPlan) string {
	return m.t("Step 1/4 · Kitty settings", "步骤 1/4 · Kitty 设置") + "\n" + m.kittyDetails(p)
}

func (m *uiModel) kittyDetails(p setupPlan) string {
	t := m.t
	lines := []string{fmt.Sprintf("  %q", p.path)}
	switch {
	case p.err != nil:
		lines = append(lines, t("Could not update Kitty settings. Check the file and try again.", "无法更新 Kitty 设置，请检查文件后重试。"), m.clean(p.err.Error()))
	case p.overrides != "":
		lines = append(lines,
			t("Settings to review · ", "需要检查的设置 · ")+p.conflict,
			t("These lines override earlier values in kitty.conf and included files.", "以下设置会覆盖 kitty.conf 和引用文件中之前的同名设置。"),
			strings.TrimSpace(p.overrides))
	case p.conflict != "":
		lines = append(lines, t("Custom settings left unchanged. Review ", "已保留自定义配置，请检查 ")+p.conflict+".")
		if p.conflict == "listen_on" {
			lines = append(lines, t("Set KITTY_SOCKET_GLOB to match your Unix socket.", "请用 KITTY_SOCKET_GLOB 指定与你的 Unix 套接字匹配的路径。"))
		}
	case p.additions != "":
		lines = append(lines, t("Allow the bridge to control Kitty through a local socket?", "允许桥接通过本机套接字控制 Kitty 吗？"))
		if p.exists {
			lines = append(lines, t("A private backup will be created before adding these lines.", "添加以下设置前会先创建私有备份。"))
		}
		lines = append(lines, strings.TrimSpace(p.additions))
	default:
		lines = append(lines, t("Kitty settings ready.", "Kitty 设置已就绪。"))
		if m.kitty.windows == 0 {
			lines = append(lines, t("Restart Kitty so the updated settings take effect.", "请重启 Kitty 使设置生效。"))
		}
	}
	if p.ghostty.hasGhostty {
		if p.ghostty.plan.AlreadyConfigured && !p.ghostty.plan.AppleScriptDisabled {
			lines = append(lines, t("Ghostty detected and configured (native wrap ready).", "已检测到 Ghostty 且原生包装已就绪。"))
		} else if p.ghostty.hasTmux {
			lines = append(lines, t("Ghostty detected: you can configure native Ghostty wrap (no tmux needed) or use tmux.", "已检测到 Ghostty：可配置原生 Ghostty 包装（无需 tmux）或继续使用 tmux。"))
		} else {
			lines = append(lines, t("Ghostty detected: you can configure native Ghostty wrap without Kitty or tmux.", "已检测到 Ghostty：可配置原生 Ghostty 包装，无需 Kitty 或 tmux。"))
		}
	} else if p.ghostty.hasTmux {
		lines = append(lines, t("tmux detected: sessions inside tmux are supported automatically.", "已检测到 tmux：自动支持 tmux 中的终端会话。"))
	}
	return strings.Join(lines, "\n")
}

func (m *uiModel) ghosttyDetails(p ghostty.ConfigPlan) string {
	t := m.t
	lines := []string{fmt.Sprintf("  %q", p.TargetPath)}
	switch {
	case p.Err != nil:
		lines = append(lines, t("Could not inspect Ghostty settings. Check the file and try again.", "无法检查 Ghostty 设置，请检查文件后重试。"), m.clean(p.Err.Error()))
	case p.AlreadyConfigured && !p.AppleScriptDisabled:
		lines = append(lines, t("Ghostty settings ready (`kitty-bridge wrap` configured).", "Ghostty 设置已就绪（已配置 `kitty-bridge wrap`）。"))
		if m.kitty.ghosttyWindows == 0 {
			lines = append(lines, t("Restart Ghostty (or open a new tab/window) so the bridge can detect sessions.", "请重启 Ghostty（或新建标签页/窗口），以便桥接检测到会话。"))
		}
	default:
		if p.ExistingCommand != "" {
			lines = append(lines,
				t("Existing Ghostty `command` detected — it will be preserved via `kitty-bridge wrap -- ...`:", "检测到已有 Ghostty `command` 配置，将通过 `kitty-bridge wrap -- ...` 保留原命令："),
				"  "+m.clean(p.ExistingCommand))
		} else {
			lines = append(lines, t("Configure Ghostty to launch shells through `kitty-bridge wrap` (native, no tmux needed)?", "是否配置 Ghostty 通过 `kitty-bridge wrap` 启动终端（原生支持，无需 tmux）？"))
		}
		if p.AppleScriptDisabled {
			lines = append(lines, t("Warning: `macos-applescript = false` was found; `macos-applescript = true` will be appended for tab/split control.", "提示：检测到 `macos-applescript = false`，将追加 `macos-applescript = true` 以支持标签页与分屏控制。"))
		}
		if p.Exists {
			lines = append(lines, t("A private backup (<file>.kitty-bridge.bak) will be created before updating.", "修改前会先创建私有备份（<file>.kitty-bridge.bak）。"))
		}
		if p.ProposedLines != "" {
			lines = append(lines, strings.TrimSpace(p.ProposedLines))
		}
	}
	return strings.Join(lines, "\n")
}

// setupWizard drives the dedicated 4-step Setup UI cleanly without mixing
// into the View UI.
type setupWizard struct {
	*uiModel
	backendMode      string
	plan             connectionPlan
	tunnelEdit       *tunnel.NamedRouteEdit
	connectionCursor int
	action           uiAction
	notice           string
	input            *bufio.Scanner
	tty              *os.File
	out              io.Writer
}

func (w *setupWizard) ask(prompt string) string {
	fmt.Fprint(w.out, prompt, "  › ")
	if !w.input.Scan() {
		return "quit"
	}
	return strings.ToLower(strings.TrimSpace(w.input.Text()))
}

func (w *setupWizard) milestone(step int, text string) {
	if w.action == actionEditConnections {
		fmt.Fprintln(w.out, text)
		return
	}
	prefix := fmt.Sprintf("✓ Step %d/4 · ", step)
	if w.zh {
		prefix = fmt.Sprintf("✓ 步骤 %d/4 · ", step)
	}
	if w.tty != nil && os.Getenv("NO_COLOR") == "" {
		fmt.Fprintln(w.out, accent.Render(prefix)+text)
		return
	}
	fmt.Fprintln(w.out, prefix+text)
}

func (w *setupWizard) stepGhostty() bool {
	t := w.t
	for {
		plan := ghostty.InspectConfig(currentBridgeBinary())
		if plan.Err == nil && plan.AlreadyConfigured && !plan.AppleScriptDisabled {
			w.milestone(1, t("Ghostty settings ready", "Ghostty 设置已就绪")+fmt.Sprintf(" (%q)", plan.TargetPath))
			if w.kitty.ghosttyWindows == 0 {
				fmt.Fprintln(w.out, "  "+t("Restart Ghostty (or open a new tab) so the bridge can detect your windows.", "请重启 Ghostty（或打开新标签页），以便桥接检测到窗口。"))
			}
			return true
		}
		switch w.runPrompt(&setupPrompt{menu: ghosttyMenu, ghostty: plan}) {
		case "quit":
			return false
		case "lang":
			w.zh = !w.zh
		case "allow":
			if plan.NeedsConfirm {
				if w.runPrompt(&setupPrompt{menu: confirmGhosttyMenu, ghostty: plan}) != "allow" {
					return false
				}
			}
			backup, err := plan.Apply()
			if backup != "" {
				fmt.Fprintf(w.out, t("Backup  %q\n", "备份  %q\n"), backup)
			}
			if err != nil {
				fmt.Fprintln(w.out, w.clean(err.Error()))
				continue
			}
			w.milestone(1, t("Ghostty settings updated. Restart Ghostty to apply changes.", "Ghostty 设置已更新。请重启 Ghostty 使配置生效。"))
			return true
		}
	}
}

// Step 1 of 4: Review and update terminal backend settings (Kitty, Ghostty, and/or tmux).
func (w *setupWizard) stepKitty() bool {
	t := w.t
	mode := strings.ToLower(strings.TrimSpace(w.backendMode))
	if mode == "ghostty" {
		return w.stepGhostty()
	}
	if mode == "tmux" {
		gt := inspectGhosttyTmux()
		if gt.hasTmux {
			if gt.hasGhostty {
				w.milestone(1, t("Ghostty + tmux ready", "Ghostty + tmux 已就绪"))
			} else {
				w.milestone(1, t("tmux backend ready", "tmux 后端已就绪"))
			}
			if w.kitty.tmuxWindows == 0 {
				fmt.Fprintln(w.out, "  "+t("Run `tmux` inside Ghostty so the bridge can detect your panes.", "请在 Ghostty 中运行 `tmux`，以便桥接检测到会话。"))
			}
			return true
		}
		fmt.Fprintln(w.out, t("tmux not found in PATH. Install tmux (e.g. `brew install tmux`) and run setup again.", "未在 PATH 中找到 tmux。请先安装 tmux（如 `brew install tmux`）后重试。"))
		return false
	}

	for {
		plan := inspectSetup(w.base.SocketGlob)
		if plan.err == nil && plan.conflict == "" && plan.additions == "" {
			w.milestone(1, t("Kitty settings ready", "Kitty 设置已就绪")+fmt.Sprintf(" (%q)", plan.path))
			if plan.ghostty.hasGhostty && plan.ghostty.plan.AlreadyConfigured {
				fmt.Fprintln(w.out, "  "+t("Ghostty native wrap also detected and enabled.", "同时检测到原生 Ghostty 包装并已启用。"))
			} else if plan.ghostty.hasGhostty && plan.ghostty.hasTmux {
				fmt.Fprintln(w.out, "  "+t("Ghostty + tmux also detected and enabled.", "同时检测到 Ghostty + tmux 并已启用。"))
			}
			if w.kitty.windows == 0 {
				fmt.Fprintln(w.out, "  "+t("Restart Kitty so the bridge can detect your windows.", "请重启 Kitty，以便桥接检测到窗口。"))
			}
			return true
		}
		if mode != "kitty" && !plan.exists && !kittyBinaryInstalled() && plan.ghostty.hasGhostty {
			if plan.ghostty.plan.AlreadyConfigured && !plan.ghostty.plan.AppleScriptDisabled {
				w.milestone(1, t("Ghostty settings ready", "Ghostty 设置已就绪")+fmt.Sprintf(" (%q)", plan.ghostty.plan.TargetPath))
				if w.kitty.ghosttyWindows == 0 {
					fmt.Fprintln(w.out, "  "+t("Restart Ghostty (or open a new tab) so the bridge can detect your windows.", "请重启 Ghostty（或打开新标签页），以便桥接检测到窗口。"))
				}
				return true
			}
			if plan.ghostty.hasTmux {
				w.milestone(1, t("Ghostty + tmux ready", "Ghostty + tmux 已就绪"))
				if w.kitty.tmuxWindows == 0 {
					fmt.Fprintln(w.out, "  "+t("Run `tmux` inside Ghostty, or run `kitty-bridge setup -backend ghostty` for native Ghostty without tmux.", "请在 Ghostty 中运行 `tmux`，或运行 `kitty-bridge setup -backend ghostty` 启用原生 Ghostty 支持。"))
				}
				return true
			}
		}
		switch w.runPrompt(&setupPrompt{menu: kittyMenu, kitty: plan}) {
		case "quit":
			return false
		case "lang":
			w.zh = !w.zh
		case "setup-ghostty":
			return w.stepGhostty()
		case "skip-kitty":
			if plan.ghostty.hasGhostty {
				w.milestone(1, t("Using Ghostty + tmux (Kitty skipped)", "使用 Ghostty + tmux（已跳过 Kitty 配置）"))
			} else {
				w.milestone(1, t("Using tmux backend (Kitty skipped)", "使用 tmux 后端（已跳过 Kitty 配置）"))
			}
			return true
		case "allow":
			if plan.overrides != "" {
				if w.runPrompt(&setupPrompt{menu: confirmKittyMenu, kitty: plan}) != "allow" {
					return false
				}
				// Apply only the previewed lines against the same snapshot.
				plan.additions, plan.conflict = plan.overrides, ""
			}
			backup, err := plan.apply()
			if backup != "" {
				fmt.Fprintf(w.out, t("Backup  %q\n", "备份  %q\n"), backup)
			}
			if err != nil {
				fmt.Fprintln(w.out, w.clean(err.Error()))
				continue
			}
			w.milestone(1, t("Kitty settings updated. Restart Kitty to apply changes.", "Kitty 设置已更新。请重启 Kitty 使配置生效。"))
			return true
		}
	}
}

func (w *setupWizard) check() {
	w.uiModel.check()
	if edit := w.tunnelEdit; edit != nil && edit.Port == w.port {
		w.named = edit.After
		w.namedRunning = false
	}
}

func (w *setupWizard) changePort() bool {
	t := w.t
	p := &setupPrompt{menu: portMenu, portValue: w.port}
	raw := w.runPrompt(p)
	if raw == "" || raw == "back" || raw == "quit" {
		return false
	}
	if n, err := strconv.ParseUint(raw, 10, 16); err == nil && n != 0 {
		w.port = strconv.Itoa(int(n))
		w.notice = t("Port updated to ", "端口已更新为 ") + w.port
		if w.tty == nil {
			fmt.Fprintln(w.out, t("Port ", "端口 ")+w.port)
		}
		return true
	} else if w.tty == nil {
		fmt.Fprintln(w.out, t("Invalid port.", "端口无效。"))
	}
	return false
}

// Step 2 of 4: Configure connections (↑/↓ choose to edit, Space to toggle).
func (w *setupWizard) stepConnections() bool {
	t := w.t
	for {
		previous := w.plan[lan].Port
		w.plan.ensureLAN(routesForToken(existingToken(w.base.Token)))
		if previous != "" && previous != w.plan[lan].Port {
			msg := t("Named Tunnel needs that port. LAN will use port ", "命名隧道需要该端口。局域网将使用端口 ") + w.plan[lan].Port
			w.notice = msg
			if w.tty == nil {
				fmt.Fprintln(w.out, msg)
			}
		}
		w.port = "8787"
		if entry, ok := w.plan[namedTunnel]; ok {
			w.port = entry.Port
		}
		w.check()
		if entry, ok := w.plan[tailnet]; ok && entry.Port != "" && entry.Port != w.port {
			w.tsStatus = tunnel.InspectTailscale(entry.Port)
			w.hasTS = w.tsStatus.Installed
		}
		p := &setupPrompt{menu: connectionMenu, notice: w.notice}
		w.notice = ""
		answer := w.runPrompt(p)
		switch answer {
		case "quit":
			return false
		case "lang":
			w.zh = !w.zh
			continue
		case "next":
			return true
		case "enable":
			w.mode = setupConnectionOrder[w.connectionCursor]
		case "lan":
			w.mode = lan
		case "tailscale":
			w.mode = tailnet
		case "named":
			w.mode = namedTunnel
		case "quick":
			w.mode = quickTunnel
		default:
			continue
		}
		w.port = "8787"
		if entry, ok := w.plan[w.mode]; ok && entry.Port != "" {
			w.port = entry.Port
		}
		if answer == "enable" {
			if !w.enableConnection(false) {
				return false
			}
		} else if !w.editConnection() {
			return false
		}
	}
}

func (w *setupWizard) editConnection() bool {
	t := w.t
	for {
		w.check()
		p := &setupPrompt{menu: editMenu, notice: w.notice}
		w.notice = ""
		switch w.runPrompt(p) {
		case "quit":
			return false
		case "back":
			return true
		case "port":
			if !w.changePort() || !w.plan.enabled(w.mode) {
				continue
			}
			entry := w.plan[w.mode]
			entry.Port = w.port
			if w.mode == namedTunnel {
				w.check()
				if w.named.Name == "" {
					// A port with no matching ingress cannot replace a working choice.
					w.notice = t("No route on this port. Choose Set up again to update the tunnel.", "此端口没有匹配的转发规则。选择「重新配置」更新隧道。")
					continue
				}
				if w.tunnelEdit != nil && entry.Port != w.tunnelEdit.Port {
					w.tunnelEdit = nil
				}
				entry.Named = w.named
			}
			w.plan[w.mode] = entry
		case "disable":
			entry := w.plan[w.mode]
			entry.Mode = w.mode
			if entry.Port == "" {
				entry.Port = w.port
			}
			entry.Disabled = true
			w.plan[w.mode] = entry
			msg := t("Disabled ", "已停用 ") + w.title(w.mode)
			w.notice = msg
			if w.tty == nil {
				fmt.Fprintln(w.out, msg)
			}
			return true
		case "enable":
			return w.enableConnection(false)
		case "reconfigure":
			return w.enableConnection(true)
		}
	}
}

func (w *setupWizard) enableConnection(reconfigure bool) bool {
	if w.mode == tailnet || w.mode == namedTunnel || (w.mode == quickTunnel && !w.hasCF) {
		switch w.configureProvider(reconfigure) {
		case "back":
			return true
		case "quit":
			return false
		}
	}
	c := setupChoice{Mode: w.mode, Port: w.port}
	if w.mode == namedTunnel {
		c.Named = w.named
		if w.tunnelEdit != nil && w.tunnelEdit.After != c.Named {
			w.tunnelEdit = nil
		}
	}
	w.plan[w.mode] = c
	msg := w.t("Enabled ", "已启用 ") + w.describeChoice(c)
	w.notice = msg
	if w.tty == nil {
		fmt.Fprintln(w.out, msg)
	}
	return true
}

func (w *setupWizard) describeChoice(c setupChoice) string {
	t := w.t
	label := w.title(c.Mode)
	switch c.Mode {
	case namedTunnel:
		label += " · https://" + w.clean(c.Named.Hostname) + t(" · All public routes start", " · 启动所有公网转发规则")
	case quickTunnel:
		return label + t(" · Public until stopped", " · 停止前一直对公网开放")
	case lan:
		label = t("LAN · Trusted networks only · HTTP on all interfaces", "局域网 · 仅限可信网络 · HTTP 监听所有网络接口")
	}
	return label + t(" · Port ", " · 端口 ") + w.clean(c.Port)
}

func (w *setupWizard) matchingRoute() (liveRoute, bool) {
	for _, r := range routesForToken(existingToken(w.base.Token)) {
		if (w.mode == lan && r.mode == lan && strings.HasSuffix(r.listener, ":"+w.port)) ||
			(w.mode == quickTunnel && r.mode == quickTunnel) ||
			(w.mode == namedTunnel && w.namedRunning && r.url == "https://"+w.named.Hostname) ||
			(w.mode == tailnet && r.mode == tailnet && r.servePort() == w.port) {
			return r, true
		}
	}
	return liveRoute{}, false
}

type reviewEntry struct {
	state, label string
	running      bool
}

func (w *setupWizard) buildReview() (setupMenu, []reviewEntry) {
	choices := w.plan.ordered(false)
	if len(choices) == 0 {
		return disableMenu, nil
	}
	slices.SortStableFunc(choices, func(a, b setupChoice) int {
		return phonePriority(a.Mode) - phonePriority(b.Mode)
	})
	allForeground := true
	entries := make([]reviewEntry, 0, len(choices))
	for _, choice := range choices {
		w.mode, w.port = choice.Mode, choice.Port
		w.check()
		r, ok := w.matchingRoute()
		running := ok && r.url != ""
		state := w.t("[to start]", "[待启动]")
		if running {
			state = w.t("[running] ", "[运行中]")
		}
		entries = append(entries, reviewEntry{
			state:   state,
			label:   w.describeChoice(choice),
			running: running,
		})
		if !ok || r.background {
			allForeground = false
		}
	}
	for _, r := range routesForToken(existingToken(w.base.Token)) {
		if r.background {
			return restartMenu, entries
		}
	}
	if allForeground {
		return pairMenu, entries
	}
	return startMenu, entries
}

func (w *setupWizard) connectionsSummary() string {
	choices := w.plan.ordered(false)
	if len(choices) == 0 {
		return w.t("None enabled", "未启用连接")
	}
	slices.SortStableFunc(choices, func(a, b setupChoice) int {
		return phonePriority(a.Mode) - phonePriority(b.Mode)
	})
	parts := make([]string, 0, len(choices))
	for _, c := range choices {
		label, _ := w.shortLabel(c.Mode)
		if c.Mode == quickTunnel {
			parts = append(parts, label)
		} else {
			parts = append(parts, fmt.Sprintf("%s (%s)", label, w.clean(c.Port)))
		}
	}
	return strings.Join(parts, ", ")
}

func (w *setupWizard) applyPlan(menu setupMenu, start bool) error {
	t := w.t
	token, err := loadOrCreateToken(w.base.Token)
	if err != nil {
		return err
	}
	if token != existingToken(w.base.Token) {
		return errors.New(t("Could not save the pairing token.", "无法保存配对令牌。"))
	}
	unlock, err := lockControl(token)
	if err != nil {
		return err
	}
	defer unlock()
	if err := w.applyTunnelEdit(); err != nil {
		return err
	}
	if err := saveConnections(token, w.plan.ordered(true)); err != nil {
		return err
	}
	if menu == disableMenu {
		if start {
			if svcState := service.Inspect(service.Config{}); svcState == service.Running || svcState == service.Loaded {
				if err := service.Control(service.Config{}, stopCommand); err != nil {
					return err
				}
			}
			if err := stopSetupBridges(token); err != nil {
				return err
			}
			fmt.Fprintln(w.out, t("Settings saved. Background bridge stopped.", "配置已保存。后台桥接已停止。"))
		} else {
			fmt.Fprintln(w.out, t("Settings saved. Use kitty-bridge stop to stop running connections.", "配置已保存。运行 kitty-bridge stop 可停止当前连接。"))
		}
		return nil
	}
	if !start {
		fmt.Fprintln(w.out, t("Settings saved. No new bridge was started.", "配置已保存。未启动新的桥接。"))
		if menu == restartMenu {
			fmt.Fprintln(w.out, t("Existing connections are unchanged. Run kitty-bridge restart to apply the settings.", "当前连接保持不变。运行 kitty-bridge restart 应用保存的配置。"))
		} else {
			fmt.Fprintln(w.out, t("Run kitty-bridge start when ready, then kitty-bridge to pair.", "需要时运行 kitty-bridge start，再运行 kitty-bridge 扫码配对。"))
		}
		return nil
	}
	if menu == restartMenu {
		fmt.Fprintln(w.out, t("Restarting the background bridge…", "正在重启后台桥接…"))
	} else {
		fmt.Fprintln(w.out, t("Starting the background bridge…", "正在启动后台桥接…"))
	}
	if canManageUserService() {
		// Hand off to the user autostart service (systemd/launchd) so all enabled
		// connections survive reboots and stay managed together.
		_ = stopSetupBridges(token)
		if tryInstallSavedService() {
			waitForRoutes(token, 4*time.Second)
			fmt.Fprintln(w.out, t("Background bridge ready (autostart enabled). You can close this terminal.", "后台桥接已就绪（已开启开机自启），可以关闭此终端。"))
			return nil
		}
	}
	var pending []setupChoice
	for _, c := range w.plan.ordered(false) {
		w.mode, w.port = c.Mode, c.Port
		w.check()
		// Never take over a foreground process. It already contributes
		// its address to the signed list while it remains alive.
		if r, ok := w.matchingRoute(); ok && (!r.background || menu != restartMenu) {
			continue
		}
		pending = append(pending, c)
	}
	m := uiModel{base: w.base, zh: w.zh}
	m.base.Token = token
	if err := m.launchConnections(pending, menu == restartMenu, w.out); err != nil {
		return err
	}
	fmt.Fprintln(w.out, t("Background bridge ready. You can close this terminal.", "后台桥接已就绪，可以关闭此终端。"))
	return nil
}

func runSetup(base api.Config, in io.Reader, out io.Writer, zh bool) error {
	return runSetupFlowWithBackend(base, "auto", in, out, &zh, actionNone)
}

func runSetupWithBackend(base api.Config, backendMode string, in io.Reader, out io.Writer, zh bool) error {
	return runSetupFlowWithBackend(base, backendMode, in, out, &zh, actionNone)
}

func runSetupFlow(base api.Config, in io.Reader, out io.Writer, zh *bool, action uiAction) error {
	return runSetupFlowWithBackend(base, "auto", in, out, zh, action)
}

func runSetupFlowWithBackend(base api.Config, backendMode string, in io.Reader, out io.Writer, zh *bool, action uiAction) error {
	tty, _ := in.(*os.File)
	w := setupWizard{
		uiModel:     &uiModel{base: base, port: "8787", zh: *zh},
		backendMode: backendMode,
		action:      action,
		input:       bufio.NewScanner(in),
		tty:         tty,
		out:         out,
	}
	defer func() { *zh = w.zh }()
	t := w.t
	if action != actionEditConnections {
		w.kitty = inspectTerminalStatus(context.Background(), w.statusProvider())

		// Step 1/4: Terminal configuration
		if !w.stepKitty() {
			fmt.Fprintln(out, t("Setup cancelled.", "已取消设置。"))
			return w.input.Err()
		}
	}

	token := existingToken(base.Token)
	active, err := runningChoices(token)
	if err != nil {
		fmt.Fprintln(out, w.clean(err.Error()))
	}
	saved, err := savedConnections(token)
	if err != nil {
		fmt.Fprintln(out, w.clean(err.Error()))
	}
	w.plan = mergeConnections(active, saved)

	// Step 2/4 (Connections) <-> Step 3/4 (Review & Apply)
	for {
		if !w.stepConnections() {
			fmt.Fprintln(out, t("Setup cancelled.", "已取消设置。"))
			return w.input.Err()
		}

		menu, entries := w.buildReview()
		answer := w.runPrompt(&setupPrompt{menu: menu, review: entries})
		switch answer {
		case "back":
			continue
		case "quit":
			fmt.Fprintln(out, t("Setup cancelled.", "已取消设置。"))
			return w.input.Err()
		case "save":
			w.milestone(2, t("Connections: ", "已选连接：")+w.connectionsSummary())
			if err := w.applyPlan(menu, false); err != nil {
				fmt.Fprintln(out, w.clean(err.Error()))
				continue
			}
			w.milestone(4, t("Setup complete.", "设置完成。"))
			return nil
		case "apply":
			w.milestone(2, t("Connections: ", "已选连接：")+w.connectionsSummary())
			if menu == disableMenu {
				if err := w.applyPlan(menu, true); err != nil {
					fmt.Fprintln(out, w.clean(err.Error()))
					continue
				}
				w.milestone(4, t("Setup complete.", "设置完成。"))
				return nil
			}
			if menu != pairMenu {
				if err := w.applyPlan(menu, true); err != nil {
					fmt.Fprintln(out, w.clean(err.Error()))
					continue
				}
			} else {
				// Foreground bridge already satisfies all enabled connections: save settings only.
				if err := w.applyPlan(menu, false); err != nil {
					fmt.Fprintln(out, w.clean(err.Error()))
					continue
				}
			}
			if w.action != actionNone {
				w.milestone(4, t("Setup complete.", "设置完成。"))
				return nil
			}
			if w.tty == nil {
				w.milestone(4, t("Setup complete.", "设置完成。"))
			}
			return w.stepDonePairing()
		}
	}
}
