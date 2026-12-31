package main

import (
	"context"
	"image"
	"io"
	"log"
	"slices"
	"strings"
	"time"
	"unicode"

	tea "charm.land/bubbletea/v2"
	lg "charm.land/lipgloss/v2"
	"github.com/stonega/kitty-mobile/server/internal/api"
	"github.com/stonega/kitty-mobile/server/internal/backend"
	"github.com/stonega/kitty-mobile/server/internal/kitty"
	"github.com/stonega/kitty-mobile/server/internal/service"
	"github.com/stonega/kitty-mobile/server/internal/tunnel"
)

type screen int

const (
	home screen = iota
	menuPage
	confirmStop
	maintenancePage
	exiting
)

type uiAction int

const (
	actionNone uiAction = iota
	actionRunSetup
	actionEditConnections
	actionStartBridge
	actionStopBridge
	actionRestartBridge
	actionToggleAutostart
)

type connection int

const (
	lan connection = iota
	quickTunnel
	namedTunnel
	tailnet
	localOnly
	remoteURL
	phoneModes = tailnet + 1
)

type viewMenuItem struct {
	section string
	id      string
	label   string
	detail  string
	style   lg.Style
}

func (m *uiModel) options() bridgeOptions {
	cfg := bridgeOptions{api: m.base, addr: "127.0.0.1:" + m.port}
	switch m.mode {
	case lan:
		cfg.addr = "0.0.0.0:" + m.port
	case quickTunnel:
		cfg.quick = true
		cfg.addr = "127.0.0.1:0"
	case namedTunnel:
		cfg.named = m.named
	case tailnet:
		cfg.tailscale = true
	}
	return cfg
}

// Blink-only timing from the original mobile loader, in milliseconds.
var blinkGaps = [...]int{1200, 110, 180, 95}

type blinkFrame struct {
	generation uint64
	index      int
}

func (b blinkFrame) next() tea.Cmd {
	delay := time.Duration(blinkGaps[b.index]) * time.Millisecond
	b.index = (b.index + 1) % len(blinkGaps)
	return tea.Tick(delay, func(time.Time) tea.Msg { return b })
}

type pulse time.Time
type exitRequest struct{}

type kittyStatus struct {
	sockets        int
	tabs           int
	windows        int
	kittyWindows   int
	ghosttyWindows int
	tmuxWindows    int
}

func inspectKittyStatus(parent context.Context, glob string) kittyStatus {
	return inspectTerminalStatus(parent, kitty.NewBackend(glob))
}

func inspectTerminalStatus(parent context.Context, prov backend.Backend) kittyStatus {
	if parent == nil {
		parent = context.Background()
	}
	if prov == nil {
		return kittyStatus{}
	}
	ctx, cancel := context.WithTimeout(parent, 500*time.Millisecond)
	defer cancel()
	instances, err := prov.ListInstances(ctx)
	if err != nil {
		return kittyStatus{}
	}
	st := kittyStatus{sockets: len(instances)}
	for _, inst := range instances {
		winCount := 0
		for _, osw := range inst.OSWindows {
			st.tabs += len(osw.Tabs)
			for _, tab := range osw.Tabs {
				winCount += len(tab.Windows)
			}
		}
		st.windows += winCount
		if inst.Backend == "tmux" || strings.HasPrefix(inst.Socket, backend.TmuxPrefix) {
			st.tmuxWindows += winCount
		} else if inst.Backend == "ghostty" || strings.HasPrefix(inst.Socket, backend.GhosttyPrefix) {
			st.ghosttyWindows += winCount
		} else {
			st.kittyWindows += winCount
		}
	}
	return st
}

