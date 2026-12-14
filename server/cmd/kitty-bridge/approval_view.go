package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"

	tea "charm.land/bubbletea/v2"
	lg "charm.land/lipgloss/v2"
	"github.com/charmbracelet/x/ansi"
	"golang.org/x/term"
)

// runApproval is a short-lived terminal program, not another HTTP server.
func runApproval(socket string) {
	if !term.IsTerminal(int(os.Stdin.Fd())) || !term.IsTerminal(int(os.Stdout.Fd())) {
		return
	}
	conn, err := net.DialTimeout("unix", socket, 3*time.Second)
	if err != nil {
		return
	}
	defer conn.Close()
	conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	var prompt approvalPrompt
	if json.NewDecoder(io.LimitReader(conn, 8192)).Decode(&prompt) != nil || !filepath.IsAbs(prompt.Path) ||
		len(prompt.Path) > 1024 || strings.IndexFunc(prompt.Path, func(r rune) bool { return !unicode.IsPrint(r) }) >= 0 {
		return
	}
	deadline := time.UnixMilli(prompt.Deadline)
	if time.Until(deadline) <= 0 || time.Until(deadline) > 2*time.Minute {
		return
	}
	conn.SetDeadline(deadline)
	ctx, cancel := context.WithDeadline(context.Background(), deadline)
	defer cancel()
	go func() {
		// Closing the window, losing the parent, or cancelling from the phone
		// must not leave a confirmation waiting for input.
		var b [1]byte
		conn.Read(b[:])
		cancel()
	}()
	model := &approvalModel{approvalPrompt: prompt, now: time.Now()}
	_, err = tea.NewProgram(model, tea.WithContext(ctx)).Run()
	if err == nil && ctx.Err() == nil && model.approved {
		conn.Write([]byte{'Y'})
	} else {
		conn.Write([]byte{'N'})
	}
}

type approvalModel struct {
	approvalPrompt
	width, height      int
	now                time.Time
	selected, approved bool
}

const approvalWidth = 70

func (p approvalPrompt) initialHeight() int {
	return 17 + lg.Height(ansi.Hardwrap(p.Path, approvalWidth, true))
}

func (p approvalPrompt) title() string {
	if p.Chinese {
		return "Kitty Mobile · 文件预览授权"
	}
	return "Kitty Mobile · File access"
}

func (m *approvalModel) Init() tea.Cmd { return tick() }
func (m *approvalModel) Update(message tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := message.(type) {
	case tea.WindowSizeMsg:
		m.width, m.height = msg.Width, msg.Height
		m.selected = false
	case pulse:
		m.now = time.Time(msg)
		if m.now.UnixMilli() >= m.Deadline {
			return m, tea.Quit
		}
		return m, tick()
	case tea.KeyPressMsg:
		switch strings.ToLower(msg.String()) {
		case "esc", "q", "ctrl+c":
			m.approved = false
			return m, tea.Quit
		case "l":
			m.Chinese = !m.Chinese
			m.selected = false
		case "left":
			m.selected = false
		case "right":
			_, m.selected = m.content()
		case "enter":
			_, fits := m.content()
			m.approved = m.selected && fits && time.Now().UnixMilli() < m.Deadline
			return m, tea.Quit
		}
	}
	return m, nil
}

// Never enable Allow if even part of the request would be clipped.
func (m *approvalModel) content() (string, bool) {
	ui := uiModel{zh: m.Chinese}
	t := ui.t
	w := min(approvalWidth, max(1, m.width-4))
	resize := warn.Render(t("Enlarge the window to review the full path. Esc to deny.", "请放大窗口查看完整路径。按 Esc 拒绝。"))
	if w < 54 || m.height < 14 {
		return resize, false
	}
	kind := t("This file only", "仅此文件")
	if m.Directory {
		kind = t("Folder and all subfolders", "目录及所有子目录")
	}
	duration := t("One hour or until the bridge stops", "1 小时，服务停止即失效")
	if m.Persistent {
		duration = t("Until revoked, including after restart", "长期有效，直到撤销")
	}
	remaining := max(int64(0), (m.Deadline-m.now.UnixMilli()+999)/1000)
	header := badge.Render(" =^.^= ") + strong.Render("  "+m.title())
	row := func(label, value string) string { return dim.Width(12).Render(label) + value }
	button := func(label string, selected bool) string {
		if selected {
			return badge.Render(" › " + label + "  ")
		}
		return dim.Render("   " + label + "  ")
	}
	buttons := button(t("Deny", "拒绝"), !m.selected) + "      " + button(t("Allow", "允许"), m.selected)
	hint := t("← → Select   Enter Confirm   Esc Deny", "← → 选择   Enter 确认   Esc 拒绝")
	body := strings.Join([]string{
		spread(header, dim.Render(t("L 中文", "L English")), w), rule(w), "",
		dim.Render(t("Read-only access requested for", "申请只读访问")),
		strong.Render(ansi.Hardwrap(m.Path, w, true)), "",
		row(t("Scope", "访问范围"), kind), row(t("Duration", "有效期限"), duration),
		row(t("Devices", "授权对象"), t("All devices using this pairing token", "共用此配对令牌的所有设备")), "",
		warn.Render(t("Allow only if you just made this request.", "请仅在你刚刚发起这次申请时允许。")), "",
		lg.PlaceHorizontal(w, lg.Center, buttons), "", rule(w),
		spread(dim.Render(hint), accent.Render(fmt.Sprintf(t("%ds left", "剩余 %d 秒"), remaining)), w),
	}, "\n")
	if lg.Height(body) > m.height || lg.Width(body) > w {
		return resize, false
	}
	return body, true
}

func (m *approvalModel) View() tea.View {
	w, h := max(1, m.width), max(1, m.height)
	body, fits := m.content()
	if !fits {
		body = lg.NewStyle().MaxWidth(w).MaxHeight(h).Render(lg.Wrap(body, w, ""))
	} else {
		// Place centers each line separately. Align the fields as one block.
		width := lg.Width(body)
		lines := strings.Split(body, "\n")
		for i, line := range lines {
			lines[i] = lg.PlaceHorizontal(width, lg.Left, line)
		}
		body = strings.Join(lines, "\n")
	}
	v := tea.NewView(lg.Place(w, h, lg.Center, lg.Center, body))
	v.AltScreen = true
	return v
}
