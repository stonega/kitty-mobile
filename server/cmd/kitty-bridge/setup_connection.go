package main

import (
	"fmt"
	"os"
	"strings"

	tea "charm.land/bubbletea/v2"
	lg "charm.land/lipgloss/v2"
	"golang.org/x/term"
)

type setupMenu int

const tailscaleDownloadURL = "https://tailscale.com/download"

func tailscaleInstallLink(color bool) string {
	if !color {
		return tailscaleDownloadURL
	}
	return accent.Underline(true).Hyperlink(tailscaleDownloadURL).Render(tailscaleDownloadURL)
}

const (
	connectionMenu setupMenu = iota
	startMenu
	restartMenu
	pairMenu
	providerMenu
	tailscaleMenu
	cloudflareMenu
	editMenu
	disableMenu
	kittyMenu
	confirmKittyMenu
)

type setupOption struct {
	key, name, detail string
	color             lg.Style
}

type setupPrompt struct {
	ui       *uiModel
	plan     connectionPlan
	kitty    setupPlan
	menu     setupMenu
	fromUI   bool
	width    int
	color    bool
	selected int
	answer   string
}

func (w *setupWizard) prompt(menu setupMenu) string {
	return w.runPrompt(&setupPrompt{menu: menu})
}

func (w *setupWizard) runPrompt(p *setupPrompt) string {
	p.ui, p.plan, p.fromUI, p.width = w.uiModel, w.plan, w.fromUI, 80
	if p.menu == connectionMenu {
		p.selected = w.connectionCursor
		w.connectionCursor = 0
	}
	fmt.Fprintln(w.out)
	if w.tty == nil || !term.IsTerminal(int(w.tty.Fd())) {
		fmt.Fprintln(w.out, p.View().Content)
		_, options := p.options()
		for {
			key := w.ask("")
			if key == "" && p.menu != kittyMenu {
				return options[p.selected].key
			}
			if key == "q" || (key == "l" && (p.menu == connectionMenu || p.menu == kittyMenu)) {
				return key
			}
			if key == "yes" || key == "no" {
				key = key[:1]
			}
			for _, opt := range options {
				if key == opt.key {
					return key
				}
			}
		}
	}
	p.color = os.Getenv("NO_COLOR") == ""
	if width, _, err := term.GetSize(int(w.tty.Fd())); err == nil && width > 0 {
		p.width = width
	}
	// Render just this prompt inline. Quitting leaves the selected row in
	// the transcript and restores ordinary line input for the next step.
	if _, err := tea.NewProgram(p, tea.WithInput(w.tty), tea.WithOutput(w.out)).Run(); err != nil {
		fmt.Fprintln(w.out, w.clean(err.Error()))
		return "q"
	}
	if p.answer == "" {
		return "q"
	}
	if p.answer == "enable" {
		w.connectionCursor = p.selected
	}
	return p.answer
}

func (p *setupPrompt) Init() tea.Cmd { return nil }

