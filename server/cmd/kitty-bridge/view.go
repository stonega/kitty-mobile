package main

import (
	"fmt"
	"image"
	"strings"
	"time"

	tea "charm.land/bubbletea/v2"
	lg "charm.land/lipgloss/v2"
)

var (
	accent = lg.NewStyle().Bold(true).Foreground(lg.Color("#19BDA8"))
	dim    = lg.NewStyle().Foreground(lg.Color("#8190A3"))
	warn   = lg.NewStyle().Bold(true).Foreground(lg.Color("#E9A344"))
	strong = lg.NewStyle().Bold(true)
	blue   = strong.Foreground(lg.Color("#63A9F6"))
	badge  = lg.NewStyle().Bold(true).Background(lg.Color("#19BDA8")).Foreground(lg.Color("#081E23"))
)

func (m *uiModel) t(en, zh string) string {
	if m.zh {
		return zh
	}
	return en
}

func (m *uiModel) title(c connection) string {
	switch c {
	case remoteURL:
		return m.t("Remote", "远程连接")
	case lan:
		return m.t("Same Wi-Fi", "同一 Wi-Fi")
	case quickTunnel:
		return m.t("Cloudflare · Quick Tunnel", "Cloudflare · 临时隧道")
	case namedTunnel:
		return m.t("Cloudflare · Named Tunnel", "Cloudflare · 固定域名")
	case tailnet:
		return m.t("Tailscale · private", "Tailscale · 私网")
	default:
		return m.t("This computer only", "仅限本机")
	}
}

func (m *uiModel) connectionLabel(c connection) (string, lg.Style) {
	switch c {
	case tailnet:
		return "Tailscale", accent
	case namedTunnel, quickTunnel:
		return m.title(c), warn
	case lan:
		return "LAN · " + m.title(c), blue
	default:
		return m.title(c), strong
	}
}

func (m *uiModel) description(c connection) string {
	switch c {
	case lan:
		return m.t("Direct HTTP on trusted Wi-Fi. No account needed.", "可信局域网内通过 HTTP 直连，免注册。")
	case quickTunnel:
		return m.t("Enter starts a public HTTPS tunnel. No account needed. The URL changes each time.", "按 Enter 启动临时公网 HTTPS 隧道。免注册、免域名。每次启动后需重新扫码。")
	case namedTunnel:
		if m.named.Name != "" {
			address := "https://" + m.named.Hostname
			if m.namedRunning {
				return address + "\n" + m.t("Enter shows the pairing QR.", "按 Enter 显示配对码。")
			}
			return address + "\n" + m.t("Enter starts all public routes in this tunnel.", "按 Enter 启动此隧道中的所有公网转发规则。")
		}
		return m.t("Public HTTPS with your domain. Configure a Cloudflare tunnel first.", "使用自己的公网域名，需提前配置 Cloudflare 命名隧道。")
	case tailnet:
		return m.t("Stable HTTPS. Sign in to Tailscale on both devices.", "固定 HTTPS 地址。两端需安装 Tailscale 并登录同一私网。")
	default:
		return m.t("Loopback HTTP for a proxy you manage. No phone QR.", "只监听本机回环地址，适合自有代理，不生成配对码。")
	}
}

func rule(w int) string { return dim.Render(strings.Repeat("─", max(0, w))) }

func spread(left, right string, w int) string {
	gap := w - lg.Width(left) - lg.Width(right)
	if gap < 1 {
		return left
	}
	return left + strings.Repeat(" ", gap) + right
}

