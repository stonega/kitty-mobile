package main

import (
	"encoding/json"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"

	tea "charm.land/bubbletea/v2"
	lg "charm.land/lipgloss/v2"
	"github.com/stonega/kitty-mobile/server/internal/api"
	"github.com/stonega/kitty-mobile/server/internal/service"
)

func testModel(t *testing.T) *uiModel {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	t.Setenv("PATH", home)
	m := &uiModel{ctx: t.Context(), version: "vtest", port: "8787", width: 96, height: 34,
		base: api.Config{Token: strings.Repeat("1234", 12), SocketGlob: filepath.Join(home, "none-*")}}
	m.Init()
	return m
}

func press(m *uiModel, code rune) tea.Cmd {
	_, cmd := m.Update(tea.KeyPressMsg{Code: code})
	return cmd
}

func selectMenuItem(t *testing.T, m *uiModel, id string) tea.Cmd {
	t.Helper()
	items := m.activeItems()
	for i, item := range items {
		if item.id == id {
			for m.cursor != i {
				press(m, tea.KeyDown)
			}
			return press(m, tea.KeyEnter)
		}
	}
	t.Fatalf("menu item %q not found on page %v", id, m.page)
	return nil
}

func TestHomeShowsQRDirectlyWhenRunning(t *testing.T) {
	m := testModel(t)
	d, err := openDevice(m.base.Token)
	if err != nil {
		t.Fatal(err)
	}
	const wifi = "http://192.168.1.20:8788"
	const remote = "https://kitty.example.test"
	release, err := d.publish(pairingPayload{URL: remote, LocalURL: wifi, CloudflareNamed: []string{remote}}, "192.168.1.20:8788")
	if err != nil {
		t.Fatal(err)
	}
	defer release()

	m.refresh()
	if !m.isRunning() || m.qr == "" {
		t.Fatal("home view should load QR immediately when a bridge is running")
	}
	view := m.View().Content
	for _, want := range []string{"Running", "████", wifi, remote, "Enter", "Menu", "Space", "Hide QR", "Keep this QR private"} {
		if !strings.Contains(view, want) {
			t.Errorf("home QR view missing %q:\n%s", want, view)
		}
	}
	// View UI should not clutter the footer with letter hotkeys for settings.
	for _, unwanted := range []string{"1–2", "Edit", "C Connections", "M Manage"} {
		if strings.Contains(view, unwanted) {
			t.Errorf("home view should not contain %q:\n%s", unwanted, view)
		}
	}
	if strings.Contains(view, m.base.Token) {
		t.Fatal("home view must never print raw token")
	}

	// Phone order: LAN before remote.
	if strings.Index(view, wifi) >= strings.Index(view, remote) {
		t.Fatal("expected LAN listed before remote in phone priority order")
	}

	// Letter shortcuts like '1', 'c', 'm', 's' must not hijack the View UI.
	for _, r := range []rune{'1', '2', 'c', 'm', 's'} {
		if cmd := press(m, r); cmd != nil || m.page != home || m.nextAction != actionNone {
			t.Fatalf("key %q should not jump out of View UI, got page=%v action=%v", r, m.page, m.nextAction)
		}
	}

	// Hide and show QR with Space.
	press(m, ' ')
	if !m.hidden || strings.Contains(m.View().Content, "████") || !strings.Contains(m.View().Content, "Show QR") {
		t.Fatal("Space should hide the QR and show status")
	}
	press(m, ' ')
	if m.hidden || !strings.Contains(m.View().Content, "████") {
		t.Fatal("Space should reveal the QR again")
	}

	// Open Menu with Enter, toggle language via ↑/↓ selection.
	press(m, tea.KeyEnter)
	if m.page != menuPage {
		t.Fatalf("Enter on home should open menuPage, got %v", m.page)
	}
	menuView := m.View().Content
	for _, want := range []string{"Menu", "Bridge", "Settings", "System", "Stop bridge", "Run setup", "Edit connections", "Maintenance…"} {
		if !strings.Contains(menuView, want) {
			t.Errorf("menu view missing %q:\n%s", want, menuView)
		}
	}
	selectMenuItem(t, m, "lang")
	if !m.zh {
		t.Fatal("selecting Language should toggle to Chinese")
	}
	zhMenu := m.View().Content
	for _, want := range []string{"菜单", "桥接服务", "设置", "运行配置向导", "编辑连接", "安装与维护…"} {
		if !strings.Contains(zhMenu, want) {
			t.Errorf("Chinese menu view missing %q:\n%s", want, zhMenu)
		}
	}
	press(m, tea.KeyEsc)
	if m.page != home {
		t.Fatal("Esc from menuPage should return to home")
	}
	zhHome := m.View().Content
	for _, want := range []string{"运行中", "菜单", "隐藏码", "请勿分享此二维码"} {
		if !strings.Contains(zhHome, want) {
			t.Errorf("Chinese QR view missing %q:\n%s", want, zhHome)
		}
	}

	// Selecting Run setup from Menu launches the dedicated Setup UI and clears QR.
	press(m, tea.KeyEnter)
	if cmd := selectMenuItem(t, m, "setup"); cmd == nil || m.nextAction != actionRunSetup || m.qr != "" {
		t.Fatalf("Run setup should trigger actionRunSetup and clear QR, got action=%v qr=%q", m.nextAction, m.qr)
	}
}

