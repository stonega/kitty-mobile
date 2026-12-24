package main

import (
	"fmt"
	"os"
	"strings"

	tea "charm.land/bubbletea/v2"
	lg "charm.land/lipgloss/v2"
	"golang.org/x/term"
)

// setupDoneModel renders Step 4/4 (Pair your phone) inline in interactive mode.
// It stays open until the user explicitly exits (Enter / Q / Esc), refreshes
// routes live as tunnels come up, and clears the QR code completely on exit.
type setupDoneModel struct {
	ui      *uiModel
	color   bool
	done    bool
	exiting bool
}

func (w *setupWizard) stepDonePairing() error {
	t := w.t
	if w.tty == nil || !term.IsTerminal(int(w.tty.Fd())) {
		pair, err := runningPairing(existingToken(w.base.Token), w.zh)
		if err != nil {
			fmt.Fprintln(w.out, w.clean(err.Error()))
			return nil
		}
		fmt.Fprintln(w.out, pair.URL)
		fmt.Fprintln(w.out, t("Keep this QR private.", "请勿分享此配对码。"))
		return printPairing(w.out, pair, w.pairingInstructions())
	}

	ui := &uiModel{
		base:   w.base,
		port:   w.port,
		zh:     w.zh,
		width:  80,
		height: 24,
	}
	if width, height, err := term.GetSize(int(w.tty.Fd())); err == nil && width > 0 && height > 0 {
		ui.width, ui.height = width, height
	}
	model := &setupDoneModel{
		ui:    ui,
		color: os.Getenv("NO_COLOR") == "",
	}
	if _, err := tea.NewProgram(model, tea.WithInput(w.tty), tea.WithOutput(w.out)).Run(); err != nil {
		fmt.Fprintln(w.out, w.clean(err.Error()))
		return err
	}
	w.milestone(4, t("Setup complete. Run kitty-bridge anytime to view status or QR.", "设置完成。随时运行 kitty-bridge 查看状态或二维码。"))
	return nil
}

func (m *setupDoneModel) Init() tea.Cmd {
	m.ui.refresh()
	return tea.Batch(tick(), tea.RequestImageSupport)
}

func (m *setupDoneModel) quit() (tea.Model, tea.Cmd) {
	m.done = true
	m.exiting = true
	m.ui.clearQR()
	m.ui.info.pair = pairingPayload{}
	return m, tea.Quit
}

func (m *setupDoneModel) Update(message tea.Msg) (tea.Model, tea.Cmd) {
	if frame, ok := message.(blinkFrame); ok {
		if !m.ui.blinking || frame.generation != m.ui.blink.generation {
			return m, nil
		}
		m.ui.blink = frame
		return m, frame.next()
	}
	model, cmd := m.update(message)
	visible := !m.done && m.ui.qrImage != nil && !m.ui.hidden
	if visible != m.ui.blinking {
		m.ui.blinking = visible
		m.ui.blink = blinkFrame{generation: m.ui.blink.generation + 1}
		if visible {
			cmd = tea.Batch(cmd, m.ui.blink.next())
		}
	}
	return model, cmd
}

func (m *setupDoneModel) update(message tea.Msg) (tea.Model, tea.Cmd) {
	if m.done {
		return m, nil
	}
	switch msg := message.(type) {
	case exitRequest:
		return m.quit()
	case tea.ImageSupportMsg:
		m.ui.imageSupport = msg
		if m.ui.isRunning() && !m.ui.hidden {
			m.ui.renderQR(m.ui.info.pair)
		}
	case tea.WindowSizeMsg:
		m.ui.width, m.ui.height = msg.Width, msg.Height
		if m.ui.isRunning() && !m.ui.hidden {
			m.ui.resizeTextQR(m.ui.info.pair)
		}
	case pulse:
		m.ui.refresh()
		return m, tick()
	case tea.KeyPressMsg:
		switch strings.ToLower(msg.String()) {
		case "enter", "q", "esc", "ctrl+c", "ctrl+d":
			return m.quit()
		case "space", " ":
			if m.ui.isRunning() {
				m.ui.hidden = !m.ui.hidden
				if m.ui.hidden {
					m.ui.qrImage = nil
				} else {
					m.ui.renderQR(m.ui.info.pair)
				}
			}
		}
	}
	return m, nil
}

func (m *setupDoneModel) stepHeader(w int) string {
	names := []string{
		m.ui.t("1 Kitty", "1 Kitty"),
		m.ui.t("2 Connections", "2 连接配置"),
		m.ui.t("3 Review", "3 确认应用"),
		m.ui.t("4 Done", "4 完成"),
	}
	style := func(s lg.Style, text string) string {
		if !m.color {
			return text
		}
		return s.Render(text)
	}
	parts := make([]string, 0, len(names))
	for i, label := range names {
		if i < 3 {
			parts = append(parts, style(accent, "✓ "+label))
		} else {
			parts = append(parts, style(accent, "● "+label))
		}
	}
	bar := strings.Join(parts, style(dim, "  →  "))
	if lg.Width(bar) > w {
		bar = strings.Join([]string{
			style(accent, "✓1"),
			style(accent, "✓2"),
			style(accent, "✓3"),
			style(accent, "●4"),
		}, style(dim, " → "))
	}
	return bar + "\n" + rule(w)
}

