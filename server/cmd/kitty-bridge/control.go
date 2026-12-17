package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/service"
	"github.com/stonega/kitty-mobile/server/internal/tunnel"
	"golang.org/x/sys/unix"
)

// Reconstruct the setup choices of live workers, including those started
// before connection settings were persisted. Never save credentials or a
// temporary public URL. Quick Tunnel allocates a new port on every start.
func runningChoices(token string) ([]setupChoice, error) {
	var choices []setupChoice
	var settingsErr error
	for _, r := range routesForToken(token) {
		if !r.background {
			continue
		}
		_, port, err := net.SplitHostPort(r.listener)
		if err != nil {
			return nil, err
		}
		c := setupChoice{Mode: r.mode, Port: port}
		switch r.mode {
		case tailnet:
			c.Port = r.servePort()
		case quickTunnel:
			c.Port = "8787"
		case remoteURL, namedTunnel:
			c.Mode = namedTunnel
			c.Named = tunnel.FindNamedRoute(port)
			if c.Named.Name == "" || r.url != "https://"+c.Named.Hostname ||
				!sessionLockHeld(namedLockPath(c.Named.Name, r.url, port, token)) {
				settingsErr = errors.New("named tunnel settings changed, run kitty-bridge setup")
				continue
			}
		}
		choices = append(choices, c)
	}
	return choices, settingsErr
}

// Keep disabled entries so a live worker left running by Save for later
// cannot re-enable itself the next time the wizard is opened.
type connectionPlan map[connection]setupChoice

func (p connectionPlan) ordered(includeDisabled bool) []setupChoice {
	var result []setupChoice
	for _, mode := range connectionOrder {
		if choice, ok := p[mode]; ok && (includeDisabled || !choice.Disabled) {
			result = append(result, choice)
		}
	}
	return result
}

func (p connectionPlan) enabled(mode connection) bool {
	c, ok := p[mode]
	return ok && !c.Disabled
}

// New and older setup plans both default to LAN. Never override an
// explicit opt-out, and leave the fixed Cloudflare ingress port alone.
func (p connectionPlan) ensureLAN(routes []liveRoute) {
	wifi, configured := p[lan]
	if wifi.Disabled {
		return
	}
	if !configured {
		wifi = setupChoice{Mode: lan, Port: "8787"}
	}
	reserved := func(port string) bool {
		if p.enabled(namedTunnel) && p[namedTunnel].Port == port {
			return true
		}
		// Older Serve workers can still occupy the default loopback port.
		for _, r := range routes {
			if r.mode != lan && r.listener == "127.0.0.1:"+port {
				return true
			}
		}
		return false
	}
	if reserved(wifi.Port) && (!configured || (p.enabled(namedTunnel) && p[namedTunnel].Port == wifi.Port)) {
		for n := 8787; ; n++ {
			if port := fmt.Sprint(n); !reserved(port) {
				wifi.Port = port
				break
			}
		}
	}
	p[lan] = wifi
}

func mergeConnections(active, saved []setupChoice) connectionPlan {
	plan := connectionPlan{}
	for _, c := range active {
		plan[c.Mode] = c
	}
	for _, c := range saved {
		plan[c.Mode] = c
	}
	return plan
}

func saveConnections(token string, choices []setupChoice) error {
	reg, err := registryFor(token)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(reg.dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(reg.dir, ".setup-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	writeErr := json.NewEncoder(f).Encode(choices)
	closeErr := f.Close()
	if writeErr != nil {
		return writeErr
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), reg.choicesPath)
}

func savedConnections(token string) ([]setupChoice, error) {
	if token == "" {
		return nil, nil
	}
	reg, err := registryFor(token)
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(reg.choicesPath)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var choices []setupChoice
	if err := json.Unmarshal(data, &choices); err != nil || len(choices) == 0 {
		return nil, errors.New("invalid connection settings, run kitty-bridge setup")
	}
	return choices, nil
}

func lockControl(token string) (func(), error) {
	// Serialize discovery and launch. Two simultaneous starts could otherwise
	// both allocate a fresh Quick Tunnel. Keep the lock file in place so that
	// queued commands always lock the same inode, even across restarts.
	if token == "" {
		return func() {}, nil
	}
	path := sessionLockPath("control", "", "", token)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|unix.O_NOFOLLOW, 0600)
	if errors.Is(err, os.ErrNotExist) {
		return func() {}, nil
	}
	if err != nil {
		return nil, err
	}
	if err := unix.Flock(int(f.Fd()), unix.LOCK_EX); err != nil {
		f.Close()
		return nil, err
	}
	return func() { f.Close() }, nil
}

