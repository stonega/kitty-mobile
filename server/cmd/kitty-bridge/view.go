package main

import (
	"fmt"
	"image"
	"slices"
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

func (m *uiModel) shortLabel(c connection) (string, lg.Style) {
	switch c {
	case lan:
		return m.t("LAN", "局域网"), blue
	case tailnet:
		return "Tailscale", accent
	case namedTunnel:
		return m.t("CF Named", "CF 固定域名"), warn
	case quickTunnel:
		return m.t("CF Quick", "CF 临时隧道"), warn
	case remoteURL:
		return m.t("Remote", "远程"), strong
	default:
		return m.t("Local", "本机"), dim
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

func rule(w int) string { return dim.Render(strings.Repeat("─", max(0, w))) }

func spread(left, right string, w int) string {
	gap := w - lg.Width(left) - lg.Width(right)
	if gap < 1 {
		return left
	}
	return left + strings.Repeat(" ", gap) + right
}

func keyHint(k, label string) string {
	return strong.Render(k) + " " + dim.Render(label)
}

func (m *uiModel) header(w int) string {
	brand := badge.Render(" =^.^= ") + strong.Render("  kitty-bridge ")
	if m.version != "" && w >= 52 {
		brand += dim.Render(m.version)
	}
	var state string
	switch {
	case m.isRunning():
		state = accent.Render(m.t("● Running", "● 运行中"))
	case m.isStarting():
		state = warn.Render(m.t("● Starting…", "● 启动中…"))
	default:
		state = dim.Render(m.t("○ Stopped", "○ 已停止"))
	}
	right := state + "   " + dim.Render(m.t("L 中文", "L English"))
	if lg.Width(brand)+lg.Width(right)+2 > w {
		right = state
	}
	return spread(brand, right, w)
}

var maintenanceChoices = [...]struct{ action, en, zh string }{
	{reinstall, "Reinstall this build, keep settings", "重装当前版本，保留配置"},
	{resetConfig, "Back up and reset settings, keep the program", "备份并重置配置，保留程序"},
	{uninstall, "Uninstall, keep settings and pairing", "卸载，保留配置和配对"},
	{purge, "Uninstall and permanently delete settings", "卸载并永久删除配置"},
}

func (m *uiModel) sortedRoutes() []liveRoute {
	routes := slices.Clone(m.routes)
	slices.SortStableFunc(routes, func(a, b liveRoute) int {
		return phonePriority(a.mode) - phonePriority(b.mode)
	})
	return routes
}

type displayedRow struct {
	mode    connection
	url     string
	pending *connectionStatus
}

func (m *uiModel) displayRows() []displayedRow {
	var rows []displayedRow
	for _, r := range m.sortedRoutes() {
		if r.url == "" {
			continue
		}
		rows = append(rows, displayedRow{mode: r.mode, url: r.url})
	}
	for _, st := range m.pendingStatuses() {
		s := st
		rows = append(rows, displayedRow{mode: s.Mode, pending: &s})
	}
	slices.SortStableFunc(rows, func(a, b displayedRow) int {
		return phonePriority(a.mode) - phonePriority(b.mode)
	})
	return rows
}

func (m *uiModel) displayedModes() []connection {
	if m.isRunning() || m.isStarting() {
		rows := m.displayRows()
		modes := make([]connection, 0, len(rows))
		for _, r := range rows {
			mode := r.mode
			if mode == remoteURL {
				mode = namedTunnel
			}
			modes = append(modes, mode)
		}
		return modes
	}
	modes := make([]connection, 0, len(m.saved))
	for _, c := range m.saved {
		modes = append(modes, c.Mode)
	}
	return modes
}

func (m *uiModel) displayedModeAt(idx int) (connection, bool) {
	modes := m.displayedModes()
	if idx < 0 || idx >= len(modes) {
		return 0, false
	}
	return modes[idx], true
}

func (m *uiModel) statusSummaryLines() []string {
	t := m.t
	var lines []string
	if m.sockets > 0 {
		lines = append(lines, dim.Render(t("Kitty      ", "Kitty      "))+accent.Render(fmt.Sprintf(t("%d socket(s) ready", "%d 个套接字已就绪"), m.sockets)))
	} else {
		lines = append(lines, dim.Render(t("Kitty      ", "Kitty      "))+warn.Render(t("No sockets — open a new Kitty window", "未检测到套接字 — 请新开一个 Kitty 窗口")))
	}
	if m.autostartEnabled() {
		lines = append(lines, dim.Render(t("Autostart  ", "开机自启   "))+accent.Render(t("Enabled", "已开启")))
	} else {
		lines = append(lines, dim.Render(t("Autostart  ", "开机自启   "))+warn.Render(t("Off (press M → 1 to enable)", "未开启（按 M → 1 开启）")))
	}
	return lines
}

func (m *uiModel) statusDetail(st connectionStatus) string {
	t := m.t
	if st.State == statusRetrying {
		rem := 0
		if st.RetryAt > 0 {
			rem = int(time.Until(time.Unix(st.RetryAt, 0)).Round(time.Second) / time.Second)
		}
		switch st.Reason {
		case statusReasonRateLimit:
			if rem > 0 {
				return fmt.Sprintf(t("rate limited (429), retrying in %ds…", "触发限流 (429)，%d 秒后重试…"), rem)
			}
			return t("rate limited (429), retrying…", "触发限流 (429)，重试中…")
		case statusReasonTimeout:
			if rem > 0 {
				return fmt.Sprintf(t("slow network, retrying in %ds…", "网络较慢超时，%d 秒后重试…"), rem)
			}
			return t("slow network, retrying…", "网络较慢超时，重试中…")
		case statusReasonMissing:
			return t("missing tool, retrying…", "缺少依赖工具，重试中…")
		default:
			if rem > 0 {
				return fmt.Sprintf(t("retrying in %ds…", "连接重试中（%d 秒后）…"), rem)
			}
			return t("retrying…", "重试中…")
		}
	}
	switch st.Reason {
	case statusReasonRateLimit:
		return t("retrying after 429…", "限流后重试中…")
	case statusReasonTimeout:
		return t("retrying (slow network)…", "网络较慢，重试中…")
	default:
		return t("starting…", "启动中…")
	}
}

func (m *uiModel) routeLines(w int) []string {
	t := m.t
	rows := m.displayRows()
	heading := strong.Render(t("Connections", "当前连接")) + " " + dim.Render(t("(phone order)", "（手机连接顺序）"))
	if name := m.clean(strings.ReplaceAll(m.info.pair.Name, "\n", " ")); name != "" {
		heading = strong.Render(name) + dim.Render(" · ") + dim.Render(t("phone order", "手机优先顺序"))
	}
	lines := []string{heading}
	labelWidth := 0
	for _, r := range rows {
		label, _ := m.shortLabel(r.mode)
		labelWidth = max(labelWidth, lg.Width(label))
	}
	for i, r := range rows {
		label, tint := m.shortLabel(r.mode)
		prefix := fmt.Sprintf("%d  ", i+1)
		pad := strings.Repeat(" ", max(1, labelWidth-lg.Width(label)+2))
		var detail string
		if r.pending != nil {
			detail = dim.Render(m.statusDetail(*r.pending))
		} else {
			detail = m.clean(r.url)
		}
		row := tint.Render(prefix+label) + pad + detail
		if lg.Width(row) > w {
			if r.pending != nil {
				lines = append(lines, tint.Render(prefix+label), "   "+detail)
			} else {
				lines = append(lines, tint.Render(prefix+label), "   "+dim.Render(detail))
			}
		} else {
			lines = append(lines, row)
		}
	}
	return lines
}

func (m *uiModel) pairingDetails(w int) string {
	t := m.t
	lines := m.routeLines(w)
	lines = append(lines, "", rule(w))
	lines = append(lines, m.statusSummaryLines()...)
	lines = append(lines, "",
		dim.Render(t("Scan in Kitty Mobile → Settings → Add Server", "打开 Kitty Mobile → 设置 → 新增服务器 扫码")),
		warn.Render(t("Keep this QR private.", "请勿分享此二维码。")),
	)
	return lg.Wrap(strings.Join(lines, "\n"), w, "")
}

func (m *uiModel) homeFooter(w int) string {
	t := m.t
	var parts []string
	if n := len(m.displayedModes()); n > 0 {
		numHint := "1"
		if n > 1 {
			numHint = fmt.Sprintf("1–%d", min(n, 4))
		}
		parts = append(parts, keyHint(numHint, t("Edit", "编辑")))
	}
	if m.isRunning() {
		parts = append(parts, keyHint("C", t("Connections", "所有连接")))
		if m.hidden {
			parts = append(parts, keyHint("P", t("Show QR", "显示码")))
		} else {
			parts = append(parts, keyHint("P", t("Hide QR", "隐藏码")))
		}
		parts = append(parts,
			keyHint("S", t("Stop", "停止")),
			keyHint("M", t("Manage", "管理")),
			keyHint("Q", t("Quit", "退出")),
		)
	} else if m.isStarting() {
		parts = append(parts,
			keyHint("C", t("Connections", "所有连接")),
			keyHint("S", t("Stop", "停止")),
			keyHint("M", t("Manage", "管理")),
			keyHint("Q", t("Quit", "退出")),
		)
	} else if len(m.saved) > 0 {
		parts = append(parts,
			keyHint("Enter/S", t("Start bridge", "启动桥接")),
			keyHint("C", t("Connections", "所有连接")),
			keyHint("M", t("Manage", "管理")),
			keyHint("Q", t("Quit", "退出")),
		)
	} else {
		parts = append(parts,
			keyHint("Enter/C", t("Configure connections", "配置连接")),
			keyHint("M", t("Manage", "管理")),
			keyHint("Q", t("Quit", "退出")),
		)
	}
	return lg.Wrap(strings.Join(parts, "   "), w, "")
}

func (m *uiModel) stoppedBody(w int) string {
	t := m.t
	var lines []string
	if len(m.saved) > 0 {
		lines = append(lines, strong.Render(t("Bridge is stopped", "桥接未运行")), "")
		lines = append(lines, dim.Render(t("Saved connections:", "已保存的连接：")))
		for i, c := range m.saved {
			label, tint := m.connectionLabel(c.Mode)
			detail := ""
			switch c.Mode {
			case namedTunnel:
				if c.Named.Hostname != "" {
					detail = "  https://" + m.clean(c.Named.Hostname)
				}
			case quickTunnel:
				detail = t("  temporary URL", "  临时公网地址")
			default:
				detail = fmt.Sprintf(t("  port %s", "  端口 %s"), m.clean(c.Port))
			}
			lines = append(lines, fmt.Sprintf("  %d  %s%s", i+1, tint.Render(label), dim.Render(detail)))
		}
		lines = append(lines, "", rule(w))
		lines = append(lines, m.statusSummaryLines()...)
		lines = append(lines, "", accent.Render(t("Press Enter or S to start, or C to update connections.", "按 Enter 或 S 启动桥接，按 C 更新连接配置。")))
	} else {
		lines = append(lines, strong.Render(t("Welcome to kitty-bridge", "欢迎使用 kitty-bridge")), "")
		lines = append(lines, t("No connections are configured yet.", "尚未配置任何连接。"))
		lines = append(lines, dim.Render(t("Set up LAN, Tailscale, or Cloudflare to pair your phone with Kitty.", "配置局域网、Tailscale 或 Cloudflare 连接，即可用手机控制 Kitty。")))
		lines = append(lines, "", rule(w))
		lines = append(lines, m.statusSummaryLines()...)
		lines = append(lines, "", accent.Render(t("Press Enter or C to configure connections.", "按 Enter 或 C 开始配置连接。")))
	}
	return lg.Wrap(strings.Join(lines, "\n"), w, "")
}

func (m *uiModel) startingBody(w int) string {
	t := m.t
	lines := []string{strong.Render(t("Starting bridge…", "正在启动桥接…")), ""}
	lines = append(lines, m.routeLines(w)...)
	lines = append(lines, "", rule(w))
	lines = append(lines, m.statusSummaryLines()...)
	lines = append(lines, "", dim.Render(t("The pairing QR will appear once a connection is ready.", "任意连接就绪后将自动显示配对二维码。")))
	return lg.Wrap(strings.Join(lines, "\n"), w, "")
}

func (m *uiModel) hiddenBody(w int) string {
	t := m.t
	lines := []string{dim.Render(t("QR code hidden (press P to show)", "配对二维码已隐藏（按 P 显示）")), ""}
	lines = append(lines, m.routeLines(w)...)
	lines = append(lines, "", rule(w))
	lines = append(lines, m.statusSummaryLines()...)
	lines = append(lines, "", dim.Render(t("Quitting keeps the background bridge running.", "退出此界面不会停止后台桥接。")))
	return lg.Wrap(strings.Join(lines, "\n"), w, "")
}

func (m *uiModel) pairingView(w, h int) tea.View {
	const gap = 3
	head := m.header(w) + "\n" + rule(w)
	foot := rule(w) + "\n" + m.homeFooter(w)
	headerRows := lg.Height(head)
	footerRows := lg.Height(foot)
	bodyH := max(1, h-headerRows-footerRows-2) // 1 blank/newline above and below body

	qw, qh := lg.Width(m.qr), lg.Height(m.qr)
	var picture *tea.Image
	if m.qrImage != nil {
		cellW, cellH := max(1, m.imageSupport.CellWidth), max(1, m.imageSupport.CellHeight)
		cols := min(40, w, bodyH*cellH/cellW)
		if w-gap-34 >= 28 {
			cols = min(cols, w-gap-34)
		}
		// Leave at least three physical pixels per module after scaling.
		if cols*cellW >= 3*(17+4*int(pictureVersion)+8) {
			qw, qh = cols, (cols*cellW+cellH-1)/cellH
			picture = &tea.Image{Image: m.qrImage, Width: qw, Height: qh, Fit: tea.FitStretch}
		}
	}
	if qw > w || qh > bodyH {
		msg := fmt.Sprintf(m.t("Enlarge terminal to %d × %d for the QR code.", "请放大终端至 %d × %d 以完整显示二维码。"), qw, qh+headerRows+footerRows+2)
		body := lg.Wrap(warn.Render(msg)+"\n\n"+strings.Join(m.routeLines(w), "\n"), w, "")
		content := head + "\n" + body + "\n" + foot
		return tea.NewView(lg.NewStyle().MaxWidth(w).MaxHeight(h).Render(content))
	}

	var code string
	var v tea.View
	if picture != nil {
		// Inline images cover existing cells, so reserve exactly their box.
		code = strings.TrimSuffix(strings.Repeat(strings.Repeat(" ", qw)+"\n", qh), "\n")
		picture.Y = headerRows
		v.Images = []tea.Image{*picture}
	} else {
		code = lg.NewStyle().Foreground(paper).Background(ink).Render(m.qr)
	}

	body := code
	if side := w - qw - gap; side >= 30 {
		details := m.pairingDetails(min(50, side))
		if dh := lg.Height(details); dh <= bodyH {
			if picture != nil && dh > qh {
				v.Images[0].Y = headerRows + (dh-qh)/2
			}
			body = lg.JoinHorizontal(lg.Center, code, strings.Repeat(" ", gap), details)
		}
	}
	v.Content = head + "\n" + body + "\n" + foot
	return v
}

func (m *uiModel) panel(w int) (string, string) {
	t := m.t
	switch m.page {
	case confirmStop:
		body := warn.Render(t("Stop the background bridge?", "停止后台桥接？")) + "\n\n" +
			t("Phones will disconnect. Kitty windows and their commands keep running.", "已连接的手机将断开，Kitty 窗口及其中的命令会继续运行。")
		help := keyHint("Enter/Y", t("Stop bridge", "停止桥接")) + "   " + keyHint("Esc/N", t("Cancel", "取消"))
		return body, help
	case manageBridge:
		autostartLabel := t("Enable login autostart (systemd/launchd)", "开启开机自启 (systemd/launchd)")
		if m.autostartEnabled() {
			autostartLabel = t("Disable login autostart", "关闭开机自启")
		}
		rows := []string{
			strong.Render(t("Manage kitty-bridge", "管理 kitty-bridge")),
			"",
			accent.Render(" 1  ") + strong.Render(autostartLabel),
			accent.Render(" 2  ") + t("Restart bridge", "重启桥接"),
			"",
		}
		for i, item := range maintenanceChoices {
			label := t(item.en, item.zh)
			if item.action == purge {
				label = warn.Render(label)
			}
			rows = append(rows, accent.Render(fmt.Sprintf(" %d  ", i+3))+label)
		}
		help := keyHint("1–6", t("Select", "选择")) + "   " + keyHint("Esc", t("Back", "返回")) + "   " + keyHint("Q", t("Quit", "退出"))
		return strings.Join(rows, "\n"), help
	}
	return "", ""
}

func (m *uiModel) View() tea.View {
	if m.page == exiting {
		return tea.NewView("")
	}
	w, h := min(104, max(1, m.width)), max(1, m.height)
	if m.page == home {
		if m.isRunning() && m.qr != "" && !m.hidden {
			v := m.pairingView(w, h)
			if len(v.Images) > 0 && m.blink.index%2 == 1 {
				v.Images = append(v.Images, m.closedEyes(v.Images[0]))
			}
			return v
		}
		head := m.header(w) + "\n" + rule(w) + "\n"
		foot := rule(w) + "\n" + m.homeFooter(w)
		var body string
		switch {
		case m.isRunning():
			body = m.hiddenBody(w)
		case m.isStarting():
			body = m.startingBody(w)
		default:
			body = m.stoppedBody(w)
		}
		content := head + body + "\n\n" + foot
		return tea.NewView(lg.NewStyle().MaxWidth(w).MaxHeight(h).Render(content))
	}

	width := min(76, max(1, w-2))
	body, help := m.panel(width)
	body = lg.Wrap(body, width, "")
	foot := rule(width) + "\n" + lg.Wrap(help, width, "")
	head := m.header(width) + "\n" + rule(width) + "\n"
	if h < 12 {
		head = ""
	}
	room := max(1, h-strings.Count(head, "\n")-lg.Height(foot)-1)
	content := head + lg.NewStyle().MaxWidth(width).MaxHeight(room).Render(body) + "\n\n" + foot
	return tea.NewView(lg.NewStyle().MaxWidth(w).MaxHeight(h).Render(content))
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
