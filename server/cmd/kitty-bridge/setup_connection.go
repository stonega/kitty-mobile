package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	tea "charm.land/bubbletea/v2"
	lg "charm.land/lipgloss/v2"
	"github.com/stonega/kitty-mobile/server/internal/ghostty"
	"github.com/stonega/kitty-mobile/server/internal/tunnel"
	"golang.org/x/term"
)

type setupMenu int

const (
	tailscaleDownloadURL = "https://tailscale.com/download"
	tailscaleAdminDNSURL = "https://login.tailscale.com/admin/dns"
)

// Display order in Setup UI matches phone priority order (LAN first, then remote).
var setupConnectionOrder = []connection{lan, tailnet, namedTunnel, quickTunnel}

func connectionKey(mode connection) string {
	switch mode {
	case lan:
		return "lan"
	case tailnet:
		return "tailscale"
	case namedTunnel:
		return "named"
	case quickTunnel:
		return "quick"
	default:
		return "lan"
	}
}

func hyperlink(url string, color bool) string {
	if !color {
		return url
	}
	return accent.Underline(true).Hyperlink(url).Render(url)
}

func tailscaleInstallLink(color bool) string {
	return hyperlink(tailscaleDownloadURL, color)
}

const (
	connectionMenu setupMenu = iota
	startMenu
	restartMenu
	pairMenu
	providerMenu
	tailscaleInstallMenu
	tailscaleMenu
	tailscalePortMenu
	headscaleServerMenu
	cloudflareInstallMenu
	cloudflareLoginMenu
	cloudflareTunnelMenu
	hostnameMenu
	confirmTunnelConfigMenu
	confirmOverwriteDNSMenu
	editMenu
	portMenu
	disableMenu
	kittyMenu
	confirmKittyMenu
	ghosttyMenu
	confirmGhosttyMenu
)

type setupOption struct {
	section           string
	key, name, detail string
	color             lg.Style
	danger            bool
}

type setupPrompt struct {
	ui              *uiModel
	plan            connectionPlan
	kitty           setupPlan
	ghostty         ghostty.ConfigPlan
	review          []reviewEntry
	providerInfo    []string
	cfTunnels       []tunnel.CloudflaredTunnel
	cfHasCert       bool
	cfTunnelName    string
	cfCurrent       tunnel.NamedRoute
	cfShared        bool
	connectionsOnly bool
	tsSuggestedPort string
	configPreview   string
	notice          string
	menu            setupMenu
	width           int
	color           bool
	selected        int
	answer          string
	portValue       string
	portErr         string
	hostnameValue   string
	hostnameErr     string
	serverValue     string
	serverErr       string
	done            bool
}

func (w *setupWizard) prompt(menu setupMenu) string {
	return w.runPrompt(&setupPrompt{menu: menu})
}

func (w *setupWizard) runPrompt(p *setupPrompt) string {
	p.ui, p.plan, p.width = w.uiModel, w.plan, 80
	p.connectionsOnly = w.action == actionEditConnections
	if p.menu == connectionMenu {
		p.selected = w.connectionCursor
		w.connectionCursor = 0
	}
	if w.tty == nil || !term.IsTerminal(int(w.tty.Fd())) {
		fmt.Fprintln(w.out)
		fmt.Fprintln(w.out, p.View().Content)
		if p.menu == portMenu {
			raw := w.ask(p.ui.t("Port (1–65535)", "端口 (1–65535)"))
			return raw
		}
		if p.menu == hostnameMenu {
			raw := w.ask(fmt.Sprintf(p.ui.t("Public hostname (e.g. %s)", "公网域名（如 %s）"), p.hostnameExample()))
			if raw == "" {
				return p.hostnameValue
			}
			return raw
		}
		if p.menu == headscaleServerMenu {
			raw := w.ask(p.ui.t("Headscale server URL (e.g. https://hs.example.com)", "自建 Headscale 服务器地址（如 https://hs.example.com）"))
			return raw
		}
		_, options := p.options()
		for {
			key := w.ask("")
			if key == "" && p.menu != kittyMenu && p.menu != ghosttyMenu {
				return options[p.selected].key
			}
			if key == "q" || key == "quit" {
				return "quit"
			}
			if key == "l" || key == "lang" {
				if p.menu == kittyMenu || p.menu == ghosttyMenu || p.menu == connectionMenu {
					return "lang"
				}
			}
			if key == "b" || key == "back" {
				for _, opt := range options {
					if opt.key == "back" {
						return "back"
					}
				}
			}
			// Support 1-based numeric choice in non-TTY fallback (scripts/tests).
			if idx, err := strconv.Atoi(key); err == nil && idx >= 1 && idx <= len(options) {
				return options[idx-1].key
			}
			for _, opt := range options {
				if key == opt.key {
					return opt.key
				}
			}
		}
	}
	p.color = os.Getenv("NO_COLOR") == ""
	if width, _, err := term.GetSize(int(w.tty.Fd())); err == nil && width > 0 {
		p.width = width
	}
	if _, err := tea.NewProgram(p, tea.WithInput(w.tty), tea.WithOutput(w.out)).Run(); err != nil {
		fmt.Fprintln(w.out, w.clean(err.Error()))
		return "quit"
	}
	if p.answer == "" {
		return "quit"
	}
	if p.menu == connectionMenu && p.selected < len(setupConnectionOrder) {
		w.connectionCursor = p.selected
	}
	return p.answer
}

func (p *setupPrompt) hostnameExample() string {
	if name := strings.ToLower(strings.TrimSpace(p.cfTunnelName)); name != "" {
		candidate := name + ".example.com"
		if tunnel.ValidHostname(candidate) {
			return candidate
		}
	}
	return "kitty.example.com"
}

func (p *setupPrompt) Init() tea.Cmd { return nil }

func (p *setupPrompt) finish(answer string) (tea.Model, tea.Cmd) {
	p.answer = answer
	p.done = true
	return p, tea.Quit
}