func controlBridge(action, token string, out io.Writer, zh bool) error {
	unlock, err := lockControl(token)
	if err != nil {
		return err
	}
	defer unlock()
	m := uiModel{zh: zh}
	t := m.t
	active, activeErr := runningChoices(token)
	running := len(active) > 0 || activeErr != nil
	saved, err := savedConnections(token)
	plan := mergeConnections(active, saved)
	if err == nil && activeErr != nil && !plan.enabled(namedTunnel) {
		err = activeErr
	}
	if running && err == nil && len(plan) > len(saved) {
		// Retain live workers from older setups, respecting deferred edits.
		err = saveConnections(token, plan.ordered(true))
	}
	svcState := service.Inspect(service.Config{})
	svcInstalled := svcState != service.NotInstalled && svcState != service.Unknown
	svcRunning := svcState == service.Running || svcState == service.Loaded

	if action == stopCommand {
		if running && err != nil {
			fmt.Fprintln(out, t("Could not save current settings. Run kitty-bridge setup before starting again.", "无法保存当前设置。请使用 kitty-bridge setup 重新配置。"))
		}
		stoppedAny := false
		if svcRunning {
			if err := service.Control(service.Config{}, stopCommand); err != nil {
				return err
			}
			stoppedAny = true
		}
		if running {
			if err := stopSetupBridges(token); err != nil {
				return err
			}
			stoppedAny = true
		}
		if stoppedAny {
			fmt.Fprintln(out, t("Bridge stopped.", "桥接已停止。"))
			return nil
		}
		if len(plan) == 0 && !svcInstalled {
			return controlUserService(action, out, zh)
		}
		fmt.Fprintln(out, t("Bridge already stopped.", "桥接已停止。"))
		return nil
	}
	if err != nil {
		return err
	}
	if len(plan) == 0 {
		return controlUserService(action, out, zh)
	}
	if _, configured := plan[lan]; !configured && len(plan.ordered(false)) > 0 {
		plan.ensureLAN(routesForToken(token))
		if err := saveConnections(token, plan.ordered(true)); err != nil {
			return err
		}
		fmt.Fprintln(out, t("LAN enabled by default · HTTP on all interfaces · Port ", "局域网默认开启 · HTTP 监听所有网络接口 · 端口 ")+plan[lan].Port)
	}
	choices := plan.ordered(false)
	if len(choices) == 0 {
		if (running || svcRunning) && action == restartCommand {
			if svcRunning {
				if err := service.Control(service.Config{}, stopCommand); err != nil {
					return err
				}
			}
			if err := stopSetupBridges(token); err != nil {
				return err
			}
		}
		fmt.Fprintln(out, t("No enabled connections. Run kitty-bridge to configure one.", "尚未启用连接。运行 kitty-bridge 可配置连接。"))
		return nil
	}
	if svcInstalled {
		if action == startCommand && svcRunning {
			fmt.Fprintln(out, t("Bridge already running.", "桥接已在运行。"))
			return nil
		}
		// Stop any legacy detached workers before handing over to the user service.
		if running && !svcRunning {
			if err := stopSetupBridges(token); err != nil {
				return err
			}
		}
		svcAction := action
		if action == restartCommand && !svcRunning {
			svcAction = startCommand
		}
		if err := service.Control(service.Config{}, svcAction); err != nil {
			return err
		}
		waitForRoutes(token, 4*time.Second)
		fmt.Fprintln(out, t("Bridge running. Run kitty-bridge to view the pairing QR.", "桥接已在后台运行。运行 kitty-bridge 查看配对码。"))
		return nil
	}
	if running && action == startCommand {
		if activeErr != nil {
			return activeErr
		}
		choices = slices.DeleteFunc(choices, func(c setupChoice) bool {
			return slices.ContainsFunc(active, func(a setupChoice) bool { return a.Mode == c.Mode })
		})
		if len(choices) == 0 {
			fmt.Fprintln(out, t("Bridge already running.", "桥接已在运行。"))
			return nil
		}
	}
	m.base.Token = token
	if err := m.launchConnections(choices, running && action == restartCommand, out); err != nil {
		return err
	}
	fmt.Fprintln(out, t("Bridge running. Run kitty-bridge to view the pairing QR.", "桥接已在后台运行。运行 kitty-bridge 查看配对码。"))
	return nil
}

func canManageUserService() bool {
	if os.Getenv("KITTY_BRIDGE_NO_SERVICE") != "" {
		return false
	}
	exe, err := os.Executable()
	if err != nil || strings.HasSuffix(exe, ".test") {
		return false
	}
	switch runtime.GOOS {
	case "linux":
		_, err := exec.LookPath("systemctl")
		return err == nil
	case "darwin":
		_, err := exec.LookPath("launchctl")
		return err == nil
	default:
		return false
	}
}

