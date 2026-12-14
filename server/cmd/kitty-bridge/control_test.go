package main

import (
	"io"
	"os"
	"strings"
	"testing"
)

func TestPrintRunningQR(t *testing.T) {
	m := testModel(t)
	t.Setenv("TERM", "xterm-256color")
	token := m.base.Token
	var out strings.Builder
	if err := printRunningQR(&out, token, false); err == nil || out.Len() != 0 {
		t.Fatal("a missing bridge must not open a picker or print a QR")
	}
	reg, err := registryFor(token)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(reg.dir); !os.IsNotExist(err) {
		t.Fatal("looking for a running bridge should not create configuration")
	}
	d, err := openDevice(token)
	if err != nil {
		t.Fatal(err)
	}
	const wifi = "http://192.168.1.20:9876"
	const remote = "https://example.test"
	release, err := d.publish(pairingPayload{URL: remote, LocalURL: wifi}, "192.168.1.20:9876")
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if routes := routesForToken(token); len(routes) != 2 || routes[0].url != remote {
		t.Fatal("the default QR should prefer the named tunnel to Wi-Fi")
	}
	pair, err := runningPairing(token, false)
	if err != nil || pair.LocalURL != wifi || strings.Count(compactPairing(pair), wifi) != 1 {
		t.Fatal("the full and compact QR should each contain the current LAN URL once")
	}
	if err := printRunningQR(&out, "other-token", false); err == nil || out.Len() != 0 {
		t.Fatal("a different token must not see the QR")
	}
	if err := printRunningQR(&out, token, false); err != nil {
		t.Fatal(err)
	}
	if strings.Count(out.String(), "=^.^=") != 1 || len(d.endpoints()) != 2 {
		t.Fatal("print exactly one QR and leave the connection running")
	}
	printed := out.String()
	heading := strings.Index(printed, "Phone connection order")
	if heading <= strings.LastIndex(printed, "█") || strings.Count(printed, remote) != 1 ||
		strings.Count(printed, wifi) != 1 || strings.Index(printed, wifi) >= strings.Index(printed, remote) {
		t.Fatal("expected the live LAN first, then remote addresses below the code")
	}
	for _, s := range []string{token, "Open Kitty", "kitty-bridge", "Quit", "\x1b[2J"} {
		if strings.Contains(out.String(), s) {
			t.Fatal("standalone QR must not print credentials, setup instructions or a menu")
		}
	}
}

func TestPairingDetails(t *testing.T) {
	const token = "private-credential"
	pair := pairingPayload{Name: "workstation\n\x1b[31m" + token, Token: token}
	routes := []liveRoute{
		{mode: tailnet, url: "https://work.example.ts.net:8787"},
		{mode: namedTunnel, url: "https://bridge.example.org"},
		{mode: quickTunnel, url: "https://short.trycloudflare.com"},
		{mode: lan, url: "http://192.168.1.23:8788"},
		{mode: lan, listener: "[::]:9999"},
	}
	plain := pairingDetails(pair, routes, false, false, 80)
	lines := strings.Split(plain, "\n")
	if len(lines) != 5 || !strings.Contains(lines[0], "workstation") ||
		strings.ContainsAny(plain, "\x1b") || strings.Contains(plain, token) || strings.Contains(plain, "9999") {
		t.Fatal("expected a single sanitized heading and one line per advertised address")
	}
	for i, want := range []struct{ label, url string }{
		{"LAN · Same Wi-Fi", routes[3].url},
		{"Tailscale", routes[0].url},
		{"Cloudflare · Named Tunnel", routes[1].url},
		{"Cloudflare · Quick Tunnel", routes[2].url},
	} {
		if !strings.Contains(lines[i+1], want.label) || !strings.HasSuffix(lines[i+1], want.url) {
			t.Errorf("wrong provider or address on line %d", i+1)
		}
	}
	narrow := pairingDetails(pair, routes, true, true, 40)
	for _, text := range []string{"手机连接顺序", "Cloudflare · 固定域名", "Cloudflare · 临时隧道", "LAN · 同一 Wi-Fi", "\x1b[", "\n    " + routes[0].url} {
		if !strings.Contains(narrow, text) {
			t.Errorf("missing %q in narrow, colored Chinese details", text)
		}
	}
}

