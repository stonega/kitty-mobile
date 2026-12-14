package main

import (
	"context"
	"errors"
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
	setupPage
	exiting
	advanced
	manageBridge
	editPort
	confirmPublic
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
	setup                    setupPlan
	setupRemote              bool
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
	legacyQR                 bool
	hidden, authenticated    bool
	streams                  int64
	now                      time.Time
	failure                  string
}

func runTUI(ctx context.Context, base api.Config, version string, setup bool) (*uiModel, error) {
	model := &uiModel{
		ctx: ctx, base: base, version: version, port: "8787", width: 80, height: 24,
		zh: strings.HasPrefix(strings.ToLower(envOr("LC_ALL", envOr("LC_MESSAGES", os.Getenv("LANG")))), "zh"),
	}
	if setup {
		model.page = setupPage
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
	if m.page == setupPage {
		m.setup = inspectSetup(m.base.SocketGlob)
	}
	return tick()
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
	m.qr = ""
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

func (m *uiModel) pickerChoices() [phoneModes]connection {
	if m.setupRemote {
		return [phoneModes]connection{quickTunnel, namedTunnel, tailnet, lan}
	}
	return [phoneModes]connection{lan, quickTunnel, namedTunnel, tailnet}
}

func (m *uiModel) choose() tea.Cmd {
	m.legacyQR = false
	if m.mode == namedTunnel {
		m.check()
	}
	if m.mode == lan || m.mode == namedTunnel {
		token := existingToken(m.base.Token)
		if url, lock := m.activeRoute(m.mode, token); lock != "" {
			m.page = pairExisting
			m.pairLock = lock
			// Setup ends with a visible QR even when reusing a running bridge.
			m.hidden = !m.setupRemote
			m.setupRemote = false
			m.info = bridgeInfo{pair: pairingPayload{URL: url, Token: token}, started: time.Now()}
			m.info.device, _ = openDevice(token)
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
	if m.mode == quickTunnel || m.mode == namedTunnel {
		m.page = confirmPublic
		return nil
	}
	return m.start()
}

func (m *uiModel) leavePairing() {
	m.page = picker
	m.pairLock = ""
	m.info = bridgeInfo{}
	m.qr = ""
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
	m.qr = ""
	m.info.pair = pairingPayload{}
	return m, tea.Quit
}

func (m *uiModel) Update(message tea.Msg) (tea.Model, tea.Cmd) {
	if m.page == exiting {
		return m, nil
	}
	switch msg := message.(type) {
	case exitRequest:
		return m.quit()
	case tea.WindowSizeMsg:
		m.width, m.height = msg.Width, msg.Height
		if m.page == pairExisting || m.page == online {
			m.updateQR()
		}
	case pulse:
		m.now = time.Time(msg)
		if m.page == pairExisting {
			if m.now.Sub(m.info.started) >= time.Minute || !sessionLockHeld(m.pairLock) {
				m.leavePairing()
			}
		}
		if m.page == online {
			authenticated, streams := m.info.server.ConnectionStats()
			if authenticated && !m.authenticated {
				m.hidden = true
			}
			m.authenticated, m.streams = authenticated, streams
			sockets, _ := kitty.DiscoverSockets(m.base.SocketGlob)
			m.sockets = len(sockets)
		}
		if (m.page == online || m.page == pairExisting) && !m.hidden && m.info.device != nil {
			next := m.currentPair()
			if next.URL != m.info.pair.URL || !slices.Equal(next.Endpoints, m.info.pair.Endpoints) {
				m.updateQR()
			}
		}
		return m, tick()
	case bridgeInfo:
		if m.page == starting {
			m.setupRemote = false
			m.page = online
			m.info = msg
			m.now = msg.started
			m.updateQR()
		}
		return m, m.session.next
	case finished:
		m.info = bridgeInfo{}
		m.qr = ""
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
		case setupPage:
			if key == "esc" {
				return m.quit()
			}
			m.setupKey(key)
		case picker:
			switch key {
			case "up", "k", "shift+tab":
				m.mode = (m.mode + phoneModes - 1) % phoneModes
			case "down", "j", "tab":
				m.mode = (m.mode + 1) % phoneModes
			case "1", "2", "3", "4":
				if key != "4" || !m.setupRemote {
					m.mode = m.pickerChoices()[key[0]-'1']
				}
			case "s":
				if m.setupRemote {
					m.mode = lan
					return m, m.choose()
				}
			case "a":
				if m.setupRemote {
					break
				}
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
				if m.setupRemote {
					m.setupRemote = false
					m.page = setupPage
					m.setup = inspectSetup(m.base.SocketGlob)
					break
				}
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
		case confirmPublic:
			switch key {
			case "y":
				// A config edit must not silently switch the reviewed hostname.
				if m.mode == namedTunnel && tunnel.FindNamedRoute(m.port) != m.named {
					return m, m.choose()
				}
				return m, m.start()
			case "n", "esc":
				m.page = picker
			}
		case starting:
			if key == "esc" {
				m.stop()
			}
		case online, pairExisting:
			switch key {
			case "v":
				if m.info.pair.Version == 2 {
					m.legacyQR = !m.legacyQR
					m.updateQR()
				}
			case "p", "space":
				m.hidden = !m.hidden
				if !m.hidden {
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
	if m.mode == lan && m.info.device != nil {
		addr := m.info.addr
		if addr == "" {
			addr = "0.0.0.0:" + m.port
		}
		pair.URL = deriveLANURL(addr, getOutboundIP)
		if m.info.addr != "" {
			pair.LocalURL = pair.URL
		}
		pair.Token = m.info.device.token
	}
	return m.info.device.enrich(pair)
}

func (m *uiModel) updateQR() {
	m.info.pair = m.currentPair()
	pair := m.info.pair
	m.qr = ""
	if pair.URL == "" {
		return
	}
	if m.legacyQR {
		pair = pairingPayload{URL: pair.URL, LocalURL: pair.LocalURL, Token: pair.Token}
	}
	m.qr = pairingQR(pair, min(m.width, 96), m.height)
}