type uiModel struct {
	ctx                      context.Context
	base                     api.Config
	version                  string
	port                     string
	zh                       bool
	width, height            int
	page                     screen
	cursor                   int
	nextAction               uiAction
	maintenance              maintenanceOptions
	mode                     connection
	hasCF, hasTS             bool
	named                    tunnel.NamedRoute
	tsStatus                 tunnel.TailscaleStatus
	lanRunning, namedRunning bool
	loopbackRunning          bool
	routes                   []liveRoute
	saved                    []setupChoice
	statuses                 map[connection]connectionStatus
	svcState                 service.State
	kitty                    kittyStatus
	info                     bridgeInfo
	qr                       string
	qrImage                  *image.RGBA
	blink                    blinkFrame
	blinking                 bool
	imageSupport             tea.ImageSupportMsg
	hidden                   bool
}

func runTUI(ctx context.Context, base api.Config, version string, zh bool) (*uiModel, error) {
	model := &uiModel{
		ctx: ctx, base: base, version: version, port: "8787", width: 80, height: 24,
		zh: zh,
	}
	// Keep server diagnostics out of the inline UI.
	output := log.Writer()
	log.SetOutput(io.Discard)
	defer log.SetOutput(output)
	p := tea.NewProgram(model, tea.WithoutSignalHandler())
	// Exit through Update so the final frame also clears a visible pairing QR.
	stop := context.AfterFunc(ctx, func() { p.Send(exitRequest{}) })
	defer stop()
	_, err := p.Run()
	if ctx.Err() != nil {
		return nil, nil
	}
	return model, err
}

func (m *uiModel) statusProvider() backend.Backend {
	if m.base.Backend != nil {
		return m.base.Backend
	}
	return kitty.NewBackend(m.base.SocketGlob)
}

func (m *uiModel) check() {
	_, err := tunnel.FindCloudflared()
	m.hasCF = err == nil
	m.named = tunnel.FindNamedRoute(m.port)
	token := existingToken(m.base.Token)
	_, lanLock := m.activeRoute(lan, token)
	_, namedLock := m.activeRoute(namedTunnel, token)
	m.lanRunning, m.namedRunning = lanLock != "", namedLock != ""
	m.loopbackRunning = sessionLockHeld(listenerLockPath("127.0.0.1", m.port, token))
	tsPort := m.port
	m.tsStatus = tunnel.InspectTailscale(tsPort)
	m.hasTS = m.tsStatus.Installed
	m.kitty = inspectTerminalStatus(m.ctx, m.statusProvider())
}

func (m *uiModel) refresh() {
	token := existingToken(m.base.Token)
	m.routes = routesForToken(token)
	m.statuses = statusesForToken(token)
	if saved, err := savedConnections(token); err == nil {
		m.saved = mergeConnections(nil, saved).ordered(false)
	} else {
		m.saved = nil
	}
	m.svcState = service.Inspect(service.Config{})
	m.kitty = inspectTerminalStatus(m.ctx, m.statusProvider())

	if len(m.routes) == 0 || m.routes[0].url == "" {
		m.info = bridgeInfo{}
		m.clearQR()
		return
	}
	pair, err := pairingForRoutes(token, m.zh, m.routes)
	if err != nil {
		m.info = bridgeInfo{}
		m.clearQR()
		return
	}
	prev := m.info.pair
	changed := pair.URL != prev.URL || pair.LocalURL != prev.LocalURL || pair.Token != prev.Token ||
		pair.Name != prev.Name ||
		!slices.Equal(pair.Endpoints, prev.Endpoints) ||
		!slices.Equal(pair.CloudflareNamed, prev.CloudflareNamed)
	if changed || (m.qr == "" && !m.hidden) {
		m.renderQR(pair)
	}
}

func (m *uiModel) isRunning() bool {
	return len(m.routes) > 0 && m.routes[0].url != ""
}

func (m *uiModel) svcRunning() bool {
	return m.svcState == service.Running || m.svcState == service.Loaded
}

