package main

import (
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	tea "charm.land/bubbletea/v2"
	lg "charm.land/lipgloss/v2"
	"github.com/stonega/kitty-mobile/server/internal/api"
)

func testModel(t *testing.T) *uiModel {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	t.Setenv("PATH", home)
	m := &uiModel{ctx: t.Context(), version: "vtest", port: "8787", width: 80, height: 24,
		base: api.Config{Token: strings.Repeat("1234", 12), SocketGlob: filepath.Join(home, "none-*")}}
	t.Cleanup(func() {
		if m.session != nil {
			m.session.cancel()
			<-m.session.done
		}
	})
	m.Init()
	return m
}

func press(m *uiModel, code rune) tea.Cmd {
	_, cmd := m.Update(tea.KeyPressMsg{Code: code})
	return cmd
}

func advance(t *testing.T, m *uiModel, cmd tea.Cmd) tea.Cmd {
	t.Helper()
	if cmd == nil {
		t.Fatal("expected a pending bridge event")
	}
	result := make(chan tea.Msg, 1)
	go func() { result <- cmd() }()
	select {
	case msg := <-result:
		_, next := m.Update(msg)
		return next
	case <-time.After(6 * time.Second):
		t.Fatal("bridge did not respond")
		return nil
	}
}

func TestPickerDefaultsAndModes(t *testing.T) {
	m := testModel(t)
	if m.mode != lan || m.session != nil || !strings.Contains(m.View().Content, "No account") {
		t.Fatal("picker must start offline")
	}
	press(m, tea.KeyDown)
	press(m, 'l')
	if !m.zh || !strings.Contains(m.View().Content, "免注册") {
		t.Fatal("Chinese account-free instructions missing")
	}
	if m.page != picker || m.session != nil || !strings.Contains(m.View().Content, "公网") {
		t.Fatal("picker must explain public access before starting")
	}
	press(m, 'p')
	for _, ch := range "99999" {
		press(m, ch)
	}
	press(m, tea.KeyEnter)
	if m.page != editPort {
		t.Fatal("invalid port accepted")
	}
	press(m, tea.KeyEsc)
	press(m, 'p')
	for _, ch := range "9876" {
		press(m, ch)
	}
	press(m, tea.KeyEnter)
	for i, addr := range []string{"0.0.0.0:9876", "127.0.0.1:0", "127.0.0.1:9876", "127.0.0.1:9876"} {
		press(m, '1'+rune(i))
		cfg := m.options()
		if m.mode != connection(i) || cfg.addr != addr || cfg.quick != (i == 1) || cfg.tailscale != (i == 3) || cfg.cloudflare {
			t.Errorf("incorrect configuration for mode %d", i+1)
		}
	}
}

func TestAdvancedLocalOnly(t *testing.T) {
	m := testModel(t)
	view := m.View().Content
	if strings.Contains(view, "This computer only") || !strings.Contains(view, "Advanced settings") {
		t.Fatal("local-only mode should be inside advanced settings")
	}
	press(m, tea.KeyUp)
	press(m, '5')
	if m.mode != tailnet {
		t.Fatal("the picker must wrap between the four phone modes")
	}
	press(m, tea.KeyDown)
	if m.mode != lan {
		t.Fatal("down from Tailscale should wrap to Wi-Fi")
	}
	press(m, '3')
	press(m, 'a')
	if m.page != advanced || m.session != nil || !strings.Contains(m.View().Content, "This computer only") {
		t.Fatal("opening advanced settings must not start a listener")
	}
	press(m, 'l')
	if !strings.Contains(m.View().Content, "高级设置") || !strings.Contains(m.View().Content, "仅限本机") {
		t.Fatal("missing Chinese advanced settings")
	}
	press(m, 'p')
	press(m, tea.KeyEsc)
	if m.page != advanced {
		t.Fatal("cancel port edit should return to advanced settings")
	}
	press(m, tea.KeyEsc)
	if m.page != picker || m.mode != namedTunnel {
		t.Fatal("leaving advanced settings should restore the highlighted mode")
	}
	press(m, 'a')
	press(m, 'p')
	for _, ch := range "9876" {
		press(m, ch)
	}
	press(m, tea.KeyEnter)
	if m.page != advanced || m.options().addr != "127.0.0.1:9876" || m.session != nil {
		t.Fatal("changing port should keep the local-only mode pending")
	}
	m.port = "0"
	wait := advance(t, m, press(m, tea.KeyEnter))
	if m.page != online || !strings.HasPrefix(m.info.addr, "127.0.0.1:") || m.info.pair.URL != "" || m.qr != "" {
		t.Fatal("expected only a loopback listener without a pairing QR")
	}
	press(m, 'm')
	press(m, tea.KeyEnter)
	advance(t, m, wait)
	if m.page != picker || m.mode != namedTunnel {
		t.Fatal("stopping local mode should return to the previous phone selection")
	}
}