func (m *setupDoneModel) doneFooter(w int) string {
	t := m.ui.t
	var parts []string
	if m.ui.isRunning() {
		if m.ui.hidden {
			parts = append(parts, keyHint("Space", t("Show QR", "显示码")))
		} else {
			parts = append(parts, keyHint("Space", t("Hide QR", "隐藏码")))
		}
	}
	parts = append(parts, keyHint("Enter / Q", t("Done (hide QR & exit)", "完成（隐藏二维码并退出）")))
	return lg.Wrap(strings.Join(parts, "   "), w, "")
}

func (m *setupDoneModel) doneDetails(w int) string {
	t := m.ui.t
	lines := []string{
		accent.Render(t("Step 4 of 4 · ", "步骤 4/4 · ")) + strong.Render(t("Pair your phone", "手机扫码配对")),
		"",
	}
	lines = append(lines, m.ui.routeLines(w)...)
	lines = append(lines, "", rule(w),
		accent.Render("1  ")+t("Open Kitty Mobile → Settings → Add Server", "打开 Kitty Mobile → 设置 → 新增服务器"),
		accent.Render("2  ")+t("Scan this pairing QR code", "扫描左侧配对二维码"),
		accent.Render("3  ")+t("Tap Test & Add (or Test & Update)", "点「测试并添加」（已配对点「测试并更新」）"),
		"",
		warn.Render(t("Keep this QR private. Exiting clears it from screen.", "请勿分享此二维码。退出后将自动清除屏幕上的二维码。")),
	)
	return lg.Wrap(strings.Join(lines, "\n"), w, "")
}

func (m *setupDoneModel) View() tea.View {
	if m.done {
		return tea.NewView("")
	}
	w, h := min(104, max(1, m.ui.width)), max(1, m.ui.height)
	head := m.stepHeader(w)
	foot := rule(w) + "\n" + m.doneFooter(w)
	headerRows := lg.Height(head)
	footerRows := lg.Height(foot)
	bodyH := max(1, h-headerRows-footerRows-2)

	if m.ui.isRunning() && m.ui.qr != "" && !m.ui.hidden {
		const gap = 3
		qw, qh := lg.Width(m.ui.qr), lg.Height(m.ui.qr)
		var picture *tea.Image
		if m.ui.qrImage != nil {
			cellW, cellH := max(1, m.ui.imageSupport.CellWidth), max(1, m.ui.imageSupport.CellHeight)
			cols := min(40, w, bodyH*cellH/cellW)
			if w-gap-34 >= 28 {
				cols = min(cols, w-gap-34)
			}
			if cols*cellW >= 3*(17+4*int(pictureVersion)+8) {
				qw, qh = cols, (cols*cellW+cellH-1)/cellH
				picture = &tea.Image{Image: m.ui.qrImage, Width: qw, Height: qh, Fit: tea.FitStretch}
			}
		}
		if qw > w || qh > bodyH {
			msg := fmt.Sprintf(m.ui.t("Enlarge terminal to %d × %d for the QR code.", "请放大终端至 %d × %d 以完整显示二维码。"), qw, qh+headerRows+footerRows+2)
			body := lg.Wrap(warn.Render(msg)+"\n\n"+strings.Join(m.ui.routeLines(w), "\n"), w, "")
			content := head + "\n" + body + "\n" + foot
			return tea.NewView(lg.NewStyle().MaxWidth(w).MaxHeight(h).Render(content))
		}

		var code string
		var v tea.View
		if picture != nil {
			code = strings.TrimSuffix(strings.Repeat(strings.Repeat(" ", qw)+"\n", qh), "\n")
			picture.Y = headerRows
			v.Images = []tea.Image{*picture}
		} else {
			code = lg.NewStyle().Foreground(paper).Background(ink).Render(m.ui.qr)
		}

		body := code
		if side := w - qw - gap; side >= 30 {
			details := m.doneDetails(min(50, side))
			if dh := lg.Height(details); dh <= bodyH {
				if picture != nil && dh > qh {
					v.Images[0].Y = headerRows + (dh-qh)/2
				}
				body = lg.JoinHorizontal(lg.Center, code, strings.Repeat(" ", gap), details)
			}
		}
		v.Content = head + "\n" + body + "\n" + foot
		if len(v.Images) > 0 && m.ui.blink.index%2 == 1 {
			v.Images = append(v.Images, m.ui.closedEyes(v.Images[0]))
		}
		return v
	}

	t := m.ui.t
	var lines []string
	if m.ui.isRunning() && m.ui.hidden {
		lines = append(lines, dim.Render(t("QR code hidden (press Space to show)", "配对二维码已隐藏（按空格显示）")), "")
		lines = append(lines, m.ui.routeLines(w)...)
	} else {
		lines = append(lines,
			accent.Render(t("Step 4 of 4 · ", "步骤 4/4 · "))+strong.Render(t("Starting connections…", "正在启动连接…")),
			"",
		)
		if rows := m.ui.displayRows(); len(rows) > 0 {
			lines = append(lines, m.ui.routeLines(w)...)
		} else {
			lines = append(lines, dim.Render(t("Waiting for a connection to publish its pairing address…", "正在等待连接就绪以生成配对二维码…")))
		}
	}
	lines = append(lines, "", dim.Render(t("Press Enter or Q when finished. Background bridge will keep running.", "扫码完成后按 Enter 或 Q 退出，后台桥接会继续运行。")))
	body := lg.Wrap(strings.Join(lines, "\n"), w, "")
	content := head + "\n" + body + "\n\n" + foot
	return tea.NewView(lg.NewStyle().MaxWidth(w).MaxHeight(h).Render(content))
}