func (m *uiModel) pendingStatuses() []connectionStatus {
	live := make(map[connection]bool, len(m.routes))
	for _, r := range m.routes {
		if r.url == "" {
			continue
		}
		mode := r.mode
		if mode == remoteURL {
			mode = namedTunnel
		}
		live[mode] = true
	}
	pendingMap := make(map[connection]connectionStatus)
	for mode, st := range m.statuses {
		if !live[mode] && st.State != "" && st.State != statusReady {
			pendingMap[mode] = st
		}
	}
	if m.svcRunning() {
		for _, c := range m.saved {
			if !live[c.Mode] {
				if _, exists := pendingMap[c.Mode]; !exists {
					pendingMap[c.Mode] = connectionStatus{Mode: c.Mode, State: statusStarting}
				}
			}
		}
	}
	if len(pendingMap) == 0 {
		return nil
	}
	result := make([]connectionStatus, 0, len(pendingMap))
	for _, st := range pendingMap {
		result = append(result, st)
	}
	slices.SortStableFunc(result, func(a, b connectionStatus) int {
		return phonePriority(a.Mode) - phonePriority(b.Mode)
	})
	return result
}

func (m *uiModel) isStarting() bool {
	return !m.isRunning() && len(m.pendingStatuses()) > 0
}

func (m *uiModel) autostartEnabled() bool {
	return m.svcState != service.NotInstalled && m.svcState != service.Unknown
}

// A dual-address service can be paired over LAN alone. Never substitute the
// public URL, or advertise a loopback-only listener to a phone on Wi-Fi.
func (m *uiModel) activeRoute(mode connection, token string) (url, lock string) {
	if token == "" {
		return "", ""
	}
	switch mode {
	case lan:
		ip := getOutboundIP()
		if isLoopbackHost(ip) {
			ip = ""
		}
		if ip != "" {
			url = "http://" + ip + ":" + m.port
		}
		for _, host := range []string{"*", ip} {
			if host != "" {
				lock = listenerLockPath(host, m.port, token)
				if sessionLockHeld(lock) {
					return url, lock
				}
			}
		}
	case namedTunnel:
		url = "https://" + m.named.Hostname
		lock = namedLockPath(m.named.Name, url, m.port, token)
		if sessionLockHeld(lock) {
			return url, lock
		}
	}
	return "", ""
}

func (m *uiModel) menuItems() []viewMenuItem {
	t := m.t
	var items []viewMenuItem
	bridgeSection := t("Bridge", "桥接服务")
	switch {
	case m.isRunning():
		qrLabel := t("Hide QR", "隐藏配对码")
		qrDetail := t("Hide pairing QR on screen", "在主界面隐藏二维码")
		if m.hidden {
			qrLabel = t("Show QR", "显示配对码")
			qrDetail = t("Show pairing QR on screen", "在主界面显示二维码")
		}
		items = append(items,
			viewMenuItem{section: bridgeSection, id: "stop", label: t("Stop bridge", "停止桥接"), detail: t("Disconnect phones, keep Kitty running", "断开手机连接，保留 Kitty 窗口"), style: warn},
			viewMenuItem{id: "restart", label: t("Restart bridge", "重启桥接"), detail: t("Apply saved settings or refresh tunnels", "应用已保存配置或刷新隧道"), style: strong},
			viewMenuItem{id: "toggle-qr", label: qrLabel, detail: qrDetail, style: strong},
		)
	case m.isStarting():
		items = append(items,
			viewMenuItem{section: bridgeSection, id: "stop", label: t("Stop bridge", "停止桥接"), detail: t("Stop starting connections", "停止正在启动的连接"), style: warn},
			viewMenuItem{id: "restart", label: t("Restart bridge", "重启桥接"), detail: t("Retry background connections", "重新启动后台连接"), style: strong},
		)
	case len(m.saved) > 0:
		items = append(items,
			viewMenuItem{section: bridgeSection, id: "start", label: t("Start bridge", "启动桥接"), detail: t("Start saved connections in background", "在后台启动已保存的连接"), style: accent},
		)
	}

	settingsSection := t("Settings", "设置")
	items = append(items, viewMenuItem{
		section: settingsSection,
		id:      "setup",
		label:   t("Run setup", "运行配置向导"),
		detail:  t("Step-by-step Kitty & connection setup", "分步配置 Kitty 与连接方式"),
		style:   accent,
	}, viewMenuItem{
		id:     "edit-connections",
		label:  t("Edit connections", "编辑连接"),
		detail: t("Change providers, ports or enabled connections", "修改服务配置、端口或启用的连接"),
		style:  strong,
	})
	if len(m.saved) > 0 || m.isRunning() || m.isStarting() || m.autostartEnabled() {
		autoLabel := t("Enable autostart", "开启开机自启")
		autoDetail := t("Currently off (systemd/launchd)", "当前未开启 (systemd/launchd)")
		if m.autostartEnabled() {
			autoLabel = t("Disable autostart", "关闭开机自启")
			autoDetail = t("Currently enabled (systemd/launchd)", "当前已开启 (systemd/launchd)")
		}
		items = append(items, viewMenuItem{id: "autostart", label: autoLabel, detail: autoDetail, style: blue})
	}
	items = append(items, viewMenuItem{
		id:     "lang",
		label:  t("Language", "语言"),
		detail: t("Switch to 中文", "切换为 English"),
		style:  strong,
	})
	items = append(items, viewMenuItem{
		section: t("System", "系统"),
		id:      "maintenance",
		label:   t("Maintenance…", "安装与维护…"),
		detail:  t("Reinstall, reset config, or uninstall", "重装、重置配置或卸载"),
		style:   dim,
	})
	return items
}