func TestPickerReusesLANBridge(t *testing.T) {
	owner := testModel(t)
	owner.port = "0"
	token, err := generateToken()
	if err != nil {
		t.Fatal(err)
	}
	owner.base.Token = token
	wait := advance(t, owner, press(owner, tea.KeyEnter))
	if owner.page != online {
		t.Fatal(owner.failure)
	}
	_, port, err := net.SplitHostPort(owner.info.addr)
	if err != nil {
		t.Fatal(err)
	}
	other := &uiModel{ctx: t.Context(), base: owner.base, port: port, width: 80, height: 24}
	other.Init()
	if !other.lanRunning || !strings.Contains(other.View().Content, "● Running") {
		t.Fatal("picker did not label the running listener")
	}
	press(other, '1')
	if cmd := press(other, tea.KeyEnter); cmd != nil || other.page != pairExisting || other.session != nil {
		t.Fatal("started a second listener instead of reusing the running bridge")
	}
	if other.hidden || other.info.pair.URL != owner.info.pair.LocalURL || other.info.pair.LocalURL != "" ||
		other.info.pair.Token != token {
		t.Fatal("wrong LAN pairing details")
	}
	if other.info.pair.URL != "" && !strings.Contains(other.View().Content, "████") {
		t.Fatal("could not reveal the LAN pairing QR")
	}
	press(other, tea.KeyEsc)
	if other.qr != "" || other.info.pair.Token != "" || other.pairLock != "" || !other.lanRunning {
		t.Fatal("leaving the pairing view retained data or stopped the listener")
	}
	other.base.Token = "unrelated"
	other.check()
	if other.lanRunning {
		t.Fatal("paired to a bridge with a different token")
	}
	other.base.Token = token
	press(other, tea.KeyEnter)
	press(owner, 'm')
	press(owner, 'y')
	advance(t, owner, wait)
	other.Update(pulse(time.Now()))
	if other.page != picker || other.qr != "" || other.lanRunning {
		t.Fatal("stopped bridge still available")
	}
}