func (m *uiModel) pickerView(w int) string {
	rows := []string{}
	for c := lan; c < phoneModes; c++ {
		key, title := fmt.Sprint(c+1), m.title(c)
		name := fmt.Sprintf(" %s  %s ", key, title)
		line := "   " + strong.Render(name)
		if c == m.mode {
			line = accent.Render(" › ") + badge.Render(name)
		}
		var label string
		switch c {
		case lan:
			label = dim.Render(m.t("Local network", "局域网"))
		case quickTunnel, namedTunnel:
			label = accent.Render(m.t("No account", "免注册"))
			if c == namedTunnel {
				label = dim.Render(m.t("Set up first", "需配置"))
				if m.named.Name != "" {
					label = accent.Render(m.t("Configured", "已配置"))
				}
			}
			if !m.hasCF {
				label = warn.Render(m.t("Need cloudflared", "需安装 cloudflared"))
			}
		case tailnet:
			label = dim.Render(m.t("Existing account", "已有账号"))
			if !m.hasTS {
				label = dim.Render(m.t("Not installed", "未安装"))
			}
		}
		if (c == lan && m.lanRunning) || (c == namedTunnel && m.namedRunning) {
			label = accent.Render(m.t("● Running", "● 已在运行"))
		}
		rows = append(rows, spread(line, label, w))
	}
	rows = append(rows, "    "+accent.Render("A")+"  "+strong.Render(m.t("Advanced settings", "高级设置")), "", m.description(m.mode))
	if m.height >= 14 && w >= 55 {
		hint := m.t("No Kitty sockets yet. Open a new Kitty process.", "尚未发现 Kitty 套接字，请打开新的 Kitty 进程。")
		if m.sockets > 0 {
			hint = fmt.Sprintf(m.t("Kitty sockets found  %d", "检测到 %d 个 Kitty 套接字"), m.sockets)
		}
		rows = append(rows, dim.Render(hint))
	}
	return strings.Join(rows, "\n")
}

func (m *uiModel) header(w int) string {
	brand := badge.Render(" =^.^= ") + strong.Render("  kitty-bridge ")
	language := dim.Render(m.t("L 中文", "L English"))
	if lg.Width(brand+language+m.version) < w {
		brand += dim.Render(m.version)
	}
	return spread(brand, language, w)
}

var maintenanceChoices = [...]struct{ action, en, zh string }{
	{reinstall, "Reinstall this build, keep settings", "重装当前版本，保留配置"},
	{serviceOnly, "Remove the background service only", "仅移除后台服务"},
	{resetConfig, "Back up and reset settings, keep the program", "备份并重置配置，保留程序"},
	{uninstall, "Uninstall, keep settings and pairing", "卸载，保留配置和配对"},
	{purge, "Uninstall and permanently delete settings", "卸载并永久删除配置"},
}