func (m *uiModel) confirmStopItems() []viewMenuItem {
	t := m.t
	return []viewMenuItem{
		{id: "cancel", label: t("Cancel", "取消"), detail: t("Keep the background bridge running", "保持后台桥接继续运行"), style: strong},
		{id: "confirm-stop", label: t("Stop bridge", "停止桥接"), detail: t("Disconnect phones; Kitty windows keep running", "断开手机连接，Kitty 窗口继续运行"), style: warn},
	}
}

func (m *uiModel) maintenanceItems() []viewMenuItem {
	t := m.t
	items := make([]viewMenuItem, 0, len(maintenanceChoices)+1)
	for _, item := range maintenanceChoices {
		st := strong
		if item.action == purge {
			st = warn
		}
		items = append(items, viewMenuItem{
			id:     item.action,
			label:  t(item.en, item.zh),
			detail: t(item.detailEn, item.detailZh),
			style:  st,
		})
	}
	items = append(items, viewMenuItem{
		id:     "back",
		label:  t("Back", "返回"),
		detail: t("Return to menu", "返回菜单"),
		style:  dim,
	})
	return items
}

func (m *uiModel) activeItems() []viewMenuItem {
	switch m.page {
	case menuPage:
		return m.menuItems()
	case confirmStop:
		return m.confirmStopItems()
	case maintenancePage:
		return m.maintenanceItems()
	default:
		return nil
	}
}

func tick() tea.Cmd {
	return tea.Tick(time.Second, func(t time.Time) tea.Msg { return pulse(t) })
}

func (m *uiModel) Init() tea.Cmd {
	m.refresh()
	return tea.Batch(tick(), tea.RequestImageSupport)
}

func (m *uiModel) quit() (tea.Model, tea.Cmd) {
	m.page = exiting
	m.clearQR()
	m.info.pair = pairingPayload{}
	return m, tea.Quit
}

func (m *uiModel) Update(message tea.Msg) (tea.Model, tea.Cmd) {
	if frame, ok := message.(blinkFrame); ok {
		if !m.blinking || frame.generation != m.blink.generation {
			return m, nil
		}
		m.blink = frame
		return m, frame.next()
	}
	model, cmd := m.update(message)
	visible := m.page == home && m.qrImage != nil && !m.hidden
	if visible != m.blinking {
		m.blinking = visible
		m.blink = blinkFrame{generation: m.blink.generation + 1}
		if visible {
			cmd = tea.Batch(cmd, m.blink.next())
		}
	}
	return model, cmd
}