func TestHomeStopAndStoppedStates(t *testing.T) {
	m := testModel(t)
	// First-run welcome state (no running routes, no saved connections).
	welcome := m.View().Content
	if !strings.Contains(welcome, "Welcome to kitty-bridge") || !strings.Contains(welcome, "Run setup") {
		t.Fatalf("expected welcome view when unconfigured:\n%s", welcome)
	}
	press(m, tea.KeyEnter)
	if m.page != menuPage {
		t.Fatalf("Enter on unconfigured home should open menu, got %v", m.page)
	}
	// First highlighted item on unconfigured menu is Run setup.
	if cmd := press(m, tea.KeyEnter); cmd == nil || m.nextAction != actionRunSetup {
		t.Fatalf("first item on unconfigured menu should be Run setup, got %v", m.nextAction)
	}

	// Stopped state with saved connections.
	m2 := testModel(t)
	if err := saveConnections(m2.base.Token, []setupChoice{
		{Mode: lan, Port: "8788"},
		{Mode: tailnet, Port: "8787"},
	}); err != nil {
		t.Fatal(err)
	}
	m2.refresh()
	stopped := m2.View().Content
	for _, want := range []string{"Bridge is stopped", "8788", "Tailscale", "Menu"} {
		if !strings.Contains(stopped, want) {
			t.Errorf("stopped view missing %q:\n%s", want, stopped)
		}
	}
	press(m2, tea.KeyEnter)
	// First highlighted item on stopped configured menu is Start bridge.
	if cmd := press(m2, tea.KeyEnter); cmd == nil || m2.nextAction != actionStartBridge {
		t.Fatalf("first item on stopped menu should start bridge, got %v", m2.nextAction)
	}

	// Confirm stop when running uses ↑/↓ selection with Cancel default.
	m3 := testModel(t)
	d, err := openDevice(m3.base.Token)
	if err != nil {
		t.Fatal(err)
	}
	release, err := d.publish(pairingPayload{URL: "http://192.168.1.20:8788", LocalURL: "http://192.168.1.20:8788"}, "192.168.1.20:8788")
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	m3.refresh()
	press(m3, tea.KeyEnter)
	selectMenuItem(t, m3, "stop")
	if m3.page != confirmStop || !strings.Contains(m3.View().Content, "Stop the background bridge?") {
		t.Fatal("selecting Stop bridge should open confirmStop")
	}
	// Default cursor on confirmStop is Cancel.
	press(m3, tea.KeyEnter)
	if m3.page != menuPage || m3.nextAction != actionNone {
		t.Fatalf("default Enter on confirmStop should cancel and return to menu, got page=%v action=%v", m3.page, m3.nextAction)
	}
	selectMenuItem(t, m3, "stop")
	press(m3, tea.KeyDown)
	if cmd := press(m3, tea.KeyEnter); cmd == nil || m3.nextAction != actionStopBridge {
		t.Fatalf("selecting Stop bridge on confirmStop should trigger actionStopBridge, got %v", m3.nextAction)
	}
}

func TestHomePulseRefreshesRoutesAndFitsBounds(t *testing.T) {
	m := testModel(t)
	d, err := openDevice(m.base.Token)
	if err != nil {
		t.Fatal(err)
	}
	release, err := d.publish(pairingPayload{URL: "https://bridge.example.test"}, "127.0.0.1:8787")
	if err != nil {
		t.Fatal(err)
	}
	m.Update(pulse(time.Now()))
	if !m.isRunning() || m.qr == "" {
		t.Fatal("pulse should detect newly started routes")
	}
	for _, size := range [][2]int{{120, 40}, {80, 24}, {60, 20}, {36, 16}} {
		m.Update(tea.WindowSizeMsg{Width: size[0], Height: size[1]})
		v := m.View()
		if lg.Width(v.Content) > m.width || lg.Height(v.Content) > m.height {
			t.Fatalf("home view overflowed %v: got %dx%d", size, lg.Width(v.Content), lg.Height(v.Content))
		}
	}
	release()
	m.Update(pulse(time.Now()))
	if m.isRunning() || m.qr != "" {
		t.Fatal("pulse should clear QR after bridge stops")
	}
}

func TestAutostartStatusInUI(t *testing.T) {
	m := testModel(t)
	m.svcState = service.NotInstalled
	if !strings.Contains(m.View().Content, "Off") {
		t.Fatal("expected autostart Off indicator")
	}
	m.svcState = service.Running
	if !strings.Contains(m.View().Content, "Enabled") {
		t.Fatal("expected autostart Enabled indicator")
	}
	press(m, tea.KeyEnter)
	if !strings.Contains(m.View().Content, "Disable autostart") {
		t.Fatal("menu should offer Disable autostart when enabled")
	}
	if cmd := selectMenuItem(t, m, "autostart"); cmd == nil || m.nextAction != actionToggleAutostart {
		t.Fatalf("selecting autostart should trigger actionToggleAutostart, got %v", m.nextAction)
	}
}

