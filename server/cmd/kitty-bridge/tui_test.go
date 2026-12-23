package main

import (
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
	for _, want := range []string{"Running", "████", wifi, remote, "1–2", "Edit", "Connections", "Hide QR", "Keep this QR private"} {
		if !strings.Contains(view, want) {
			t.Errorf("home QR view missing %q:\n%s", want, view)
		}
	}
	if strings.Contains(view, m.base.Token) {
		t.Fatal("home view must never print raw token")
	}

	// Phone order: LAN before remote.
	if strings.Index(view, wifi) >= strings.Index(view, remote) {
		t.Fatal("expected LAN listed before remote in phone priority order")
	}

	// Toggle language to Chinese.
	press(m, 'l')
	zhView := m.View().Content
	for _, want := range []string{"运行中", "编辑", "所有连接", "隐藏码", "请勿分享此二维码"} {
		if !strings.Contains(zhView, want) {
			t.Errorf("Chinese QR view missing %q", want)
		}
	}
	press(m, 'l')

	// Hide and show QR with P.
	press(m, 'p')
	if !m.hidden || strings.Contains(m.View().Content, "████") || !strings.Contains(m.View().Content, "Show QR") {
		t.Fatal("P should hide the QR and show status")
	}
	press(m, 'p')
	if m.hidden || !strings.Contains(m.View().Content, "████") {
		t.Fatal("P should reveal the QR again")
	}

	// Press number index 1 from QR UI to jump directly into editing LAN.
	if cmd := press(m, '1'); cmd == nil || m.nextAction != actionUpdateConnections || !m.hasEditMode || m.editMode != lan || m.qr != "" {
		t.Fatalf("1 should jump directly into editing LAN, got action=%v hasEditMode=%v mode=%v", m.nextAction, m.hasEditMode, m.editMode)
	}
}

func TestHomeStopAndStoppedStates(t *testing.T) {
	m := testModel(t)
	// First-run welcome state (no running routes, no saved connections).
	welcome := m.View().Content
	if !strings.Contains(welcome, "Welcome to kitty-bridge") || !strings.Contains(welcome, "Configure connections") {
		t.Fatalf("expected welcome view when unconfigured:\n%s", welcome)
	}
	if cmd := press(m, tea.KeyEnter); cmd == nil || m.nextAction != actionUpdateConnections {
		t.Fatalf("Enter on unconfigured home should open connection setup, got %v", m.nextAction)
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
	for _, want := range []string{"Bridge is stopped", "8788", "Tailscale", "Start bridge", "Connections"} {
		if !strings.Contains(stopped, want) {
			t.Errorf("stopped view missing %q:\n%s", want, stopped)
		}
	}
	if cmd := press(m2, 's'); cmd == nil || m2.nextAction != actionStartBridge {
		t.Fatalf("S on stopped home should start bridge, got %v", m2.nextAction)
	}

	// Confirm stop when running.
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
	press(m3, 's')
	if m3.page != confirmStop || !strings.Contains(m3.View().Content, "Stop the background bridge?") {
		t.Fatal("S while running should ask for stop confirmation")
	}
	press(m3, 'n')
	if m3.page != home {
		t.Fatal("N should return to home")
	}
	press(m3, 's')
	if cmd := press(m3, 'y'); cmd == nil || m3.nextAction != actionStopBridge {
		t.Fatalf("Y on confirmStop should trigger actionStopBridge, got %v", m3.nextAction)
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

func TestEditConnectionFromUIUsesNumberAndBack(t *testing.T) {
	m := testModel(t)
	p := &setupPrompt{ui: m, plan: connectionPlan{}, menu: connectionMenu, fromUI: true, width: 80}
	view := p.View().Content
	if strings.Contains(view, "Continue") || !strings.Contains(view, "Back") {
		t.Fatalf("fromUI connection menu must replace Continue with Back:\n%s", view)
	}
	// Pressing a number index immediately selects and enters edit UI.
	_, cmd := p.Update(tea.KeyPressMsg{Code: '2'})
	if cmd == nil || p.answer != "2" {
		t.Fatalf("pressing 2 in fromUI connection menu should immediately enter edit UI, got answer=%q", p.answer)
	}
	// Pressing Esc returns Back.
	p2 := &setupPrompt{ui: m, plan: connectionPlan{}, menu: connectionMenu, fromUI: true, width: 80}
	_, cmd = p2.Update(tea.KeyPressMsg{Code: tea.KeyEsc})
	if cmd == nil || p2.answer != "b" {
		t.Fatalf("pressing Esc in fromUI connection menu should return back, got answer=%q", p2.answer)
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
	press(m, 'm')
	if !strings.Contains(m.View().Content, "Disable login autostart") {
		t.Fatal("manage menu should offer Disable login autostart when enabled")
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
	for _, want := range []string{"Running", wifi, "CF Quick", "slow network", "1–2"} {
		if !strings.Contains(view, want) {
			t.Errorf("running view with pending quick tunnel missing %q:\n%s", want, view)
		}
	}

	press(m, 'l')
	zhView := m.View().Content
	for _, want := range []string{"CF 临时隧道", "网络较慢超时"} {
		if !strings.Contains(zhView, want) {
			t.Errorf("Chinese view with pending quick tunnel missing %q:\n%s", want, zhView)
		}
	}
	press(m, 'l')

	// Pressing 2 jumps straight into editing the pending CF Quick connection.
	if cmd := press(m, '2'); cmd == nil || m.nextAction != actionUpdateConnections || !m.hasEditMode || m.editMode != quickTunnel {
		t.Fatalf("2 should edit pending quickTunnel, got action=%v hasEditMode=%v mode=%v", m.nextAction, m.hasEditMode, m.editMode)
	}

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
	for _, want := range []string{"Starting…", "Starting bridge…", "CF Quick", "starting…", "Stop"} {
		if !strings.Contains(view, want) {
			t.Errorf("starting view missing %q:\n%s", want, view)
		}
	}
	if strings.Contains(view, "Bridge is stopped") {
		t.Fatalf("starting view must not say Bridge is stopped:\n%s", view)
	}

	// Enter should not re-trigger start while already starting.
	if cmd := press(m, tea.KeyEnter); cmd != nil || m.nextAction != actionNone {
		t.Fatalf("Enter while starting should be a no-op, got action=%v", m.nextAction)
	}
	// S while starting should ask for stop confirmation.
	press(m, 's')
	if m.page != confirmStop {
		t.Fatalf("S while starting should open confirmStop, got page=%v", m.page)
	}
}
