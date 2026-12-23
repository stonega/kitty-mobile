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
	"github.com/stonega/kitty-mobile/server/internal/api"
	"github.com/stonega/kitty-mobile/server/internal/kitty"
	"github.com/stonega/kitty-mobile/server/internal/service"
	"github.com/stonega/kitty-mobile/server/internal/tunnel"
)

type screen int

const (
	home screen = iota
	confirmStop
	manageBridge
	exiting
)

type uiAction int

const (
	actionNone uiAction = iota
	actionUpdateConnections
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

type uiModel struct {
	ctx                      context.Context
	base                     api.Config
	version                  string
	port                     string
	zh                       bool
	width, height            int
	page                     screen
	nextAction               uiAction
	editMode                 connection
	hasEditMode              bool
	maintenance              maintenanceOptions
	mode                     connection
	hasCF, hasTS             bool
	named                    tunnel.NamedRoute
	lanRunning, namedRunning bool
	loopbackRunning          bool
	routes                   []liveRoute
	saved                    []setupChoice
	statuses                 map[connection]connectionStatus
	svcState                 service.State
	sockets                  int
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

func (m *uiModel) check() {
	_, err := tunnel.FindCloudflared()
	m.hasCF = err == nil
	m.named = tunnel.FindNamedRoute(m.port)
	token := existingToken(m.base.Token)
	_, lanLock := m.activeRoute(lan, token)
	_, namedLock := m.activeRoute(namedTunnel, token)
	m.lanRunning, m.namedRunning = lanLock != "", namedLock != ""
	m.loopbackRunning = sessionLockHeld(listenerLockPath("127.0.0.1", m.port, token))
	_, err = tunnel.FindTailscale()
	m.hasTS = err == nil
	sockets, _ := kitty.DiscoverSockets(m.base.SocketGlob)
	m.sockets = len(sockets)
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
	sockets, _ := kitty.DiscoverSockets(m.base.SocketGlob)
	m.sockets = len(sockets)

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
		case "l":
			m.zh = !m.zh
			return m, nil
		}
		switch m.page {
		case home:
			switch key {
			case "1", "2", "3", "4":
				idx := int(key[0] - '1')
				if mode, ok := m.displayedModeAt(idx); ok {
					m.editMode = mode
					m.hasEditMode = true
					m.nextAction = actionUpdateConnections
					return m.quit()
				}
			case "c":
				m.hasEditMode = false
				m.nextAction = actionUpdateConnections
				return m.quit()
			case "p", "space", " ":
				if m.isRunning() {
					m.hidden = !m.hidden
					if m.hidden {
						m.qrImage = nil
					} else {
						m.renderQR(m.info.pair)
					}
				}
			case "s":
				if m.isRunning() || m.isStarting() {
					m.page = confirmStop
				} else if len(m.saved) > 0 {
					m.nextAction = actionStartBridge
					return m.quit()
				}
			case "enter":
				if !m.isRunning() && !m.isStarting() {
					if len(m.saved) > 0 {
						m.nextAction = actionStartBridge
					} else {
						m.nextAction = actionUpdateConnections
					}
					return m.quit()
				}
			case "r":
				m.refresh()
			case "m":
				m.page = manageBridge
			case "esc":
				return m.quit()
			}
		case confirmStop:
			switch key {
			case "y", "enter":
				m.nextAction = actionStopBridge
				return m.quit()
			case "esc", "n":
				m.page = home
			}
		case manageBridge:
			switch key {
			case "esc", "m":
				m.page = home
			case "1":
				m.nextAction = actionToggleAutostart
				return m.quit()
			case "2":
				m.nextAction = actionRestartBridge
				return m.quit()
			case "3", "4", "5", "6":
				m.maintenance.action = maintenanceChoices[key[0]-'3'].action
				return m.quit()
			}
		}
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