func TestPickerDoesNotReuseBusyPortOrStaleLock(t *testing.T) {
	m := testModel(t)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	_, m.port, _ = net.SplitHostPort(ln.Addr().String())
	stale := listenerLockPath("0.0.0.0", m.port, m.base.Token)
	if err := os.MkdirAll(filepath.Dir(stale), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(stale, nil, 0600); err != nil {
		t.Fatal(err)
	}
	advance(t, m, press(m, tea.KeyEnter))
	if m.page != failed || m.qr != "" || !strings.Contains(m.View().Content, "is busy") {
		t.Fatal("mistook another process for a bridge")
	}
}

func TestPickerTailscaleAlternatePort(t *testing.T) {
	m := testModel(t)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	_, m.port, _ = net.SplitHostPort(ln.Addr().String())
	script := `#!/bin/sh
[ "$*" = "status --json --peers=false" ] || exit 1
echo '{"BackendState":"NeedsLogin"}'
`
	if err := os.WriteFile(filepath.Join(os.Getenv("HOME"), "tailscale"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	press(m, '4')
	advance(t, m, press(m, tea.KeyEnter))
	if m.page != failed || !strings.Contains(m.View().Content, "P Change port") {
		t.Fatal("expected a way to keep the current service running")
	}
	free, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_, port, _ := net.SplitHostPort(free.Addr().String())
	free.Close()
	press(m, 'p')
	for _, ch := range port {
		press(m, ch)
	}
	press(m, tea.KeyEnter)
	if m.page != picker || m.mode != tailnet || m.port != port || m.options().addr != "127.0.0.1:"+port {
		t.Fatal("port change lost the Tailscale selection")
	}
	advance(t, m, press(m, tea.KeyEnter))
	if m.page != failed || !strings.Contains(m.View().Content, "sudo tailscale up") {
		t.Fatal("expected sign-in guidance on the unused port")
	}
}

func TestPickerNamedTunnel(t *testing.T) {
	m := testModel(t)
	home := os.Getenv("HOME")
	dir := filepath.Join(home, ".cloudflared")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	script := `#!/bin/sh
[ "$*" = "tunnel --config $HOME/.cloudflared/config.yml --no-autoupdate run kitty" ] || exit 1
echo ready > "$HOME/started"
exec /bin/sleep 30
`
	if err := os.WriteFile(filepath.Join(home, "cloudflared"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	press(m, '3')
	press(m, tea.KeyEnter)
	if m.page != failed || m.session != nil || !strings.Contains(m.View().Content, "config.yml") {
		t.Fatal("missing config should give setup help without a fallback")
	}
	press(m, tea.KeyEsc)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_, port, _ := net.SplitHostPort(ln.Addr().String())
	ln.Close()
	writeConfig := func(host string) {
		cfg := "tunnel: kitty\ningress:\n  - hostname: unrelated.example.com\n    service: http://localhost:80\n  - hostname: " + host + "\n    service: http://127.0.0.1:" + port + "\n  - service: http_status:404\n"
		if err := os.WriteFile(filepath.Join(dir, "config.yml"), []byte(cfg), 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeConfig("old.example.com")
	press(m, 'p')
	for _, ch := range port {
		press(m, ch)
	}
	press(m, tea.KeyEnter)
	if !strings.Contains(m.View().Content, "Configured") {
		t.Fatal("new port did not refresh named tunnel status")
	}
	if m.page != picker || m.session != nil || !strings.Contains(m.View().Content, "https://old.example.com") {
		t.Fatal("name must be confirmed before publishing")
	}
	writeConfig("bridge.example.com")
	press(m, tea.KeyEnter)
	if m.page != picker || m.session != nil || !strings.Contains(m.View().Content, "https://bridge.example.com") {
		t.Fatal("config changed without a second confirmation")
	}
	wait := advance(t, m, press(m, tea.KeyEnter))
	if m.page != online || m.info.pair.URL != "https://bridge.example.com" || m.info.pair.LocalURL != "" ||
		m.info.addr != "127.0.0.1:"+port || m.qr == "" {
		t.Fatalf("wrong named tunnel state: %v", m.failure)
	}
	for deadline := time.Now().Add(2 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if _, err := os.Stat(filepath.Join(home, "started")); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("named tunnel did not start with the reviewed config")
		}
	}
	// The second terminal can pair without trying to start or stop the first.
	other := &uiModel{ctx: t.Context(), port: port, base: m.base, width: 80, height: 24, mode: namedTunnel}
	press(other, '1')
	advance(t, other, press(other, tea.KeyEnter))
	if other.page != failed || other.lanRunning || other.qr != "" || !strings.Contains(other.View().Content, "local access only") {
		t.Fatal("mistook a loopback-only tunnel for a LAN listener")
	}
	press(other, tea.KeyEsc)
	press(other, '3')
	other.base.Token = "different"
	press(other, tea.KeyEnter)
	if other.page != picker || other.namedRunning || other.session != nil {
		t.Fatal("a vanished route must not start a new public tunnel")
	}
	advance(t, other, press(other, tea.KeyEnter))
	if other.page != failed || other.qr != "" {
		t.Fatal("reused another token's session")
	}
	press(other, tea.KeyEsc)
	other.base.Token = m.base.Token
	press(other, tea.KeyEnter)
	if other.page != pairExisting || other.session != nil || other.hidden {
		t.Fatal("did not recognize an existing named tunnel")
	}
	if !strings.Contains(other.View().Content, "████") {
		t.Fatal("existing pairing QR missing")
	}
	other.Update(pulse(other.info.started.Add(time.Minute)))
	if other.page != picker || other.info.pair.Token != "" || other.qr != "" {
		t.Fatal("pairing information survived timeout")
	}
	press(other, tea.KeyEnter)
	press(other, tea.KeyEsc)
	if other.page != picker || m.page != online || other.qr != "" {
		t.Fatal("closing the second terminal disturbed the first")
	}
	press(other, tea.KeyEnter)
	press(m, 'm')
	press(m, 'y')
	advance(t, m, wait)
	other.Update(pulse(time.Now()))
	if other.page != picker {
		t.Fatal("stopped service still offers pairing")
	}
	if m.page != picker || m.session != nil || m.qr != "" {
		t.Fatal("named tunnel did not shut down")
	}
}

func TestPickerQuickPairAndStop(t *testing.T) {
	m := testModel(t)
	dir := os.Getenv("HOME")
	const url = "https://four-sunny-words-today.trycloudflare.com"
	if err := os.Mkdir(filepath.Join(dir, ".cloudflared"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".cloudflared", "config.yml"), []byte("tunnel: existing\ningress:\n  - hostname: ignored.test\n"), 0600); err != nil {
		t.Fatal(err)
	}
	script := "#!/bin/sh\n[ \"$2\" = --config ] && [ \"$3\" = /dev/null ] || exit 1\necho " + url + " >&2\nexec /bin/sleep 30\n"
	if err := os.WriteFile(filepath.Join(dir, "cloudflared"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	press(m, '2')
	wait := advance(t, m, press(m, tea.KeyEnter))
	if m.page != online || m.info.pair.URL != url || m.info.pair.LocalURL != "" || !strings.HasPrefix(m.info.addr, "127.0.0.1:") {
		t.Fatalf("unexpected remote connection or failure: %s", m.failure)
	}
	// A single backup LAN address lives in LocalURL, outside Endpoints.
	// Moving between networks must refresh the QR even with a stable tunnel.
	for _, local := range []string{"http://192.168.1.42:8787", "http://192.168.2.55:8787"} {
		release, err := m.info.device.publish(pairingPayload{URL: local, LocalURL: local}, "")
		if err != nil {
			t.Fatal(err)
		}
		before := m.qr
		m.Update(pulse(time.Now()))
		release()
		if m.info.pair.LocalURL != local || m.info.pair.URL != url || m.qr == before || m.qr == "" {
			t.Fatal("the visible tunnel QR did not follow the Wi-Fi address")
		}
	}
	m.Update(pulse(time.Now()))
	if m.info.pair.LocalURL != "" {
		t.Fatal("stopped LAN address still present in QR")
	}
	view := m.View().Content
	if !strings.Contains(view, "████") || strings.Contains(view, m.base.Token) {
		t.Fatal("expected a private QR without a plaintext token")
	}
	m.Update(tea.WindowSizeMsg{Width: 37, Height: 12})
	if small := m.View().Content; strings.Contains(small, "████") || !strings.Contains(small, "Enlarge") {
		t.Fatal("QR would be truncated")
	}
	m.Update(tea.WindowSizeMsg{Width: 80, Height: 24})

	client := &http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{}}
	defer client.CloseIdleConnections()
	base := "http://" + m.info.addr
	for _, check := range []struct {
		path string
		auth bool
		want int
	}{
		{"/api/health", false, 200}, {"/api/sessions", false, 401}, {"/api/sessions", true, 200},
	} {
		req, err := http.NewRequest(http.MethodGet, base+check.path, nil)
		if err != nil {
			t.Fatal(err)
		}
		if check.auth {
			req.Header.Set("Authorization", "Bearer "+m.base.Token)
		}
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		m.Update(pulse(time.Now()))
		if res.StatusCode != check.want || m.hidden != check.auth {
			t.Fatalf("HTTP %d, hidden %t", res.StatusCode, m.hidden)
		}
	}
	if strings.Contains(m.View().Content, "████") {
		t.Fatal("QR stayed visible after authentication")
	}
	press(m, 'p')
	m.Update(pulse(time.Now()))
	if m.hidden {
		t.Fatal("manual reveal did not persist")
	}
	press(m, 'm')
	press(m, tea.KeyEsc)
	if m.page != online {
		t.Fatal("could not resume")
	}
	press(m, 'm')
	press(m, tea.KeyEnter)
	advance(t, m, wait)
	if m.page != picker || m.qr != "" || m.info.pair.Token != "" {
		t.Fatal("pairing data survived stop")
	}
	if res, err := client.Get(base + "/api/health"); err == nil {
		res.Body.Close()
		t.Fatal("listener survived switching")
	}
}

func TestPickerFailedStartAndCancel(t *testing.T) {
	m := testModel(t)
	press(m, '2')
	advance(t, m, press(m, tea.KeyEnter))
	if m.page != failed || !strings.Contains(m.View().Content, "cloudflared") {
		t.Fatal("missing install guidance")
	}
	if err := os.WriteFile(filepath.Join(os.Getenv("HOME"), "cloudflared"), []byte("#!/bin/sh\nexec /bin/sleep 30\n"), 0700); err != nil {
		t.Fatal(err)
	}
	wait := press(m, 'r')
	press(m, tea.KeyEsc)
	advance(t, m, wait)
	if m.page != picker || m.session != nil {
		t.Fatal("failed to cancel startup")
	}
}

func TestPickerSizeAndErrorSafety(t *testing.T) {
	m := testModel(t)
	m.session = &bridgeRun{}
	m.Update(finished{errors.New("\x1b[2J" + m.base.Token)})
	if strings.Contains(m.failure, m.base.Token) || strings.Contains(m.failure, "\x1b") {
		t.Fatal("unsafe diagnostic")
	}
	for _, page := range []screen{picker, advanced, manageBridge, editPort, failed, confirmStop, stopping} {
		m.page = page
		for _, zh := range []bool{true, false} {
			m.zh = zh
			for _, size := range [][2]int{{0, 0}, {42, 14}, {66, 20}, {80, 24}, {118, 39}} {
				m.Update(tea.WindowSizeMsg{Width: size[0], Height: size[1]})
				view := m.View()
				if view.AltScreen || lg.Width(view.Content) > max(1, size[0]) || lg.Height(view.Content) > max(1, size[1]) {
					t.Fatalf("overflow %v on page %d (%d×%d)", size, page, lg.Width(view.Content), lg.Height(view.Content))
				}
			}
		}
	}
}