func TestHomeShowsPendingQuickTunnelWhileRunning(t *testing.T) {
	m := testModel(t)
	d, err := openDevice(m.base.Token)
	if err != nil {
		t.Fatal(err)
	}
	const wifi = "http://192.168.1.20:8788"
	release, err := d.publish(pairingPayload{URL: wifi, LocalURL: wifi}, "192.168.1.20:8788")
	if err != nil {
		t.Fatal(err)
	}
	defer release()

	tracker := openStatusTracker(m.base.Token, quickTunnel)
	defer tracker.close()
	tracker.update(connectionStatus{
		Mode:    quickTunnel,
		State:   statusRetrying,
		Reason:  statusReasonTimeout,
		RetryAt: time.Now().Add(12 * time.Second).Unix(),
	})

	m.refresh()
	view := m.View().Content
	for _, want := range []string{"Running", wifi, "CF Quick", "slow network"} {
		if !strings.Contains(view, want) {
			t.Errorf("running view with pending quick tunnel missing %q:\n%s", want, view)
		}
	}

	m.zh = true
	zhView := m.View().Content
	for _, want := range []string{"CF 临时隧道", "网络较慢超时"} {
		if !strings.Contains(zhView, want) {
			t.Errorf("Chinese view with pending quick tunnel missing %q:\n%s", want, zhView)
		}
	}
	m.zh = false

	// Clearing status removes the pending row on refresh.
	tracker.close()
	m.refresh()
	if len(m.pendingStatuses()) != 0 {
		t.Fatalf("expected no pending statuses after tracker close, got %+v", m.pendingStatuses())
	}
}

func TestHomeShowsStartingStateWhenOnlyPending(t *testing.T) {
	m := testModel(t)
	if err := saveConnections(m.base.Token, []setupChoice{{Mode: quickTunnel, Port: "8787"}}); err != nil {
		t.Fatal(err)
	}
	tracker := openStatusTracker(m.base.Token, quickTunnel)
	defer tracker.close()

	m.refresh()
	if m.isRunning() || !m.isStarting() {
		t.Fatalf("expected starting state, got running=%v starting=%v", m.isRunning(), m.isStarting())
	}
	view := m.View().Content
	for _, want := range []string{"Starting…", "Starting bridge…", "CF Quick", "starting…", "Menu"} {
		if !strings.Contains(view, want) {
			t.Errorf("starting view missing %q:\n%s", want, view)
		}
	}
	if strings.Contains(view, "Bridge is stopped") {
		t.Fatalf("starting view must not say Bridge is stopped:\n%s", view)
	}

	// Opening menu while starting lets user stop bridge via ↑/↓.
	press(m, tea.KeyEnter)
	if m.page != menuPage {
		t.Fatalf("Enter while starting should open menuPage, got %v", m.page)
	}
	selectMenuItem(t, m, "stop")
	if m.page != confirmStop {
		t.Fatalf("selecting Stop while starting should open confirmStop, got page=%v", m.page)
	}
}

func TestKittyWindowSummaryInUI(t *testing.T) {
	m := testModel(t)
	// No sockets -> restart Kitty hint.
	if !strings.Contains(m.View().Content, "No windows detected — restart Kitty") {
		t.Fatalf("expected restart Kitty hint:\n%s", m.View().Content)
	}
	m.zh = true
	if !strings.Contains(m.View().Content, "未检测到窗口 — 请重启 Kitty") {
		t.Fatalf("expected Chinese restart Kitty hint:\n%s", m.View().Content)
	}
	m.zh = false

	// Fake Kitty socket reporting 3 windows across 2 tabs.
	sockDir := t.TempDir()
	sockPath := filepath.Join(sockDir, "kitty-100")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	payload, _ := json.Marshal([]map[string]any{{
		"id": 1,
		"tabs": []map[string]any{
			{"id": 1, "windows": []map[string]any{{"id": 10}, {"id": 11}}},
			{"id": 2, "windows": []map[string]any{{"id": 12}}},
		},
	}})
	reply, _ := json.Marshal(map[string]any{"ok": true, "data": string(payload)})
	frame := "\x1bP@kitty-cmd" + string(reply) + "\x1b\\"

	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				buf := make([]byte, 4096)
				_, _ = c.Read(buf)
				_, _ = c.Write([]byte(frame))
			}(conn)
		}
	}()

	m.base.SocketGlob = filepath.Join(sockDir, "kitty-*")
	m.refresh()
	if m.kitty.windows != 3 || m.kitty.tabs != 2 || m.kitty.sockets != 1 {
		t.Fatalf("unexpected kitty status: %+v", m.kitty)
	}
	if !strings.Contains(m.View().Content, "3 windows · 2 tabs ready") {
		t.Fatalf("expected window and tab summary:\n%s", m.View().Content)
	}
	m.zh = true
	if !strings.Contains(m.View().Content, "3 个窗口 · 2 个标签页已就绪") {
		t.Fatalf("expected Chinese window and tab summary:\n%s", m.View().Content)
	}
}