func (p *setupPrompt) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		p.width = msg.Width
	case tea.KeyPressMsg:
		if p.menu == portMenu {
			return p.updatePort(msg)
		}
		if p.menu == hostnameMenu {
			return p.updateHostname(msg)
		}
		if p.menu == headscaleServerMenu {
			return p.updateServerURL(msg)
		}
		key := strings.ToLower(msg.String())
		_, options := p.options()
		if len(options) == 0 {
			return p.finish("quit")
		}
		if p.selected >= len(options) {
			p.selected = len(options) - 1
		}
		switch key {
		case "up", "k":
			p.selected = (p.selected + len(options) - 1) % len(options)
		case "down", "j":
			p.selected = (p.selected + 1) % len(options)
		case "space", " ":
			if p.menu == connectionMenu && p.selected < len(setupConnectionOrder) {
				return p, p.toggleConnection(setupConnectionOrder[p.selected])
			}
		case "enter", "ctrl+j":
			chosen := options[p.selected].key
			if chosen == "lang" {
				p.ui.zh = !p.ui.zh
				return p, nil
			}
			return p.finish(chosen)
		case "esc":
			for _, opt := range options {
				if opt.key == "back" {
					return p.finish("back")
				}
			}
			return p.finish("quit")
		case "ctrl+c", "ctrl+d":
			return p.finish("quit")
		}
	}
	return p, nil
}

func (p *setupPrompt) updatePort(msg tea.KeyPressMsg) (tea.Model, tea.Cmd) {
	key := strings.ToLower(msg.String())
	switch key {
	case "esc":
		return p.finish("back")
	case "ctrl+c", "ctrl+d":
		return p.finish("quit")
	case "backspace":
		if len(p.portValue) > 0 {
			p.portValue = p.portValue[:len(p.portValue)-1]
			p.portErr = ""
		}
	case "enter", "ctrl+j":
		raw := strings.TrimSpace(p.portValue)
		if raw == "" {
			return p.finish("back")
		}
		if n, err := strconv.ParseUint(raw, 10, 16); err == nil && n != 0 {
			return p.finish(strconv.Itoa(int(n)))
		}
		p.portErr = p.ui.t("Enter a port number between 1 and 65535.", "请输入 1 到 65535 之间的端口号。")
	default:
		for _, r := range msg.Text {
			if r >= '0' && r <= '9' && len(p.portValue) < 5 {
				p.portValue += string(r)
				p.portErr = ""
			}
		}
	}
	return p, nil
}

