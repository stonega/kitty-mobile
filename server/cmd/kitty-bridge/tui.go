package main

import (
	"context"
	"errors"
	"image"
	"io"
	"log"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	tea "charm.land/bubbletea/v2"
	"github.com/stonega/kitty-mobile/server/internal/api"
	"github.com/stonega/kitty-mobile/server/internal/kitty"
	"github.com/stonega/kitty-mobile/server/internal/tunnel"
)

type screen int

const (
	picker screen = iota
	exiting
	advanced
	manageBridge
	editPort
	starting
	online
	pairExisting
	confirmStop
	stopping
	failed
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
type finished struct{ err error }

// Tailscale can prompt for HTTPS approval before the bridge is ready.
type progressLog struct {
	mu   sync.Mutex
	text string
}

func (p *progressLog) Write(b []byte) (int, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.text += string(b)
	if len(p.text) > 4096 {
		p.text = p.text[len(p.text)-4096:]
	}
	return len(b), nil
}

func (p *progressLog) tail() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	lines := strings.Split(strings.TrimSpace(p.text), "\n")
	return strings.Join(lines[max(0, len(lines)-6):], "\n")
}

type bridgeRun struct {
	cancel   context.CancelFunc
	events   chan tea.Msg
	done     chan struct{}
	progress progressLog
}

func (r *bridgeRun) next() tea.Msg { return <-r.events }

type uiModel struct {
	ctx                      context.Context
	base                     api.Config
	version                  string
	port, draftPort          string
	zh                       bool
	width, height            int
	page                     screen
	maintenance              maintenanceOptions
	mode                     connection
	previousMode             connection
	hasCF, hasTS             bool
	named                    tunnel.NamedRoute
	lanRunning, namedRunning bool
	loopbackRunning          bool
	pairLock                 string
	sockets                  int
	session                  *bridgeRun
	info                     bridgeInfo
	qr                       string
	qrImage                  *image.RGBA
	blink                    blinkFrame
	blinking                 bool
	imageSupport             tea.ImageSupportMsg
	hidden, authenticated    bool
	streams                  int64
	now                      time.Time
	failure                  string
}