func TestControlBackgroundConnections(t *testing.T) {
	token := testModel(t).base.Token
	d, err := openDevice(token)
	if err != nil {
		t.Fatal(err)
	}
	const quick = "https://four-sunny-words-today.trycloudflare.com"
	const foreground = "https://example.test"
	if err := saveConnections(token, []setupChoice{{Mode: lan, Port: "8787", Disabled: true}}); err != nil {
		t.Fatal(err)
	}
	foregroundRelease, err := d.publish(pairingPayload{URL: foreground}, "127.0.0.1:8788")
	if err != nil {
		t.Fatal(err)
	}
	defer foregroundRelease()
	for listener, url := range map[string]string{
		"127.0.0.1:43210": quick,
		"127.0.0.1:40000": "https://my-computer.example.ts.net:9876",
	} {
		_, release, err := d.register(pairingPayload{URL: url}, listener, true)
		if err != nil {
			t.Fatal(err)
		}
		defer release()
	}
	var out strings.Builder
	if err := controlBridge(startCommand, token, &out, false); err != nil || !strings.Contains(out.String(), "already running") {
		t.Fatal("starting a running bridge must be a no-op")
	}
	if err := controlBridge(restartCommand, token, &out, false); err == nil || len(d.endpoints()) != 3 {
		t.Fatal("a missing tunnel executable should prevent restart before anything is stopped")
	}
	for range 2 {
		if err := controlBridge(stopCommand, token, &out, false); err != nil {
			t.Fatal(err)
		}
		if urls := d.endpoints(); len(urls) != 1 || urls[0] != foreground {
			t.Fatal("stop must leave foreground bridges alone")
		}
	}
	choices, err := savedConnections(token)
	if err != nil || len(choices) != 3 || choices[0].Mode != tailnet || choices[1].Mode != quickTunnel || choices[0].Port != "9876" || !choices[2].Disabled {
		t.Fatalf("did not save the background settings: %v %v", choices, err)
	}
	if other, err := savedConnections("different-token"); err != nil || len(other) != 0 {
		t.Fatal("connection settings must be scoped to this token")
	}
	data, err := os.ReadFile(d.choicesPath)
	if err != nil || strings.Contains(string(data), token) || strings.Contains(string(data), quick) || strings.Contains(string(data), "43210") {
		t.Fatal("saved settings must exclude the credential and temporary address")
	}
	if info, err := os.Stat(d.choicesPath); err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("connection settings must be private")
	}
}

func TestDefaultLANPort(t *testing.T) {
	for _, tc := range []struct {
		plan connectionPlan
		live []liveRoute
		want string
	}{
		{connectionPlan{quickTunnel: {Mode: quickTunnel}}, nil, "8787"},
		{connectionPlan{namedTunnel: {Mode: namedTunnel, Port: "8787"}}, nil, "8788"},
		{connectionPlan{tailnet: {Mode: tailnet}}, []liveRoute{{mode: tailnet, listener: "127.0.0.1:8787"}}, "8788"},
		{connectionPlan{lan: {Mode: lan, Port: "9000"}}, nil, "9000"},
	} {
		tc.plan.ensureLAN(tc.live)
		if got := tc.plan[lan]; got.Disabled || got.Mode != lan || got.Port != tc.want {
			t.Fatalf("LAN settings %v, expected port %s", got, tc.want)
		}
	}
}

func TestChangedNamedSettingsDoNotBlockStop(t *testing.T) {
	token := testModel(t).base.Token
	d, err := openDevice(token)
	if err != nil {
		t.Fatal(err)
	}
	_, release, err := d.register(pairingPayload{URL: "https://previous.example.test"}, "127.0.0.1:8787", true)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if err := controlBridge(restartCommand, token, io.Discard, false); err == nil || len(d.endpoints()) != 1 {
		t.Fatal("restart must preserve a live tunnel when the original settings cannot be verified")
	}
	if err := controlBridge(stopCommand, token, io.Discard, false); err != nil || len(d.endpoints()) != 0 {
		t.Fatal("stop must work even if the tunnel settings changed")
	}
}

func TestStartNeedsSavedSettings(t *testing.T) {
	token := testModel(t).base.Token
	for _, command := range []string{startCommand, restartCommand} {
		err := controlBridge(command, token, io.Discard, false)
		if err == nil || !strings.Contains(err.Error(), "kitty-bridge setup") {
			t.Fatalf("missing setup guidance for %s: %v", command, err)
		}
	}
	if err := controlBridge(stopCommand, token, io.Discard, false); err != nil {
		t.Fatal(err)
	}
}