func (p *setupPrompt) updateHostname(msg tea.KeyPressMsg) (tea.Model, tea.Cmd) {
	key := strings.ToLower(msg.String())
	switch key {
	case "esc":
		return p.finish("back")
	case "ctrl+c", "ctrl+d":
		return p.finish("quit")
	case "ctrl+u":
		p.hostnameValue, p.hostnameErr = "", ""
	case "backspace":
		if len(p.hostnameValue) > 0 {
			p.hostnameValue = p.hostnameValue[:len(p.hostnameValue)-1]
			p.hostnameErr = ""
		}
	case "enter", "ctrl+j":
		host := strings.ToLower(strings.TrimSpace(p.hostnameValue))
		if host == "" {
			return p.finish("back")
		}
		if tunnel.ValidHostname(host) {
			return p.finish(host)
		}
		p.hostnameErr = fmt.Sprintf(p.ui.t("Enter a valid hostname (e.g. %s) without https:// or paths.", "请输入有效域名（如 %s），不要包含 https:// 或路径。"), p.hostnameExample())
	default:
		for _, r := range msg.Text {
			if ((r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '-') && len(p.hostnameValue) < 253 {
				p.hostnameValue += strings.ToLower(string(r))
				p.hostnameErr = ""
			}
		}
	}
	return p, nil
}

func (p *setupPrompt) updateServerURL(msg tea.KeyPressMsg) (tea.Model, tea.Cmd) {
	key := strings.ToLower(msg.String())
	switch key {
	case "esc":
		return p.finish("back")
	case "ctrl+c", "ctrl+d":
		return p.finish("quit")
	case "backspace":
		if len(p.serverValue) > 0 {
			p.serverValue = p.serverValue[:len(p.serverValue)-1]
			p.serverErr = ""
		}
	case "enter", "ctrl+j":
		raw := strings.TrimSpace(p.serverValue)
		if raw == "" {
			return p.finish("back")
		}
		if !strings.Contains(raw, "://") {
			raw = "https://" + raw
		}
		if tunnel.ValidLoginServer(raw) {
			return p.finish(raw)
		}
		p.serverErr = p.ui.t("Enter a valid server URL (e.g. https://hs.example.com).", "请输入有效的服务器地址（如 https://hs.example.com）。")
	default:
		for _, r := range msg.Text {
			if r >= 0x21 && r <= 0x7e && len(p.serverValue) < 512 {
				p.serverValue += string(r)
				p.serverErr = ""
			}
		}
	}
	return p, nil
}

// Space edits only the in-memory plan. Keep the cursor in place and reuse
// the provider setup flow when the selected connection needs configuration.
func (p *setupPrompt) toggleConnection(mode connection) tea.Cmd {
	if p.plan == nil {
		p.plan = connectionPlan{}
	}
	entry, configured := p.plan[mode]
	if !configured {
		entry = setupChoice{Mode: mode, Port: "8787", Disabled: mode != lan}
	}
	if entry.Disabled {
		switch mode {
		case tailnet:
			if !p.ui.hasTS || !p.ui.tsStatus.Connected || p.ui.tsStatus.Err != nil {
				p.answer = "enable"
				p.done = true
				return tea.Quit
			}
		case namedTunnel:
			if !p.ui.hasCF || p.ui.named.Name == "" || p.ui.named.CheckCredentials() != nil {
				p.answer = "enable"
				p.done = true
				return tea.Quit
			}
			entry.Named = p.ui.named
		case quickTunnel:
			if !p.ui.hasCF {
				p.answer = "enable"
				p.done = true
				return tea.Quit
			}
		}
	}
	entry.Disabled = !entry.Disabled
	p.plan[mode] = entry
	if !entry.Disabled && (mode == namedTunnel || mode == lan) {
		p.plan.ensureLAN(routesForToken(existingToken(p.ui.base.Token)))
	}
	return nil
}

func (p *setupPrompt) stepIndex() int {
	switch p.menu {
	case kittyMenu, confirmKittyMenu, ghosttyMenu, confirmGhosttyMenu:
		return 1
	case connectionMenu, editMenu, portMenu, providerMenu, tailscaleInstallMenu, tailscaleMenu, tailscalePortMenu, headscaleServerMenu, cloudflareInstallMenu, cloudflareLoginMenu, cloudflareTunnelMenu, hostnameMenu, confirmTunnelConfigMenu, confirmOverwriteDNSMenu:
		return 2
	default:
		return 3
	}
}

func (p *setupPrompt) options() (string, []setupOption) {
	t := p.ui.t
	cancel := setupOption{key: "quit", name: t("Cancel setup", "取消设置"), detail: t("Exit without saving changes", "退出且不保存更改"), color: dim}
	if p.connectionsOnly {
		cancel = setupOption{key: "quit", name: t("Cancel edits", "取消编辑"), detail: t("Discard pending changes and return to status", "放弃未保存的更改并返回状态页"), color: dim}
	}
	backToConn := setupOption{key: "back", name: t("Back to connections", "返回连接列表"), detail: t("Adjust connection settings", "调整连接设置"), color: dim}

	switch p.menu {
	case kittyMenu, confirmKittyMenu:
		if p.kitty.err != nil || (p.kitty.conflict != "" && p.kitty.overrides == "") {
			return t("Kitty remote control", "Kitty 远程控制"), []setupOption{
				{key: "quit", name: t("Exit setup", "退出向导"), detail: t("Check kitty.conf, then run setup again", "检查 kitty.conf 后重新运行向导"), color: dim},
			}
		}
		if p.menu == confirmKittyMenu {
			return t("Confirm Kitty override", "确认覆盖 Kitty 设置"), []setupOption{
				{key: "quit", name: t("Cancel setup", "取消设置"), detail: t("Exit without changes", "退出且不做更改"), color: dim},
				{key: "allow", name: t("Confirm override", "确认覆盖"), detail: t("Back up kitty.conf and apply changes", "备份 kitty.conf 并应用更改"), color: warn, danger: true},
			}
		}
		detail := t("Apply settings to kitty.conf (restart Kitty afterward)", "写入 kitty.conf（完成后请重启 Kitty）")
		if p.kitty.overrides != "" {
			detail = t("Review override before applying", "下一步确认是否覆盖现有设置")
		}
		opts := []setupOption{
			{key: "allow", name: t("Allow and continue", "允许并继续"), detail: detail, color: accent},
		}
		if p.kitty.ghostty.hasGhostty {
			opts = append(opts, setupOption{
				key:    "setup-ghostty",
				name:   t("Configure Ghostty (native)", "配置 Ghostty（原生支持）"),
				detail: t("Configure `kitty-bridge wrap` in Ghostty without tmux", "配置 Ghostty 使用 `kitty-bridge wrap`（无需 tmux）"),
				color:  blue,
			})
		}
		if p.kitty.ghostty.hasTmux {
			skipName := t("Continue with tmux", "仅使用 tmux 继续")
			skipDetail := t("Skip Kitty setup and use tmux sessions", "跳过 Kitty 配置，直接连接 tmux 会话")
			if p.kitty.ghostty.hasGhostty {
				skipName = t("Continue with Ghostty + tmux", "使用 Ghostty + tmux 继续")
				skipDetail = t("Skip Kitty setup and use Ghostty inside tmux", "跳过 Kitty 配置，连接 Ghostty 中的 tmux 会话")
			}
			opts = append(opts, setupOption{key: "skip-kitty", name: skipName, detail: skipDetail, color: blue})
		}
		opts = append(opts,
			setupOption{key: "lang", name: t("Language", "语言"), detail: t("Switch to 中文", "切换为 English"), color: strong},
			setupOption{key: "quit", name: t("Cancel setup", "取消设置"), detail: t("Exit without changes", "退出且不做更改"), color: dim},
		)
		return t("Kitty remote control", "Kitty 远程控制"), opts

	case ghosttyMenu, confirmGhosttyMenu:
		if p.ghostty.Err != nil {
			return t("Ghostty setup", "Ghostty 设置"), []setupOption{
				{key: "quit", name: t("Exit setup", "退出向导"), detail: t("Check Ghostty config, then run setup again", "检查 Ghostty 配置文件后重新运行向导"), color: dim},
			}
		}
		if p.menu == confirmGhosttyMenu {
			return t("Confirm Ghostty config update", "确认更新 Ghostty 配置"), []setupOption{
				{key: "quit", name: t("Cancel setup", "取消设置"), detail: t("Exit without changes", "退出且不做更改"), color: dim},
				{key: "allow", name: t("Confirm and update", "确认并更新"), detail: t("Back up Ghostty config and wrap existing command", "备份 Ghostty 配置并保留原启动命令"), color: warn, danger: true},
			}
		}
		detail := t("Write `command = direct:... wrap` to Ghostty config (restart Ghostty afterward)", "写入 Ghostty 配置文件（完成后请重启 Ghostty）")
		if p.ghostty.NeedsConfirm {
			detail = t("Review existing `command` wrapping before applying", "下一步确认保留已有 `command` 的包装配置")
		}
		return t("Ghostty native setup", "Ghostty 原生配置"), []setupOption{
			{key: "allow", name: t("Allow and continue", "允许并继续"), detail: detail, color: accent},
			{key: "lang", name: t("Language", "语言"), detail: t("Switch to 中文", "切换为 English"), color: strong},
			{key: "quit", name: t("Cancel setup", "取消设置"), detail: t("Exit without changes", "退出且不做更改"), color: dim},
		}

	case disableMenu:
		return t("Review & Apply", "确认并应用"), []setupOption{
			{key: "apply", name: t("Save and stop bridge", "保存并停止桥接"), detail: t("Stop all setup-managed connections", "停止向导管理的所有后台连接"), color: warn},
			{key: "save", name: t("Save only", "仅保存配置"), detail: t("Leave running connections unchanged", "保持运行中的连接不变"), color: blue},
			backToConn,
			cancel,
		}

	case editMenu:
		enabled := p.plan.enabled(p.ui.mode)
		var opts []setupOption
		if !enabled {
			name := t("Enable", "启用")
			detail := t("Include in background connections", "加入后台连接列表")
			switch p.ui.mode {
			case quickTunnel:
				if !p.ui.hasCF {
					name = t("Install cloudflared & enable", "安装 cloudflared 并启用")
					detail = t("Download cloudflared on demand, then enable Quick Tunnel", "按需下载 cloudflared 并启用临时隧道")
				} else {
					detail = t("Public until stopped · URL changes on restart", "停止前一直对公网开放 · 重启后地址会变化")
				}
			case namedTunnel:
				if !p.ui.hasCF {
					name = t("Install cloudflared & set up", "安装 cloudflared 并配置")
					detail = t("Download cloudflared on demand, then configure tunnel", "按需下载 cloudflared 并配置固定域名隧道")
				} else if p.ui.named.Name == "" || p.ui.named.CheckCredentials() != nil {
					name = t("Set up Named Tunnel", "配置固定域名隧道")
					detail = t("Sign in and configure tunnel before enabling", "先完成登录和配置后再启用")
				} else {
					detail = t("Starts all public routes in this tunnel", "启动该隧道的所有公网转发规则")
				}
			case tailnet:
				if !p.ui.hasTS || !p.ui.tsStatus.Connected || p.ui.tsStatus.Err != nil {
					name = t("Set up Tailscale", "配置 Tailscale")
					detail = t("Connect and verify Tailscale before enabling", "先连接并检查 Tailscale 后再启用")
				} else {
					detail = t("Private HTTPS · Include in background connections", "私网 HTTPS · 加入后台连接列表")
				}
			case lan:
				detail = t("HTTP on all interfaces · trusted networks only", "HTTP 监听所有网络接口 · 仅限可信网络")
			}
			opts = append(opts, setupOption{key: "enable", name: name, detail: detail, color: accent})
		}
		if p.ui.mode == tailnet || p.ui.mode == namedTunnel {
			_, saved := p.plan[p.ui.mode]
			ready := p.ui.tsStatus.Connected
			detail := t("Sign in again or choose a Headscale server", "重新登录或选择 Headscale 服务器")
			if p.ui.mode == namedTunnel {
				ready = p.ui.named.Name != ""
				detail = t("Change the tunnel or public hostname", "更换隧道或修改公网域名")
			}
			if saved || ready {
				opts = append(opts, setupOption{key: "reconfigure", name: t("Set up again", "重新配置"), detail: detail, color: accent})
			}
			if enabled {
				opts = append(opts, setupOption{key: "enable", name: t("Recheck & save", "重新检查并保存"), detail: t("Verify provider setup", "检查并更新服务配置"), color: accent})
			}
		}
		if p.ui.mode != quickTunnel {
			opts = append(opts, setupOption{key: "port", name: t("Change port", "修改端口"), detail: t("Current port ", "当前端口 ") + p.ui.port, color: blue})
		}
		if enabled {
			opts = append(opts, setupOption{key: "disable", name: t("Disable", "停用"), detail: t("Turn off and keep settings for later", "关闭此连接并保留设置"), color: warn, danger: true})
		}
		opts = append(opts, setupOption{key: "back", name: t("Back to connections", "返回连接列表"), detail: t("Done with this connection", "完成此项编辑"), color: dim})
		return t("Connections › ", "连接配置 › ") + p.ui.title(p.ui.mode), opts

	case portMenu:
		return t("Connections › ", "连接配置 › ") + p.ui.title(p.ui.mode) + t(" › Port", " › 修改端口"), nil

	case startMenu:
		return t("Review & Apply", "确认并应用"), []setupOption{
			{key: "apply", name: t("Save and start bridge", "保存并启动桥接"), detail: t("Run all enabled connections in background", "在后台启动所有已启用的连接"), color: accent},
			{key: "save", name: t("Save only", "仅保存配置"), detail: t("Start later with kitty-bridge start", "稍后运行 kitty-bridge start"), color: blue},
			backToConn,
			cancel,
		}

	case restartMenu:
		return t("Review & Apply", "确认并应用"), []setupOption{
			{key: "apply", name: t("Save and restart bridge", "保存并重启桥接"), detail: t("Apply all enabled connections now", "立即重启并应用新配置"), color: warn},
			{key: "save", name: t("Save only", "仅保存配置"), detail: t("Apply later with kitty-bridge restart", "稍后运行 kitty-bridge restart 生效"), color: blue},
			backToConn,
			cancel,
		}

	case pairMenu:
		return t("Review & Apply", "确认并应用"), []setupOption{
			{key: "apply", name: t("Save settings", "保存配置"), detail: t("Keep existing foreground process running", "保持原前台进程运行"), color: accent},
			backToConn,
			cancel,
		}

	case providerMenu:
		opts := []setupOption{
			{key: "recheck", name: t("Recheck", "重新检查"), detail: t("Continue once ready", "就绪后继续"), color: accent},
			{key: "port", name: t("Change port", "修改端口"), detail: t("Current port ", "当前端口 ") + p.ui.port, color: blue},
			{key: "back", name: t("Back to connections", "返回连接列表"), detail: t("Configure another connection", "配置其他连接"), color: dim},
		}
		return t("Connections › ", "连接配置 › ") + p.ui.title(p.ui.mode) + t(" › Setup", " › 服务配置"), opts

	case tailscaleInstallMenu:
		detail := fmt.Sprintf(t("Run %s", "运行 %s"), providerCommand("curl -fsSL https://tailscale.com/install.sh | sh", p.color))
		opts := []setupOption{
			{key: "install-ts", name: t("Install Tailscale", "自动安装 Tailscale"), detail: detail, color: accent},
			{key: "recheck", name: t("Recheck", "重新检查"), detail: t("Continue if installed manually", "如已手动安装则继续"), color: strong},
			{key: "port", name: t("Change port", "修改端口"), detail: t("Current port ", "当前端口 ") + p.ui.port, color: blue},
			{key: "back", name: t("Back to connections", "返回连接列表"), detail: t("Configure another connection", "配置其他连接"), color: dim},
		}
		return t("Connections › ", "连接配置 › ") + p.ui.title(p.ui.mode) + t(" › Install", " › 安装组件"), opts

	case tailscaleMenu:
		if p.ui.tsStatus.Connected {
			return t("Connections › Tailscale › Set up again", "连接配置 › Tailscale › 重新配置"), []setupOption{
				{key: "recheck", name: t("Keep current account", "保留当前账号"), detail: t("Verify the connection and port", "检查连接与端口"), color: accent},
				{key: "connect", name: t("Sign in to Tailscale", "登录 Tailscale"), detail: providerCommand("tailscale login", p.color), color: strong},
				{key: "connect-headscale", name: t("Sign in to Headscale", "登录 Headscale"), detail: t("Enter a self-hosted server URL", "填写自建服务器地址"), color: blue},
				{key: "port", name: t("Change port", "修改端口"), detail: t("Current port ", "当前端口 ") + p.ui.port, color: blue},
				backToConn,
			}
		}
		detail := fmt.Sprintf(t("Run %s and sign in", "运行 %s 并登录"), providerCommand("tailscale up", p.color))
		opts := []setupOption{
			{key: "connect", name: t("Connect (tailscale up)", "连接私网 (tailscale up)"), detail: detail, color: accent},
			{key: "connect-headscale", name: t("Connect to self-hosted (Headscale)", "连接自建服务器 (Headscale)"), detail: t("Specify --login-server URL", "填写自建 --login-server 地址"), color: blue},
			{key: "recheck", name: t("Recheck", "重新检查"), detail: t("Continue if already connected", "若已连接则继续"), color: strong},
			{key: "port", name: t("Change port", "修改端口"), detail: t("Current port ", "当前端口 ") + p.ui.port, color: blue},
			{key: "back", name: t("Back to connections", "返回连接列表"), detail: t("Configure another connection", "配置其他连接"), color: dim},
		}
		return t("Connections › ", "连接配置 › ") + p.ui.title(p.ui.mode) + t(" › Setup", " › 服务配置"), opts

	case headscaleServerMenu:
		return t("Connections › ", "连接配置 › ") + p.ui.title(p.ui.mode) + t(" › Headscale", " › 自建 Headscale"), nil

	case tailscalePortMenu:
		opts := []setupOption{
			{key: "use-port", name: fmt.Sprintf(t("Use port %s", "改用端口 %s"), p.tsSuggestedPort), detail: t("Switch automatically to a free Tailscale Serve port", "自动切换到可用的 Tailscale Serve 端口"), color: accent},
			{key: "port", name: t("Choose another port", "手动修改端口"), detail: t("Current port ", "当前端口 ") + p.ui.port, color: blue},
			{key: "recheck", name: t("Recheck", "重新检查"), detail: t("Check current port again", "重新检查当前端口"), color: strong},
			{key: "back", name: t("Back to connections", "返回连接列表"), detail: t("Configure another connection", "配置其他连接"), color: dim},
		}
		return t("Connections › ", "连接配置 › ") + p.ui.title(p.ui.mode) + t(" › Setup", " › 服务配置"), opts

	case cloudflareInstallMenu:
		opts := []setupOption{
			{key: "install-cf", name: t("Download & install cloudflared", "下载并安装 cloudflared"), detail: t("Install official binary to ~/.local/bin/cloudflared", "下载官方程序到 ~/.local/bin/cloudflared"), color: accent},
			{key: "recheck", name: t("Recheck", "重新检查"), detail: t("Continue if installed manually", "如已手动安装则继续"), color: strong},
		}
		if p.ui.mode == namedTunnel {
			opts = append(opts, setupOption{key: "port", name: t("Change port", "修改端口"), detail: t("Current port ", "当前端口 ") + p.ui.port, color: blue})
		}
		opts = append(opts, setupOption{key: "back", name: t("Back to connections", "返回连接列表"), detail: t("Configure another connection", "配置其他连接"), color: dim})
		return t("Connections › ", "连接配置 › ") + p.ui.title(p.ui.mode) + t(" › Setup", " › 安装组件"), opts

	case cloudflareLoginMenu:
		opts := []setupOption{
			{key: "login", name: t("Sign in to Cloudflare", "登录 Cloudflare"), detail: fmt.Sprintf(t("Run %s in your browser", "运行 %s 在浏览器中授权域名"), providerCommand("cloudflared tunnel login", p.color)), color: accent},
			{key: "recheck", name: t("Recheck", "重新检查"), detail: t("Continue if already signed in", "若已登录则继续"), color: strong},
			{key: "port", name: t("Change port", "修改端口"), detail: t("Current port ", "当前端口 ") + p.ui.port, color: blue},
			{key: "back", name: t("Back to connections", "返回连接列表"), detail: t("Configure another connection", "配置其他连接"), color: dim},
		}
		return t("Connections › ", "连接配置 › ") + p.ui.title(p.ui.mode) + t(" › Setup", " › 服务配置"), opts

	case cloudflareTunnelMenu:
		var opts []setupOption
		keepCurrent := p.cfCurrent.Name != "" && p.cfCurrent.CheckCredentials() == nil
		if keepCurrent {
			opts = append(opts, setupOption{section: t("Current tunnel", "当前隧道"), key: "current-tunnel", name: t("Keep current tunnel", "保留当前隧道"), detail: p.ui.clean(p.cfCurrent.Name), color: accent})
		}
		local := false
		for _, tun := range p.cfTunnels {
			if keepCurrent && tun.ID == p.cfCurrent.Name {
				continue
			}
			sec := ""
			if !local {
				sec = t("Local tunnels", "本地已有隧道")
				local = true
			}
			label := p.ui.clean(tun.Name)
			if label == "" {
				shortID := tun.ID
				if len(shortID) > 8 {
					shortID = shortID[:8] + "…"
				}
				label = fmt.Sprintf(t("Tunnel %s", "隧道 %s"), shortID)
			}
			opts = append(opts, setupOption{
				section: sec,
				key:     "tunnel:" + tun.ID,
				name:    label,
				detail:  tun.ID,
				color:   accent,
			})
		}
		actionSection := ""
		if len(opts) > 0 {
			actionSection = t("Actions", "其他操作")
		}
		if p.cfHasCert && !p.cfShared {
			opts = append(opts, setupOption{
				section: actionSection,
				key:     "create-tunnel",
				name:    fmt.Sprintf(t("Create tunnel (%s)", "创建隧道 (%s)"), p.cfTunnelName),
				detail:  t("Create a tunnel, then enter your hostname", "创建隧道后输入域名"),
				color:   accent,
			})
		} else if !p.cfHasCert {
			opts = append(opts, setupOption{section: actionSection, key: "login", name: t("Sign in to Cloudflare", "登录 Cloudflare"), detail: t("Authorize your domain for DNS changes", "授权域名以更新 DNS 记录"), color: blue})
		}
		opts = append(opts,
			setupOption{key: "recheck", name: t("Recheck", "重新检查"), detail: t("Refresh tunnel list", "刷新本地隧道列表"), color: strong},
			setupOption{key: "port", name: t("Change port", "修改端口"), detail: t("Current port ", "当前端口 ") + p.ui.port, color: blue},
			setupOption{key: "back", name: t("Back to connections", "返回连接列表"), detail: t("Configure another connection", "配置其他连接"), color: dim},
		)
		return t("Connections › ", "连接配置 › ") + p.ui.title(p.ui.mode) + t(" › Setup", " › 服务配置"), opts

	case hostnameMenu:
		return t("Connections › ", "连接配置 › ") + p.ui.title(p.ui.mode) + t(" › Hostname", " › 绑定域名"), nil

	case confirmTunnelConfigMenu:
		if p.cfCurrent.Name != "" {
			return t("Review tunnel changes", "确认隧道更改"), []setupOption{
				{key: "save-config", name: t("Use these settings", "使用此配置"), detail: t("Back up and update the file when you save", "保存连接时备份并更新文件"), color: accent},
				{key: "back", name: t("Cancel", "取消"), detail: t("Keep the current settings", "保留当前配置"), color: dim},
			}
		}
		saveName := t("Create config", "保存配置")
		saveDetail := t("Write ~/.cloudflared/config.yml", "写入 ~/.cloudflared/config.yml")
		if p.cfHasCert {
			saveName = t("Create config & configure DNS", "保存配置并自动配置 DNS")
			saveDetail = t("Write ~/.cloudflared/config.yml and route DNS record", "写入 ~/.cloudflared/config.yml 并自动绑定 DNS 记录")
		}
		return t("Connections › ", "连接配置 › ") + p.ui.title(p.ui.mode) + t(" › Confirm", " › 确认配置"), []setupOption{
			{key: "save-config", name: saveName, detail: saveDetail, color: accent},
			{key: "back", name: t("Cancel", "取消"), detail: t("Return without writing config.yml", "返回且不写入 config.yml"), color: dim},
		}

	case confirmOverwriteDNSMenu:
		return t("Connections › ", "连接配置 › ") + p.ui.title(namedTunnel) + t(" › DNS Record", " › DNS 记录"), []setupOption{
			{key: "keep-dns", name: t("Keep existing DNS record", "保留现有 DNS 记录"), detail: t("Keep the config and manage DNS manually", "保留配置，稍后手动检查 DNS"), color: dim},
			{key: "overwrite-dns", name: t("Overwrite DNS record", "覆盖现有 DNS 记录"), detail: fmt.Sprintf(t("Run %s to point it to this tunnel", "运行 %s 指向当前隧道"), providerCommand("cloudflared tunnel route dns --overwrite-dns", p.color)), color: warn, danger: true},
		}
	}

	// Step 2: connectionMenu
	lanPort := p.plan[lan].Port
	if lanPort == "" {
		lanPort = "8787"
	}
	lanDetail := fmt.Sprintf(t("Port %s · HTTP on all interfaces (trusted networks)", "端口 %s · 局域网 HTTP（仅限可信网络）"), p.ui.clean(lanPort))
	if !p.plan[lan].Disabled {
		lanDetail = fmt.Sprintf(t("Port %s · On by default · Trusted networks only", "端口 %s · 默认开启 · 仅限可信网络"), p.ui.clean(lanPort))
	}
	tsDetail := t("Private network · Tailscale or Headscale", "私网连接 · 支持 Tailscale 与自建 Headscale")
	if entry, ok := p.plan[tailnet]; ok && !entry.Disabled && entry.Port != "" {
		if p.ui.tsStatus.DirectIP != "" {
			tsDetail = fmt.Sprintf("http://%s:%s · %s", p.ui.clean(p.ui.tsStatus.DirectIP), p.ui.clean(entry.Port), t("Headscale (WireGuard)", "Headscale 私网"))
		} else if p.ui.tsStatus.Hostname != "" {
			tsDetail = fmt.Sprintf("https://%s:%s · %s", p.ui.clean(p.ui.tsStatus.Hostname), p.ui.clean(entry.Port), t("Private HTTPS", "私网 HTTPS"))
		} else {
			tsDetail = fmt.Sprintf(t("Port %s · Private tailnet", "端口 %s · Tailscale 私网"), p.ui.clean(entry.Port))
		}
	} else if !p.ui.hasTS {
		tsDetail = t("Not installed · Tailscale / Headscale (Private)", "未安装 · Tailscale / 自建 Headscale 私网")
	} else if !p.ui.tsStatus.Connected {
		tsDetail = t("Not connected · Press Enter to connect", "未连接 · 按 Enter 连接")
	} else if p.ui.tsStatus.Err != nil {
		tsDetail = t("Needs setup · Press Enter to configure", "需完成配置 · 按 Enter 设置")
	} else if p.ui.tsStatus.URL != "" {
		if p.ui.tsStatus.SelfHosted {
			tsDetail = fmt.Sprintf(t("Ready (Headscale) · %s", "已就绪 (Headscale) · %s"), p.ui.clean(p.ui.tsStatus.URL))
		} else {
			tsDetail = fmt.Sprintf(t("Ready · %s", "已就绪 · %s"), p.ui.clean(p.ui.tsStatus.URL))
		}
	}
	namedDetail := t("Fixed public HTTPS · Cloudflare domain", "固定公网 HTTPS · 需要 Cloudflare 域名")
	if entry, ok := p.plan[namedTunnel]; ok && !entry.Disabled && entry.Named.Hostname != "" {
		namedDetail = fmt.Sprintf("https://%s · %s %s", p.ui.clean(entry.Named.Hostname), t("Port", "端口"), p.ui.clean(entry.Port))
	} else if !p.ui.hasCF {
		namedDetail = t("Not installed · Downloads when enabled", "未安装 cloudflared · 启用时自动下载")
	} else if p.ui.named.Name == "" || p.ui.named.CheckCredentials() != nil {
		namedDetail = t("Not configured · Fixed public HTTPS · Cloudflare domain", "未配置 · 固定公网 HTTPS · Cloudflare 域名")
	} else {
		namedDetail = fmt.Sprintf(t("Ready · https://%s", "已就绪 · https://%s"), p.ui.clean(p.ui.named.Hostname))
	}
	quickDetail := t("Temporary public HTTPS · No account needed", "临时公网 HTTPS · 免账号和域名")
	if !p.ui.hasCF && !p.plan.enabled(quickTunnel) {
		quickDetail = t("Temporary public HTTPS · Downloads cloudflared when enabled", "临时公网 HTTPS · 启用时自动下载 cloudflared")
	}

	details := map[connection]string{
		lan:         lanDetail,
		tailnet:     tsDetail,
		namedTunnel: namedDetail,
		quickTunnel: quickDetail,
	}
	var opts []setupOption
	for i, mode := range setupConnectionOrder {
		name, color := p.ui.connectionLabel(mode)
		sec := ""
		if i == 0 {
			sec = t("Connections", "连接方式")
		}
		opts = append(opts, setupOption{
			section: sec,
			key:     connectionKey(mode),
			name:    name,
			detail:  details[mode],
			color:   color,
		})
	}
	opts = append(opts,
		setupOption{
			section: t("Next", "下一步"),
			key:     "next",
			name:    t("Continue to review →", "继续并确认 →"),
			detail:  t("Review enabled connections before applying", "应用前预览已启用的连接"),
			color:   accent,
		},
		cancel,
	)
	return t("Connections", "连接配置"), opts
}

func (p *setupPrompt) stepBar(w int) string {
	t := p.ui.t
	style := func(s lg.Style, text string) string {
		if !p.color {
			return text
		}
		return s.Render(text)
	}
	names := []string{
		t("1 Kitty", "1 Kitty"),
		t("2 Connections", "2 连接配置"),
		t("3 Review", "3 确认应用"),
		t("4 Done", "4 完成"),
	}
	active := p.stepIndex()
	parts := make([]string, 0, len(names))
	for i, label := range names {
		idx := i + 1
		switch {
		case idx < active:
			parts = append(parts, style(accent, "✓ "+label))
		case idx == active:
			parts = append(parts, style(accent, "● "+label))
		default:
			parts = append(parts, style(dim, "○ "+label))
		}
	}
	bar := strings.Join(parts, style(dim, "  →  "))
	if lg.Width(bar) > w {
		short := []string{"1", "2", "3", "4"}
		parts = parts[:0]
		for i, label := range short {
			idx := i + 1
			switch {
			case idx < active:
				parts = append(parts, style(accent, "✓"+label))
			case idx == active:
				parts = append(parts, style(accent, "●"+label))
			default:
				parts = append(parts, style(dim, "○"+label))
			}
		}
		bar = strings.Join(parts, style(dim, " → "))
	}
	return bar
}

func (p *setupPrompt) View() tea.View {
	if p.done {
		return tea.NewView("")
	}
	t := p.ui.t
	style := func(s lg.Style, text string) string {
		if !p.color {
			return text
		}
		return s.Render(text)
	}
	w := max(1, min(92, p.width-1))
	title, options := p.options()
	var lines []string
	separator := style(dim, strings.Repeat("─", min(w, 68)))
	if p.connectionsOnly {
		lines = append(lines, style(accent, t("Edit connections", "编辑连接")), separator)
		if p.menu != connectionMenu {
			lines = append(lines, style(strong, title))
		}
	} else {
		stepLabel := fmt.Sprintf(t("Step %d of 4 · ", "步骤 %d/4 · "), p.stepIndex())
		lines = append(lines, p.stepBar(w), separator, style(accent, stepLabel)+style(strong, title))
	}

	if p.notice != "" {
		lines = append(lines, style(accent, "✓ "+p.notice))
	}

	switch p.menu {
	case kittyMenu, confirmKittyMenu:
		lines = append(lines, "", p.ui.kittyDetails(p.kitty), "")
	case ghosttyMenu, confirmGhosttyMenu:
		lines = append(lines, "", p.ui.ghosttyDetails(p.ghostty), "")
	case connectionMenu:
		lines = append(lines, style(dim, t("Enabled connections run together. Phone tries LAN first, then remote.", "已启用的连接会同时运行。手机优先尝试局域网，再尝试远程连接。")), "")
	case editMenu:
		lines = append(lines, "")
		if p.plan.enabled(p.ui.mode) {
			lines = append(lines, style(dim, t("  Status  ", "  状态  "))+style(accent, t("Enabled", "已启用")))
		} else if p.ui.mode == tailnet && (!p.ui.hasTS || !p.ui.tsStatus.Connected || p.ui.tsStatus.Err != nil) {
			statusText := t("Not connected", "未连接")
			if !p.ui.hasTS {
				statusText = t("Not installed", "未安装")
			} else if p.ui.tsStatus.Connected {
				statusText = t("Setup required", "需完成配置")
			}
			lines = append(lines, style(dim, t("  Status  ", "  状态  "))+style(warn, statusText))
		} else if (p.ui.mode == namedTunnel || p.ui.mode == quickTunnel) && !p.ui.hasCF {
			lines = append(lines, style(dim, t("  Status  ", "  状态  "))+style(warn, t("cloudflared not installed", "未安装 cloudflared")))
		} else if p.ui.mode == namedTunnel && (p.ui.named.Name == "" || p.ui.named.CheckCredentials() != nil) {
			lines = append(lines, style(dim, t("  Status  ", "  状态  "))+style(warn, t("Not configured", "未配置")))
		} else {
			lines = append(lines, style(dim, t("  Status  ", "  状态  "))+style(dim, t("Off", "未启用")))
		}
		if p.ui.mode != quickTunnel {
			lines = append(lines, style(dim, t("  Port    ", "  端口  "))+style(strong, p.ui.clean(p.ui.port)))
		}
		if p.ui.mode == namedTunnel && p.ui.named.Hostname != "" {
			lines = append(lines, style(dim, t("  Host    ", "  域名  "))+style(warn, "https://"+p.ui.clean(p.ui.named.Hostname)))
		}
		if p.ui.mode == tailnet && p.ui.tsStatus.URL != "" {
			lines = append(lines, style(dim, t("  URL     ", "  地址  "))+style(accent, p.ui.clean(p.ui.tsStatus.URL)))
		}
		lines = append(lines, "")
	case portMenu:
		lines = append(lines, "")
		lines = append(lines, t("Enter a port number (1–65535):", "请输入端口号 (1–65535)："))
		cursor := ""
		if p.color {
			cursor = style(accent, "█")
		}
		lines = append(lines, "  "+style(accent, "› ")+style(strong, p.portValue)+cursor)
		if p.portErr != "" {
			lines = append(lines, "  "+style(warn, p.portErr))
		}
		lines = append(lines, "", style(dim, t("Enter Confirm   Esc Back", "Enter 确认   Esc 返回")))
		return tea.NewView(lg.Wrap(strings.Join(lines, "\n"), w, ""))
	case hostnameMenu:
		lines = append(lines, "")
		lines = append(lines, fmt.Sprintf(t("Enter the public hostname on your Cloudflare domain (e.g. %s):", "请输入你在 Cloudflare 托管的公网域名（如 %s）："), p.hostnameExample()))
		cursor := ""
		if p.color {
			cursor = style(accent, "█")
		}
		lines = append(lines, "  "+style(accent, "› ")+style(strong, p.hostnameValue)+cursor)
		if p.hostnameErr != "" {
			lines = append(lines, "  "+style(warn, p.hostnameErr))
		}
		lines = append(lines, "", style(dim, t("Enter Confirm   Ctrl+U Clear   Esc Back", "Enter 确认   Ctrl+U 清空   Esc 返回")))
		return tea.NewView(lg.Wrap(strings.Join(lines, "\n"), w, ""))
	case headscaleServerMenu:
		lines = append(lines, "")
		lines = append(lines, t("Enter your self-hosted Headscale server URL (e.g. https://hs.example.com):", "请输入自建 Headscale 服务器地址（如 https://hs.example.com）："))
		cursor := ""
		if p.color {
			cursor = style(accent, "█")
		}
		lines = append(lines, "  "+style(accent, "› ")+style(strong, p.serverValue)+cursor)
		if p.serverErr != "" {
			lines = append(lines, "  "+style(warn, p.serverErr))
		}
		lines = append(lines, "", style(dim, t("Enter Confirm   Esc Back", "Enter 确认   Esc 返回")))
		return tea.NewView(lg.Wrap(strings.Join(lines, "\n"), w, ""))
	case confirmTunnelConfigMenu:
		heading := t("Proposed ~/.cloudflared/config.yml:", "将创建 ~/.cloudflared/config.yml：")
		if p.cfCurrent.Name != "" {
			heading = fmt.Sprintf(t("Changes to ~/.cloudflared/%s", "将更新 ~/.cloudflared/%s"), filepath.Base(p.cfCurrent.ConfigPath))
			if p.cfHasCert {
				heading += t(" · Route DNS if changed", " · 如有变更将配置 DNS")
			}
		}
		lines = append(lines, "", style(dim, heading))
		for line := range strings.SplitSeq(strings.TrimSpace(p.configPreview), "\n") {
			lines = append(lines, "  "+line)
		}
		lines = append(lines, "")
	case providerMenu, tailscaleInstallMenu, tailscaleMenu, tailscalePortMenu, cloudflareInstallMenu, cloudflareLoginMenu, cloudflareTunnelMenu, confirmOverwriteDNSMenu:
		if len(p.providerInfo) > 0 {
			lines = append(lines, "")
			lines = append(lines, p.providerInfo...)
			lines = append(lines, "")
		} else {
			lines = append(lines, "")
		}
	case startMenu, restartMenu, pairMenu, disableMenu:
		lines = append(lines, "")
		if len(p.review) == 0 {
			lines = append(lines, style(warn, t("  No connections enabled.", "  未启用任何连接。")))
		} else {
			lines = append(lines, style(dim, t("  Connections (phone priority order)", "  连接列表（手机优先顺序）")))
			for _, entry := range p.review {
				badgeStyle := blue
				if entry.running {
					badgeStyle = accent
				}
				lines = append(lines, "  "+style(badgeStyle, entry.state)+"  "+entry.label)
			}
		}
		lines = append(lines, "")
	}

	nameWidth := 0
	for _, opt := range options {
		nameWidth = max(nameWidth, lg.Width(opt.name))
	}
	for i, opt := range options {
		if opt.section != "" {
			if i > 0 {
				lines = append(lines, "")
			}
			lines = append(lines, "  "+style(dim, opt.section))
		}
		marker := "  "
		name := opt.name
		if i == p.selected {
			marker = style(opt.color, "› ")
			name = style(opt.color, opt.name)
		} else if opt.danger {
			name = style(warn, opt.name)
		} else {
			name = style(strong, opt.name)
		}
		label := marker
		col := 2 + nameWidth + 3
		if p.menu == connectionMenu && i < len(setupConnectionOrder) {
			mode := setupConnectionOrder[i]
			stateText := t("[off]", "[关]")
			stateStyle := dim
			if p.plan.enabled(mode) || (mode == lan && !p.plan[lan].Disabled) {
				stateText = t("[on] ", "[开]")
				stateStyle = accent
			}
			label += style(stateStyle, stateText) + " " + name
			col = 2 + lg.Width(stateText) + 1 + nameWidth + 3
		} else {
			label += name
		}
		if w-col < 22 {
			lines = append(lines, label)
			col = 4
			label = ""
		}
		indent := strings.Repeat(" ", col)
		detail := lg.Wrap(opt.detail, max(1, w-col), "")
		prefix := label + strings.Repeat(" ", max(1, col-lg.Width(label)))
		if label == "" {
			prefix = indent
		}
		detailStyle := dim
		if i == p.selected && p.menu != connectionMenu {
			detailStyle = opt.color
		}
		for line := range strings.SplitSeq(detail, "\n") {
			lines = append(lines, prefix+style(detailStyle, line))
			prefix = indent
		}
	}

	var hint string
	switch p.menu {
	case connectionMenu:
		hint = t("↑/↓ Move   Enter Edit/Select   Space Toggle   Esc Cancel", "↑/↓ 移动   Enter 编辑/选择   空格 开关   Esc 取消")
	case kittyMenu, confirmKittyMenu, ghosttyMenu, confirmGhosttyMenu:
		hint = t("↑/↓ Move   Enter Select   Esc Cancel", "↑/↓ 移动   Enter 选择   Esc 取消")
	default:
		hint = t("↑/↓ Move   Enter Select   Esc Back", "↑/↓ 移动   Enter 选择   Esc 返回")
	}
	lines = append(lines, "", style(dim, hint))
	return tea.NewView(lg.Wrap(strings.Join(lines, "\n"), w, ""))
}