func (m *uiModel) panel(w int) (string, string) {
	t := m.t
	switch m.page {
	case picker:
		if w < 60 {
			return m.pickerView(w), t("↑↓  Enter   P Port   Q Quit", "↑↓  Enter   P 端口   Q 退出")
		}
		return m.pickerView(w), t("↑↓ / 1–4 Select   Enter Start   P Port   R Check   Q Quit", "↑↓ / 1–4 选择   Enter 确定   P 端口   R 检查   Q 退出")
	case advanced:
		body := strong.Render(t("Advanced settings", "高级设置")) + "\n\n" +
			accent.Render(" › ") + badge.Render(" "+m.title(localOnly)+" ") + "\n\n" +
			"http://127.0.0.1:" + m.port + "\n" + m.description(localOnly)
		if m.lanRunning || m.loopbackRunning {
			body += "\n\n" + warn.Render(t("A bridge already uses this port. Press P to choose another.", "已有桥接使用此端口。按 P 选择其他端口。"))
		}
		body += "\n\n" + accent.Render(" M  ") + strong.Render(t("Manage installation", "安装管理"))
		return body, t("Enter Start   P Port   M Manage   Esc Back   Q Quit", "Enter 启动   P 端口   M 管理   Esc 返回   Q 退出")
	case manageBridge:
		rows := []string{strong.Render(t("Manage installation", "安装管理")), ""}
		for i, item := range maintenanceChoices {
			label := t(item.en, item.zh)
			if item.action == purge {
				label = warn.Render(label)
			}
			rows = append(rows, accent.Render(fmt.Sprintf(" %d  ", i+1))+label)
		}
		return strings.Join(rows, "\n"), t("1–5 Review   Esc Back   Q Quit", "1–5 查看并确认   Esc 返回   Q 退出")
	case editPort:
		hint := t("For a named tunnel, match the port in your ingress rule. Quick Tunnel always uses a free port.", "固定域名需匹配 Cloudflare 配置中的本机端口。临时隧道始终自动选择空闲端口。")
		if m.mode == localOnly {
			hint = t("Choose a free port on 127.0.0.1 for your local client or proxy.", "请为本机客户端或代理选择 127.0.0.1 上的空闲端口。")
		}
		if m.mode == tailnet {
			hint = t("Use a free port for both the local bridge and Tailscale HTTPS. Press Enter to apply, then Enter to start. Existing services keep running.", "请选择本机桥接和 Tailscale HTTPS 都可用的端口。按 Enter 应用，再按 Enter 启动。已有服务会继续运行。")
		}
		return strong.Render(t("Bridge port", "桥接端口")) + "   " + dim.Render(t("Current ", "当前 ")+m.port) + "\n\n" +
			hint + "\n\n" +
			"  " + accent.Render(m.draftPort+"▏") + "  " + dim.Render("1–65535"), t("Enter Apply   Esc Cancel", "Enter 应用   Esc 取消")
	case starting:
		body := accent.Render(m.title(m.mode)) + "\n\n" + t("Starting the bridge…", "正在启动桥接…")
		if m.mode == quickTunnel {
			body += "\n" + t("Waiting for a temporary HTTPS address…", "正在申请临时 HTTPS 地址…")
		}
		if m.mode == tailnet {
			body += "\n" + t("Approve HTTPS if Tailscale prompts you.", "如有提示，请按下方说明启用 HTTPS。") + "\n" + m.clean(m.session.progress.tail())
		}
		return body, t("Esc Cancel   Q Quit", "Esc 取消   Q 退出")
	case confirmStop:
		return warn.Render(t("Stop sharing and change the connection?", "停止共享并更换连接方式？")) + "\n\n" +
				t("Phones will disconnect. Kitty windows and their commands keep running.", "已连接的手机将断开，Kitty 窗口及其中的命令会继续运行。"),
			t("Enter Stop & choose   Esc Resume", "Enter 停止并重选   Esc 继续")
	case stopping:
		return t("Closing connections…", "正在关闭连接…"), ""
	case failed:
		hint := t("Check the error below, then retry or choose another connection.", "请检查下方错误，重试或选择其他方式。")
		help := t("R Retry   Esc Back   Q Quit", "R 重试   Esc 返回   Q 退出")
		if m.mode == tailnet || m.mode == localOnly {
			help = t("P Change port   ", "P 更换端口   ") + help
		}
		switch {
		case m.mode == localOnly && strings.Contains(m.failure, "address already in use"):
			hint = t("Press P to select a different loopback port.", "按 P 更换本机监听端口。")
		case m.mode == tailnet && strings.Contains(m.failure, "address already in use"):
			hint = t("Port "+m.port+" is busy. Keep your current service running. Press P and enter a different port for Tailscale.", "端口 "+m.port+" 已占用。可保留当前服务，按 P 为 Tailscale 另选端口。")
			return warn.Render(t("Choose a Tailscale port", "选择 Tailscale 端口")) + "\n\n" + hint, help
		case m.mode == tailnet && strings.Contains(m.failure, "NeedsLogin"):
			hint = t("Sign in to Tailscale on both devices. On Linux, open a second terminal and run", "请在电脑和手机上登录 Tailscale。Linux 用户可在另一个终端运行") +
				"\n\n  " + providerCommand("sudo tailscale up", true) + "\n\n" + t("When both devices are in the same tailnet, press R.", "两端接入同一私网后，按 R 重试。")
		case m.mode == namedTunnel && !m.hasCF:
			hint = t("Install cloudflared to run your named tunnel, then retry.", "请先安装 cloudflared，再重试命名隧道。") + "\nhttps://github.com/cloudflare/cloudflared/releases"
		case m.mode == namedTunnel && m.named.Name == "":
			hint = t("No matching named tunnel. In ~/.cloudflared/config.yml, set tunnel and map a hostname to ", "未找到匹配的命名隧道。请在 ~/.cloudflared/config.yml 中设置 tunnel，并将域名指向 ") +
				"http://127.0.0.1:" + m.port + "\n\n" +
				t("Press Esc then P for a different port, or choose Quick Tunnel for a temporary URL.", "按 Esc 返回，按 P 修改端口，或选择临时隧道获取免注册的临时地址。") +
				"\nhttps://github.com/stonega/kitty-mobile#cloudflare-tunnel"
		case m.mode == lan && m.loopbackRunning && strings.Contains(m.failure, "address already in use"):
			hint = t("kitty-bridge is running on port "+m.port+" for local access only. Press Esc then P to choose a separate Wi-Fi port.", "kitty-bridge 正在使用端口 "+m.port+"，仅监听本机。按 Esc 返回，按 P 为局域网连接另选端口。")
		case (m.lanRunning || m.loopbackRunning) && strings.Contains(m.failure, "address already in use"):
			hint = t("kitty-bridge is already using port "+m.port+" in a different mode. Press Esc to select a running connection or P in the menu to change ports.", "kitty-bridge 已在其他模式下使用端口 "+m.port+"。按 Esc 返回选择已运行的连接，或在菜单按 P 修改端口。")
		case m.mode == namedTunnel && strings.Contains(m.failure, "address already in use"):
			hint = t("Port "+m.port+" is in use. Check kitty-bridge -service-status before starting a second tunnel.", "端口 "+m.port+" 已占用。请运行 kitty-bridge -service-status 检查后台是否已启用隧道，避免重复启动。")
		case strings.Contains(m.failure, "address already in use"):
			hint = t("Port "+m.port+" is busy. Go back and press P to change ports, or check kitty-bridge -service-status.", "端口 "+m.port+" 已占用。返回后按 P 换端口，或运行 kitty-bridge -service-status。")
		case m.mode == quickTunnel && !m.hasCF:
			hint = t("Install cloudflared, then retry. No Cloudflare account is needed.", "先安装 cloudflared，再重试。无需注册 Cloudflare 账号。") + "\nhttps://github.com/cloudflare/cloudflared/releases"
		case m.mode == tailnet:
			hint = t("Both devices need the same tailnet. For remote access without an account, go back and choose Quick Tunnel.", "两端需要接入同一 Tailscale 私网。想免注册跨网访问，请返回选择临时隧道。")
		}
		return warn.Render(t("Could not connect", "连接失败")) + "   " + m.title(m.mode) + "\n\n" + hint + "\n\n" + dim.Render(m.failure), help
	}
	return "", ""
}