func (m *uiModel) update(message tea.Msg) (tea.Model, tea.Cmd) {
	if m.page == exiting {
		return m, nil
	}
	switch msg := message.(type) {
	case exitRequest:
		return m.quit()
	case tea.ImageSupportMsg:
		m.imageSupport = msg
		if m.page == home && m.isRunning() && !m.hidden {
			m.renderQR(m.info.pair)
		}
	case tea.WindowSizeMsg:
		m.width, m.height = msg.Width, msg.Height
		if m.page == home && m.isRunning() && !m.hidden {
			m.resizeTextQR(m.info.pair)
		}
	case pulse:
		if m.page == home {
			m.refresh()
		}
		return m, tick()
	case tea.KeyPressMsg:
		key := strings.ToLower(msg.String())
		switch key {
		case "q", "ctrl+c":
			return m.quit()
		}
		switch m.page {
		case home:
			switch key {
			case "enter":
				m.page = menuPage
				m.cursor = 0
			case "space", " ":
				if m.isRunning() {
					m.hidden = !m.hidden
					if m.hidden {
						m.qrImage = nil
					} else {
						m.renderQR(m.info.pair)
					}
				}
			case "esc":
				return m.quit()
			}
		case menuPage, confirmStop, maintenancePage:
			items := m.activeItems()
			if len(items) == 0 {
				m.page = home
				return m, nil
			}
			if m.cursor >= len(items) {
				m.cursor = len(items) - 1
			}
			switch key {
			case "up", "k":
				m.cursor = (m.cursor + len(items) - 1) % len(items)
			case "down", "j":
				m.cursor = (m.cursor + 1) % len(items)
			case "esc":
				if m.page == menuPage {
					m.page = home
				} else {
					m.page = menuPage
					m.cursor = 0
				}
			case "enter":
				return m.activateItem(items[m.cursor])
			}
		}
	}
	return m, nil
}

func (m *uiModel) activateItem(item viewMenuItem) (tea.Model, tea.Cmd) {
	switch m.page {
	case menuPage:
		switch item.id {
		case "start":
			m.nextAction = actionStartBridge
			return m.quit()
		case "stop":
			m.page = confirmStop
			m.cursor = 0
		case "restart":
			m.nextAction = actionRestartBridge
			return m.quit()
		case "toggle-qr":
			if m.isRunning() {
				m.hidden = !m.hidden
				if m.hidden {
					m.qrImage = nil
				} else {
					m.renderQR(m.info.pair)
				}
			}
			m.page = home
		case "setup":
			m.nextAction = actionRunSetup
			return m.quit()
		case "edit-connections":
			m.nextAction = actionEditConnections
			return m.quit()
		case "autostart":
			m.nextAction = actionToggleAutostart
			return m.quit()
		case "lang":
			m.zh = !m.zh
		case "maintenance":
			m.page = maintenancePage
			m.cursor = 0
		}
	case confirmStop:
		if item.id == "confirm-stop" {
			m.nextAction = actionStopBridge
			return m.quit()
		}
		m.page = menuPage
		m.cursor = 0
	case maintenancePage:
		if item.id == "back" {
			m.page = menuPage
			m.cursor = 0
			return m, nil
		}
		m.maintenance.action = item.id
		return m.quit()
	}
	return m, nil
}

// Never render terminal controls from child processes or credentials in errors.
func (m *uiModel) clean(s string) string {
	if token := strings.TrimSpace(m.base.Token); token != "" {
		s = strings.ReplaceAll(s, token, "***")
	}
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if r != '\n' && unicode.IsControl(r) {
			return -1
		}
		return r
	}, s))
}

func (m *uiModel) clearQR() {
	m.qr, m.qrImage = "", nil
}

func (m *uiModel) resizeTextQR(pair pairingPayload) {
	if pair.URL == "" {
		return
	}
	width := min(104, m.width)
	// Prefer enough room for the connection details alongside a text QR.
	if width >= 80 {
		width -= 38
	}
	m.qr = pairingQR(pair, width, max(1, m.height-6))
}

func (m *uiModel) renderQR(pair pairingPayload) {
	m.info.pair = pair
	m.clearQR()
	if pair.URL == "" {
		return
	}
	m.resizeTextQR(pair)
	if !m.hidden && m.imageSupport.Protocol == tea.ImageProtocolKitty {
		m.qrImage = pairingImage(pair)
	}
}