func (p *setupPrompt) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		p.width = msg.Width
	case tea.KeyPressMsg:
		key := strings.ToLower(msg.String())
		_, options := p.options()
		switch key {
		case "up", "k":
			p.selected = (p.selected + len(options) - 1) % len(options)
		case "down", "j":
			p.selected = (p.selected + 1) % len(options)
		case "l":
			p.ui.zh = !p.ui.zh
		case "space", " ":
			if p.menu == connectionMenu && p.selected < len(connectionOrder) {
				return p, p.toggleConnection(connectionOrder[p.selected])
			}
		case "enter", "ctrl+j":
			p.answer = options[p.selected].key
			return p, tea.Quit
		case "esc":
			if p.fromUI && (p.menu == connectionMenu || p.menu == editMenu) {
				p.answer = "b"
				return p, tea.Quit
			}
			p.answer = "q"
			return p, tea.Quit
		case "q", "ctrl+c", "ctrl+d":
			p.answer = "q"
			return p, tea.Quit
		default:
			for i, opt := range options {
				if key == opt.key {
					p.selected = i
					if p.fromUI && (p.menu == connectionMenu || (p.menu == editMenu && key == "b")) {
						p.answer = key
						return p, tea.Quit
					}
					break
				}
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
			if !configured || !p.ui.hasTS {
				p.answer = "enable"
				return tea.Quit
			}
		case namedTunnel:
			if !configured || !p.ui.hasCF || entry.Named.Name == "" || entry.Named != p.ui.named || entry.Named.CheckCredentials() != nil {
				p.answer = "enable"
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

func (p *setupPrompt) options() (string, []setupOption) {
	t := p.ui.t
	quit := setupOption{"q", t("Quit", "退出"), t("Leave connections unchanged", "保持当前连接不变"), dim}
	switch p.menu {
	case kittyMenu, confirmKittyMenu:
		if p.kitty.err != nil || (p.kitty.conflict != "" && p.kitty.overrides == "") {
			quit.detail = t("Check kitty.conf, then run setup again", "检查 kitty.conf 后重新运行向导")
			return t("Review Kitty settings", "检查 Kitty 设置"), []setupOption{quit}
		}
		quit.detail = t("Exit setup without changes", "退出向导，不做更改")
		if p.menu == confirmKittyMenu {
			return t("Override existing Kitty settings?", "确认覆盖现有 Kitty 设置吗？"), []setupOption{
				quit,
				{"y", t("Confirm", "确认"), t("Back up kitty.conf, apply changes and open Kitty", "备份 kitty.conf，应用更改并打开新窗口"), warn},
			}
		}
		detail := t("Apply settings and open a new Kitty window", "应用设置并打开新的 Kitty 窗口")
		if p.kitty.overrides != "" {
			detail = t("Review changes before applying", "下一步确认是否应用更改")
		}
		return t("Kitty remote control", "Kitty 远程控制"), []setupOption{
			{"y", t("Allow", "允许"), detail, accent},
			quit,
		}
	case disableMenu:
		return t("All connections disabled", "所有连接均已停用"), []setupOption{
			{"y", t("Save and stop", "保存并停止"), t("Stop all setup-managed connections", "停止向导管理的所有连接"), warn},
			{"n", t("Save for later", "仅保存配置"), t("Leave running connections unchanged", "保持运行中的连接不变"), blue},
			quit,
		}
	case editMenu:
		name := t("Enable", "启用")
		if p.plan.enabled(p.ui.mode) {
			name = t("Update", "更新配置")
		}
		detail := t("Include in background connections", "加入后台连接列表")
		switch p.ui.mode {
		case quickTunnel:
			detail = t("Public until stopped. URL changes on restart.", "停止前一直对公网开放，重启后地址会变化。")
		case namedTunnel:
			detail = t("Starts all public routes in this tunnel", "启动该隧道的所有公网转发规则")
		case lan:
			detail = t("HTTP on all interfaces, trusted networks only", "HTTP 监听所有网络接口，仅限可信网络")
		}
		opts := []setupOption{{"y", name, detail, accent}}
		if p.ui.mode != quickTunnel {
			opts = append(opts, setupOption{"p", t("Change port", "修改端口"), t("Current port ", "当前端口 ") + p.ui.port, blue})
		}
		if p.plan.enabled(p.ui.mode) {
			opts = append(opts, setupOption{"d", t("Disable", "停用"), t("Keep settings for later", "保留此项配置"), warn})
		}
		return p.ui.title(p.ui.mode), append(opts, setupOption{"b", t("Back", "返回"), t("Leave this entry unchanged", "保持此项不变"), dim})
	case startMenu:
		return t("Start the background bridge?", "启动后台桥接吗？"), []setupOption{
			{"y", t("Start now", "立即启动"), t("Run all enabled connections and show QR", "启动所有已启用的连接并显示配对码"), accent},
			{"n", t("Save for later", "仅保存配置"), t("Start later with kitty-bridge start", "稍后运行 kitty-bridge start"), blue},
			quit,
		}
	case restartMenu:
		return t("Bridge already running", "桥接已在运行"), []setupOption{
			{"y", t("Restart now", "立即重启"), t("Apply all enabled connections and show QR", "应用所有已启用的连接并显示配对码"), warn},
			{"n", t("Save for later", "仅保存配置"), t("Apply later with kitty-bridge restart", "稍后运行 kitty-bridge restart 生效"), blue},
			{"r", t("Keep running", "继续运行"), t("Use current QR without saving changes", "使用当前配对码，不保存更改"), accent},
			quit,
		}
	case pairMenu:
		return t("Bridge running in another process", "桥接已在其他进程中运行"), []setupOption{
			{"y", t("Done", "完成"), t("Keep the original process running", "保持原进程运行"), accent},
			quit,
		}
	case providerMenu, tailscaleMenu, cloudflareMenu:
		opts := []setupOption{{"r", t("Recheck", "重新检查"), t("Continue when ready", "就绪后继续"), accent}}
		switch p.menu {
		case tailscaleMenu:
			detail := fmt.Sprintf(t("Run %s and sign in", "运行 %s 并登录"), providerCommand("tailscale up", p.color))
			opts = append(opts, setupOption{"u", t("Connect", "连接私网"), detail, blue})
		case cloudflareMenu:
			opts = append(opts, setupOption{"c", t("Create config", "新建配置"), t("Use a tunnel UUID and hostname", "输入隧道 UUID 和域名"), blue})
		}
		return t("Continue setup", "继续配置"), append(opts,
			setupOption{"p", t("Change port", "修改端口"), t("Current port ", "当前端口 ") + p.ui.port, blue},
			setupOption{"b", t("Back", "返回"), t("Configure another connection", "配置其他连接"), strong},
			quit)
	}
	lanPort := p.plan[lan].Port
	if lanPort == "" {
		lanPort = "8787"
	}
	lanDetail := fmt.Sprintf(t("HTTP · Port %s · On by default", "HTTP · 端口 %s · 默认开启"), p.ui.clean(lanPort))
	if p.plan[lan].Disabled {
		lanDetail = fmt.Sprintf(t("HTTP · Port %s", "HTTP · 端口 %s"), p.ui.clean(lanPort))
	}
	lanDetail += t("\nTrusted networks only · All interfaces", "\n仅限可信局域网 · 监听所有网络接口")
	option := func(key string, mode connection, detail string) setupOption {
		name, color := p.ui.connectionLabel(mode)
		return setupOption{key, name, detail, color}
	}
	lastAction := setupOption{"c", t("Continue", "继续"), t("Review connections", "确认连接配置"), accent}
	if p.fromUI {
		lastAction = setupOption{"b", t("Back", "返回"), t("Return to QR code", "返回配对码界面"), dim}
	}
	opts := []setupOption{
		option("1", tailnet, t("Private HTTPS · Tailscale account\nInstall on phone and computer", "私网 HTTPS · 需要 Tailscale 账号\n手机和电脑都要安装并加入同一私网")),
		option("2", namedTunnel, t("Fixed public HTTPS · Cloudflare account\nDomain managed by Cloudflare required", "固定公网 HTTPS · 需要 Cloudflare 账号\n域名须由 Cloudflare 托管")),
		option("3", quickTunnel, t("Temporary public HTTPS · URL changes\nNo account or domain required", "临时公网 HTTPS · 免账号和域名\n重启后地址会变化")),
		option("4", lan, lanDetail),
		lastAction,
	}
	return t("Configure connections", "配置连接"), opts
}

func (p *setupPrompt) View() tea.View {
	t := p.ui.t
	style := func(s lg.Style, text string) string {
		if !p.color {
			return text
		}
		return s.Render(text)
	}
	title, options := p.options()
	step := "[3/4]"
	if p.menu == kittyMenu || p.menu == confirmKittyMenu {
		step = "[1/4]"
	} else if p.menu == connectionMenu || (p.menu >= providerMenu && p.menu <= editMenu) {
		step = "[2/4]"
	}
	nameWidth := 0
	for _, opt := range options {
		nameWidth = max(nameWidth, lg.Width(opt.name))
	}
	w := max(1, p.width-1)
	heading := style(accent, step) + " " + style(strong, title)
	if p.fromUI {
		heading = style(strong, title)
	}
	lines := []string{
		heading,
		style(dim, t("Use ↑/↓ to choose, Enter to confirm.", "用 ↑/↓ 选择，按 Enter 确认。")),
		"",
	}
	if p.menu == kittyMenu || p.menu == confirmKittyMenu {
		lines[1] = style(dim, t("↑/↓ Move   Enter Confirm   L 中文", "↑/↓ 移动   Enter 确认   L English"))
		lines = append(lines, p.ui.kittyDetails(p.kitty), "")
	} else if p.menu == connectionMenu {
		if p.fromUI {
			lines[1] = style(dim, t("↑/↓ Move   Space Toggle   1–4 / Enter Edit   B / Esc Back", "↑/↓ 移动   空格 开关   1–4 / Enter 编辑   B / Esc 返回"))
		} else {
			lines[1] = style(dim, t("↑/↓ Move   Space Toggle   Enter Edit   C Continue   Q Cancel", "↑/↓ 移动   空格 开关   Enter 编辑   C 继续   Q 取消"))
		}
		lines[2] = style(dim, t("Enabled connections run together. Your phone tries LAN first, then 1–3.", "已启用的连接会同时运行。手机优先尝试局域网，再依次尝试 1–3。"))
		lines = append(lines, "")
	}
	for i, opt := range options {
		if p.menu == connectionMenu && (opt.key == "c" || opt.key == "b") {
			lines = append(lines, "")
		}
		marker := "  "
		name := style(strong, opt.name)
		if i == p.selected {
			marker = style(opt.color, "› ")
			name = style(opt.color, opt.name)
		}
		key := style(opt.color, strings.ToUpper(opt.key))
		label := marker + key + "  " + name
		col := 5 + nameWidth + 2
		if p.menu == connectionMenu && opt.key != "c" && opt.key != "b" {
			state := style(dim, t("[off]", "[关]"))
			if p.plan.enabled(connectionOrder[i]) || (connectionOrder[i] == lan && !p.plan[lan].Disabled) {
				state = style(accent, t("[on] ", "[开]"))
			}
			label += strings.Repeat(" ", nameWidth-lg.Width(opt.name)+1) + state
			col += lg.Width(state) + 1
		}
		if w-col < 26 {
			lines = append(lines, label)
			col = 5
			label = ""
		}
		indent := strings.Repeat(" ", col)
		detail := opt.detail
		if lg.Width(detail) > w-col && !strings.Contains(detail, "\n") {
			detail = strings.Replace(detail, " · ", "\n", 1)
		}
		detail = lg.Wrap(detail, max(1, w-col), "")
		prefix := label + strings.Repeat(" ", col-lg.Width(label))
		detailStyle := dim
		if i == p.selected && p.menu != connectionMenu {
			detailStyle = opt.color
		}
		for line := range strings.SplitSeq(detail, "\n") {
			lines = append(lines, prefix+style(detailStyle, line))
			prefix = indent
		}
	}
	if p.menu == connectionMenu {
		lines = append(lines, "")
		if p.selected == 0 {
			lines = append(lines, style(strong, t("Install Tailscale", "安装 Tailscale"))+"  "+tailscaleInstallLink(p.color))
		}
		if p.selected == 1 && p.ui.named.Name != "" {
			lines = append(lines, style(warn, "https://"+p.ui.named.Hostname))
		}
	}
	return tea.NewView(lg.Wrap(strings.Join(lines, "\n"), w, ""))
}