func (m *uiModel) status(w int) string {
	t := m.t
	if m.page == pairExisting {
		title := "● " + m.title(m.mode) + t(" already running", "已在运行")
		if m.mode == lan {
			title = t("● Wi-Fi bridge already running", "● 局域网桥接已在运行")
			if m.info.pair.URL == "" {
				return lg.Wrap(accent.Render(title)+"\n\n"+t("No LAN address found. Connect to Wi-Fi, then return and retry.", "未检测到局域网地址。请连接 Wi-Fi，返回后重试。"), w, "")
			}
		}
		return lg.Wrap(accent.Render(title)+"\n\n"+
			m.info.pair.URL+"\n\n"+
			t("Press P to show or hide the pairing QR. This screen closes after one minute. Leaving keeps the bridge running.", "按 P 显示或隐藏配对码。此页面一分钟后自动关闭。返回或退出不会停止已有桥接。")+"\n\n"+
			warn.Render(t("Keep this QR private.", "请勿分享此二维码。")), w, "")
	}
	state := t("Waiting for phone", "等待手机配对")
	if m.authenticated {
		state = t("Client verified", "已验证客户端")
	}
	if m.mode == localOnly {
		state = t("Local access", "仅限本机")
	}
	elapsed := max(time.Duration(0), m.now.Sub(m.info.started)).Truncate(time.Second)
	rows := []string{
		"=^.^=  " + strong.Render("kitty-bridge") + "   " + accent.Render("● "+t("Running", "运行中")) + "   " + elapsed.String(),
		strong.Render(m.title(m.mode)),
	}
	if m.info.pair.URL != "" {
		rows = append(rows, m.info.pair.URL, accent.Render(state))
	} else if m.mode == lan {
		rows = append(rows, warn.Render(t("No LAN address found.", "未检测到局域网地址。")), t("Connect to Wi-Fi and retry.", "请连接 Wi-Fi 后重试。"))
	} else {
		rows = append(rows, "http://"+m.info.addr, t("Loopback only. No phone QR.", "仅本机可用，不生成配对码。"))
	}
	rows = append(rows, fmt.Sprintf(t("Kitty sockets  %d   Live streams  %d", "Kitty 套接字  %d   终端连接  %d"), m.sockets, m.streams))
	if m.sockets == 0 {
		rows = append(rows, dim.Render(t("Open a new Kitty process.", "请打开新的 Kitty 进程。")))
	}
	return lg.Wrap(strings.Join(rows, "\n"), w, "")
}