func runTUI(ctx context.Context, base api.Config, version string) (*uiModel, error) {
	model := &uiModel{
		ctx: ctx, base: base, version: version, port: "8787", width: 80, height: 24,
		zh: strings.HasPrefix(strings.ToLower(envOr("LC_ALL", envOr("LC_MESSAGES", os.Getenv("LANG")))), "zh"),
	}
	// Keep server diagnostics out of the inline UI. Startup errors
	// and interactive approval instructions are shown by the model.
	output := log.Writer()
	log.SetOutput(io.Discard)
	defer log.SetOutput(output)
	p := tea.NewProgram(model, tea.WithoutSignalHandler())
	// Exit through Update so the final frame also clears a visible pairing QR.
	stop := context.AfterFunc(ctx, func() { p.Send(exitRequest{}) })
	defer stop()
	_, err := p.Run()
	if model.session != nil {
		model.session.cancel()
		<-model.session.done
	}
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

func tick() tea.Cmd {
	return tea.Tick(time.Second, func(t time.Time) tea.Msg { return pulse(t) })
}

func (m *uiModel) Init() tea.Cmd {
	m.check()
	return tea.Batch(tick(), tea.RequestImageSupport)
}

func (m *uiModel) start() tea.Cmd {
	cfg := m.options()
	ctx, cancel := context.WithCancel(m.ctx)
	// At most two events per attempt. Cancellation never depends on the
	// renderer consuming either event, even when the app is already quitting.
	r := &bridgeRun{cancel: cancel, events: make(chan tea.Msg, 2), done: make(chan struct{})}
	m.session = r
	m.page = starting
	m.failure = ""
	m.authenticated, m.hidden, m.streams = false, false, 0
	go func() {
		defer close(r.done)
		defer cancel()
		err := runBridge(ctx, cfg, &r.progress, func(info bridgeInfo) { r.events <- info })
		r.events <- finished{err}
	}()
	return r.next
}

func (m *uiModel) stop() {
	m.page = stopping
	m.clearQR()
	m.session.cancel()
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

func (m *uiModel) choose() tea.Cmd {
	if m.mode == namedTunnel {
		reviewed, wasRunning := m.named, m.namedRunning
		m.check()
		if m.named != reviewed || (wasRunning && !m.namedRunning) {
			// A request to display an existing QR must not start a new tunnel.
			// Show any changed hostname before accepting Enter as well.
			m.page = picker
			return nil
		}
	}
	if m.mode == lan || m.mode == namedTunnel {
		token := existingToken(m.base.Token)
		if url, lock := m.activeRoute(m.mode, token); lock != "" {
			m.page, m.pairLock = pairExisting, lock
			m.hidden = false
			m.info = bridgeInfo{pair: pairingPayload{URL: url, Token: token}, addr: "0.0.0.0:" + m.port, started: time.Now()}
			m.info.device, _ = loadDevice(token, false)
			m.updateQR()
			return nil
		}
	}
	if m.mode == namedTunnel {
		if m.named.Name == "" || !m.hasCF {
			m.page = failed
			m.failure = ""
			return nil
		}
	}
	return m.start()
}

func (m *uiModel) leavePairing() {
	m.page = picker
	m.pairLock = ""
	m.info = bridgeInfo{}
	m.clearQR()
	m.hidden = false
	m.check()
}

func (m *uiModel) returnToPicker() {
	if m.mode == localOnly {
		m.mode = m.previousMode
	}
	m.page = picker
}

func (m *uiModel) selectionScreen() screen {
	if m.mode == localOnly {
		return advanced
	}
	return picker
}

type exitRequest struct{}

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
	visible := (m.page == online || m.page == pairExisting) && m.qrImage != nil && !m.hidden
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
		if m.page == pairExisting || m.page == online {
			m.updateQR()
		}
	case tea.WindowSizeMsg:
		m.width, m.height = msg.Width, msg.Height
		if m.page == pairExisting || m.page == online {
			m.resizeTextQR(m.info.pair)
		}
	case pulse:
		m.now = time.Time(msg)
		if m.page == pairExisting {
			if m.now.Sub(m.info.started) >= time.Minute || !sessionLockHeld(m.pairLock) || existingToken(m.base.Token) != m.info.pair.Token {
				m.leavePairing()
			}
		}
		if m.page == online {
			authenticated, streams := m.info.server.ConnectionStats()
			if authenticated && !m.authenticated {
				m.hidden = true
				m.qrImage = nil
			}
			m.authenticated, m.streams = authenticated, streams
			sockets, _ := kitty.DiscoverSockets(m.base.SocketGlob)
			m.sockets = len(sockets)
		}
		if (m.page == online || m.page == pairExisting) && !m.hidden && m.info.device != nil {
			next := m.currentPair()
			prev := m.info.pair
			if next.URL != prev.URL || next.LocalURL != prev.LocalURL ||
				!slices.Equal(next.Endpoints, prev.Endpoints) || !slices.Equal(next.CloudflareNamed, prev.CloudflareNamed) {
				m.renderQR(next)
			}
		}
		return m, tick()
	case bridgeInfo:
		if m.page == starting {
			m.page = online
			m.info = msg
			m.now = msg.started
			m.updateQR()
		}
		return m, m.session.next
	case finished:
		m.info = bridgeInfo{}
		m.clearQR()
		m.failure = ""
		if m.page != stopping && msg.err != nil && !errors.Is(msg.err, context.Canceled) {
			m.page = failed
			m.failure = m.clean(msg.err.Error() + "\n" + m.session.progress.tail())
		} else {
			m.returnToPicker()
		}
		m.session = nil
		m.check()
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
		case picker:
			switch key {
			case "up", "k", "shift+tab":
				m.mode = (m.mode + phoneModes - 1) % phoneModes
			case "down", "j", "tab":
				m.mode = (m.mode + 1) % phoneModes
			case "1", "2", "3", "4":
				m.mode = connection(key[0] - '1')
			case "a":
				m.previousMode = m.mode
				m.mode = localOnly
				m.page = advanced
			case "r":
				m.check()
			case "p":
				m.page = editPort
				m.draftPort = ""
			case "enter":
				return m, m.choose()
			case "esc":
				return m.quit()
			}
		case advanced:
			switch key {
			case "m":
				m.page = manageBridge
			case "enter":
				return m, m.choose()
			case "p":
				m.page = editPort
				m.draftPort = ""
			case "esc", "a":
				m.returnToPicker()
			}
		case manageBridge:
			switch key {
			case "esc", "m":
				m.page = advanced
			case "1", "2", "3", "4", "5":
				m.maintenance.action = maintenanceChoices[key[0]-'1'].action
				return m.quit()
			}
		case editPort:
			switch {
			case key == "esc":
				m.page = m.selectionScreen()
			case key == "enter":
				if v, err := strconv.ParseUint(m.draftPort, 10, 16); err == nil && v > 0 {
					m.port = strconv.Itoa(int(v))
					m.check()
					m.page = m.selectionScreen()
				}
			case key == "backspace" && m.draftPort != "":
				m.draftPort = m.draftPort[:len(m.draftPort)-1]
			case len(key) == 1 && key[0] >= '0' && key[0] <= '9' && len(m.draftPort) < 5:
				m.draftPort += key
			}
		case starting:
			if key == "esc" {
				m.stop()
			}
		case online, pairExisting:
			switch key {
			case "p", "space":
				m.hidden = !m.hidden
				if m.hidden {
					m.qrImage = nil
				} else {
					m.updateQR()
				}
			case "m", "esc":
				if m.page == pairExisting {
					m.leavePairing()
				} else {
					m.page = confirmStop
				}
			}
		case confirmStop:
			switch key {
			case "y", "enter":
				m.stop()
			case "esc", "n":
				m.page = online
			}
		case failed:
			switch key {
			case "enter", "r":
				return m, m.choose()
			case "p":
				if m.mode == tailnet || m.mode == localOnly {
					m.page = editPort
					m.draftPort = ""
				}
			case "esc", "m":
				m.page = m.selectionScreen()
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

func (m *uiModel) currentPair() pairingPayload {
	pair := m.info.pair
	if m.mode == lan && m.info.device != nil && m.info.addr != "" {
		pair.URL = deriveLANURL(m.info.addr, getOutboundIP)
		if m.page == online {
			pair.LocalURL = pair.URL
		}
		pair.Token = m.info.device.token
	}
	return m.info.device.enrich(pair)
}

func (m *uiModel) clearQR() {
	m.qr, m.qrImage = "", nil
}

func (m *uiModel) resizeTextQR(pair pairingPayload) {
	if pair.URL == "" {
		return
	}
	width := min(96, m.width)
	// Prefer enough room for the instructions alongside a text QR.
	if width >= 76 {
		width -= 31
	}
	m.qr = pairingQR(pair, width, m.height)
}

func (m *uiModel) updateQR() {
	m.renderQR(m.currentPair())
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