func tryInstallSavedService() bool {
	if !canManageUserService() {
		return false
	}
	_, err := service.Install(service.Config{UseSavedSetup: true})
	return err == nil
}

func waitForRoutes(token string, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if routes := routesForToken(token); len(routes) > 0 && routes[0].url != "" {
			return true
		}
		time.Sleep(150 * time.Millisecond)
	}
	return len(routesForToken(token)) > 0
}

func toggleAutostart(token string, out io.Writer, zh bool) error {
	m := uiModel{zh: zh}
	t := m.t
	state := service.Inspect(service.Config{})
	if state != service.NotInstalled && state != service.Unknown {
		msg, err := service.Uninstall(service.Config{})
		if err != nil {
			return err
		}
		fmt.Fprintln(out, msg)
		return nil
	}
	// Stop any detached workers first so the newly started user service owns the ports cleanly.
	if err := stopSetupBridges(token); err != nil {
		return err
	}
	cfg := service.Config{}
	if saved, err := savedConnections(token); err == nil && len(saved) > 0 {
		cfg.UseSavedSetup = true
	}
	msg, err := service.Install(cfg)
	if err != nil {
		return err
	}
	fmt.Fprintln(out, msg)
	waitForRoutes(token, 4*time.Second)
	fmt.Fprintln(out, t("Login autostart enabled.", "已开启开机自启。"))
	return nil
}

func (m *uiModel) launchConnections(choices []setupChoice, restart bool, out io.Writer) error {
	t := m.t
	// Validate every saved choice before interrupting a working connection.
	var failures []error
	var ready []setupChoice
	for _, choice := range choices {
		var err error
		switch {
		case !choice.valid():
			err = errors.New(t("Connection settings changed. Run kitty-bridge setup.", "连接设置已变更，请运行 kitty-bridge setup。"))
		case choice.Mode == quickTunnel || choice.Mode == namedTunnel:
			if _, e := tunnel.FindCloudflared(); e != nil {
				err = errors.New(t("Install cloudflared and try again.", "请安装 cloudflared 后重试。"))
			}
		case choice.Mode == tailnet:
			running := slices.ContainsFunc(routesForToken(m.base.Token), func(r liveRoute) bool {
				return r.background && r.mode == tailnet && r.servePort() == choice.Port
			})
			err = tunnel.CheckTailscale(choice.Port, running)
		}
		if err != nil {
			failures = append(failures, fmt.Errorf("%s: %w", m.title(choice.Mode), err))
		} else {
			ready = append(ready, choice)
		}
	}
	if restart {
		if len(failures) > 0 {
			return errors.Join(failures...)
		}
		if err := stopSetupBridges(m.base.Token); err != nil {
			return err
		}
	}
	for _, choice := range ready {
		m.mode, m.port, m.named = choice.Mode, choice.Port, choice.Named
		if _, err := m.startBackground(out); err != nil {
			failures = append(failures, fmt.Errorf("%s: %w", m.title(choice.Mode), err))
		} else {
			fmt.Fprintln(out, t("Running  ", "已启动  ")+m.title(choice.Mode))
		}
	}
	return errors.Join(failures...)
}

// Existing systemd and launchd installations may predate setup. Only use
// the service manager if there is no setup-managed connection.
func controlUserService(action string, out io.Writer, zh bool) error {
	m := uiModel{zh: zh}
	t := m.t
	cfg := service.Config{}
	state := service.Inspect(cfg)
	switch state {
	case service.NotInstalled:
		if action == stopCommand {
			fmt.Fprintln(out, t("No managed bridge is running.", "没有正在运行的后台桥接。"))
			return nil
		}
		return errors.New(t("No saved connection. Run kitty-bridge setup first.", "尚未配置连接，请先运行 kitty-bridge setup。"))
	case service.Unknown:
		return errors.New(t("Cannot check the user service. Run kitty-bridge -service-status.", "无法检查用户服务。请运行 kitty-bridge -service-status。"))
	case service.Stopped:
		if action == stopCommand {
			fmt.Fprintln(out, t("User service already stopped.", "用户服务已停止。"))
			return nil
		}
		action = startCommand
	case service.Loaded, service.Running:
		if action == startCommand {
			fmt.Fprintln(out, t("User service already running.", "用户服务已在运行。"))
			return nil
		}
	}
	if err := service.Control(cfg, action); err != nil {
		return err
	}
	if action == stopCommand {
		fmt.Fprintln(out, t("User service stopped.", "用户服务已停止。"))
	} else {
		fmt.Fprintln(out, t("User service started.", "用户服务已启动。"))
	}
	return nil
}