func (m *uiModel) liveHelp() string {
	t := m.t
	help := t("M Change   Q Stop", "M 切换   Q 停止")
	if m.page == pairExisting {
		help = t("Esc Back   Q Quit", "Esc 返回   Q 退出")
	}
	if m.qr != "" {
		p := t("P Hide QR", "P 隐藏")
		if m.hidden {
			p = t("P Show QR", "P 显示")
		}
		help = p + "   " + help
	}
	return help
}

func (m *uiModel) pairingDetails(w int) string {
	t := m.t
	step := func(num, label string) string { return accent.Render(num) + "  " + label }
	key := func(k, label string) string { return strong.Render(k) + " " + dim.Render(label) }
	route := strings.TrimPrefix(strings.TrimPrefix(m.info.pair.URL, "https://"), "http://")
	lines := []string{
		spread(accent.Render("KITTY MOBILE"), accent.Render(t("● Ready", "● 已就绪")), w),
		"", strong.Render(t("Pair your phone", "手机配对")), "",
		step("1", t("Settings → Add Server", "设置 → 新增服务器")),
		step("2", t("Scan the pairing QR", "扫描配对二维码")),
		step("3", t("Tap Test & Add", "点击测试并添加")),
		"", rule(w), strong.Render(m.title(m.mode)), dim.Render(route),
	}
	if m.page == pairExisting {
		lines = append(lines, t("The bridge stays running.", "退出后桥接仍会运行。"))
	} else if m.sockets == 0 {
		lines = append(lines, t("Open a new Kitty process.", "请打开新的 Kitty 进程。"))
	}
	change, quit := key("M", t("Change", "切换")), key("Q", t("Stop", "停止"))
	if m.page == pairExisting {
		change, quit = key("Esc", t("Back", "返回")), key("Q", t("Quit", "退出"))
	}
	lines = append(lines, "", warn.Render(t("Keep this code private.", "请勿分享此二维码。")), "",
		spread(key("P", t("Hide QR", "隐藏")), change+"   "+quit, w))
	return lg.Wrap(strings.Join(lines, "\n"), w, "")
}

func (m *uiModel) pairingView(w, h int) tea.View {
	const gap = 3
	qw, qh := lg.Width(m.qr), lg.Height(m.qr)
	var picture *tea.Image
	if m.qrImage != nil {
		cellW, cellH := max(1, m.imageSupport.CellWidth), max(1, m.imageSupport.CellHeight)
		cols := min(42, w, h*cellH/cellW)
		if w-gap-28 >= 32 {
			cols = min(cols, w-gap-28)
		}
		// Leave at least three physical pixels per module after scaling.
		if cols*cellW >= 3*(17+4*int(pictureVersion)+8) {
			qw, qh = cols, (cols*cellW+cellH-1)/cellH
			picture = &tea.Image{Image: m.qrImage, Width: qw, Height: qh, Fit: tea.FitStretch}
		}
	}
	if qw > w || qh > h {
		msg := fmt.Sprintf(m.t("Enlarge terminal to %d × %d for the QR code.", "请放大终端至 %d × %d 以完整显示二维码。"), qw, qh)
		body := lg.Wrap(warn.Render(msg)+"\n\n"+m.info.pair.URL+"\n\n"+m.liveHelp(), w, "")
		return tea.NewView(lg.NewStyle().MaxWidth(w).MaxHeight(h).Render(body))
	}
	var code string
	var v tea.View
	if picture != nil {
		// Inline images cover existing cells, so reserve exactly their box.
		code = strings.TrimSuffix(strings.Repeat(strings.Repeat(" ", qw)+"\n", qh), "\n")
		v.Images = []tea.Image{*picture}
	} else {
		code = lg.NewStyle().Foreground(paper).Background(ink).Render(m.qr)
	}
	v.Content = code
	if side := w - qw - gap; side >= 28 {
		details := m.pairingDetails(min(40, side))
		if dh := lg.Height(details); dh <= h {
			if picture != nil && dh > qh {
				v.Images[0].Y = (dh - qh) / 2
			}
			v.Content = lg.JoinHorizontal(lg.Center, code, strings.Repeat(" ", gap), details)
			return v
		}
	}
	help := lg.Wrap(dim.Render(m.liveHelp()), w, "")
	if h >= qh+lg.Height(help)+1 {
		v.Content += "\n\n" + help
	} else if h > qh {
		v.Content += "\n" + dim.Render(m.t("P Hide QR   Q Quit", "P 隐藏   Q 退出"))
	}
	return v
}

func (m *uiModel) View() tea.View {
	if m.page == exiting {
		return tea.NewView("")
	}
	w, h := max(1, m.width), max(1, m.height)
	var content string
	if m.page == online || m.page == pairExisting {
		w = min(96, w)
		if m.qr != "" && !m.hidden {
			v := m.pairingView(w, h)
			if len(v.Images) > 0 && m.blink.index%2 == 1 {
				v.Images = append(v.Images, m.closedEyes(v.Images[0]))
			}
			return v
		}
		content = m.status(w) + "\n\n" + dim.Render(lg.Wrap(m.liveHelp(), w, ""))
	} else {
		width := min(74, max(1, w-4))
		body, help := m.panel(width)
		body = lg.Wrap(body, width, "")
		foot := lg.Wrap(dim.Render(help), width, "")
		head := m.header(width) + "\n" + rule(width) + "\n"
		if h < 12 {
			head = ""
		}
		room := max(1, h-strings.Count(head, "\n")-lg.Height(foot))
		content = head + lg.NewStyle().MaxWidth(width).MaxHeight(room).Render(body) + "\n" + foot
	}
	content = lg.NewStyle().MaxWidth(w).MaxHeight(h).Render(content)
	return tea.NewView(content)
}

// The overlay snaps to the surrounding terminal cells. The base placement
// stays on screen and only a tiny patch is uploaded for each blink.
func (m *uiModel) closedEyes(base tea.Image) tea.Image {
	side := m.qrImage.Rect.Dx()
	eyes := eyeStrip(side)
	cells := image.Rect(eyes.Min.X*base.Width/side, eyes.Min.Y*base.Height/side,
		(eyes.Max.X*base.Width+side-1)/side, (eyes.Max.Y*base.Height+side-1)/side)
	pixels := image.Rect(cells.Min.X*side/base.Width, cells.Min.Y*side/base.Height,
		(cells.Max.X*side+base.Width-1)/base.Width, (cells.Max.Y*side+base.Height-1)/base.Height)
	return tea.Image{Image: eyePatch(m.qrImage, pixels, true), X: base.X + cells.Min.X, Y: base.Y + cells.Min.Y,
		Width: cells.Dx(), Height: cells.Dy(), Fit: tea.FitStretch}
}
