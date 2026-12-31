package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	tea "charm.land/bubbletea/v2"
	"github.com/stonega/kitty-mobile/server/internal/tunnel"
)

func editTranscript(t *testing.T, m *uiModel, input string) string {
	t.Helper()
	var out strings.Builder
	if err := runSetupFlow(m.base, strings.NewReader(input), &out, &m.zh, actionEditConnections); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "Edit connections") || strings.Contains(out.String(), "Step 1") || strings.Contains(out.String(), m.base.Token) {
		t.Fatalf("unexpected connections editor output:\n%s", out.String())
	}
	return out.String()
}

func TestEditConnectionsFromRunningBridge(t *testing.T) {
	m := testModel(t)
	conf := filepath.Join(os.Getenv("HOME"), "kitty.conf")
	t.Setenv("KITTY_CONF", conf)
	d, err := openDevice(m.base.Token)
	if err != nil {
		t.Fatal(err)
	}
	const url = "https://box.example.ts.net:9432"
	_, release, err := d.registerRoute(pairingPayload{URL: url}, "127.0.0.1:52123", true, true)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	m.refresh()
	press(m, tea.KeyEnter)
	if cmd := selectMenuItem(t, m, "edit-connections"); cmd == nil || m.nextAction != actionEditConnections || m.qr != "" || m.info.pair.Token != "" {
		t.Fatalf("editor action did not clear the QR, action=%v", m.nextAction)
	}

	writeSetupTool(t, "tailscale", `case "$1" in
status) echo '{"BackendState":"Running","Self":{"DNSName":"box.example.ts.net."}}' ;;
serve) echo '{"TCP":{"9432":{"HTTPS":true}}}' ;;
login) printf '%s' "$*" > "$HOME/login-args" ;;
*) exit 99 ;;
esac`)
	path := filepath.Join(os.Getenv("HOME"), "login-args")
	out := editTranscript(t, m, "tailscale\nreconfigure\nback\nquit\n")
	if !strings.Contains(out, url) || !strings.Contains(out, "Sign in to Headscale") {
		t.Fatal("running route bypassed setup", out)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("opening connection settings started a login")
	}
	for _, tc := range []struct{ input, want string }{
		{"connect-headscale\nhs.example.test", "login --login-server=https://hs.example.test"},
		{"connect", "login"},
	} {
		out = editTranscript(t, m, "tailscale\nreconfigure\n"+tc.input+"\nnext\nsave\n")
		args, err := os.ReadFile(path)
		if err != nil || string(args) != tc.want || !strings.Contains(out, "Save and restart bridge") {
			t.Fatalf("sign-in args %q, err %v:\n%s", args, err, out)
		}
		choices, err := savedConnections(m.base.Token)
		if err != nil || len(choices) != 2 || choices[0].Mode != tailnet || choices[0].Port != "9432" || len(d.endpoints()) != 1 {
			t.Fatalf("live settings changed unexpectedly: %+v, %v", choices, err)
		}
	}
	if _, err := os.Stat(conf); !os.IsNotExist(err) {
		t.Fatal("Edit connections touched kitty.conf")
	}
}

func TestEditExistingCloudflareConnection(t *testing.T) {
	m := testModel(t)
	writeSetupTool(t, "cloudflared", "exit 99")
	dir := filepath.Join(os.Getenv("HOME"), ".cloudflared")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	const id = "00000000-1111-2222-3333-444444444444"
	if err := os.WriteFile(filepath.Join(dir, id+".json"), []byte("secret"), 0600); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "config.yaml")
	const original = `# existing config
tunnel: original
originRequest:
  httpHostHeader: private.example.test
ingress:
  - hostname: old.example.test
    service: http://localhost:9876
  - service: http_status:404
`
	if err := os.WriteFile(path, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}
	choice := setupChoice{Mode: namedTunnel, Port: "9876", Named: tunnel.FindNamedRoute("9876")}
	if err := saveConnections(m.base.Token, []setupChoice{choice, {Mode: lan, Port: "8787", Disabled: true}}); err != nil {
		t.Fatal(err)
	}
	const input = "named\nreconfigure\nport\n9877\ntunnel:" + id + "\nnew.example.test\nsave-config\nnext\n"
	out := editTranscript(t, m, input+"quit\n")
	for _, want := range []string{"Set up again", "Keep current tunnel", "old.example.test", "Changes to ~/.cloudflared/config.yaml", "new.example.test", "Port 9877"} {
		if !strings.Contains(out, want) {
			t.Fatalf("missing %q in %s", want, out)
		}
	}
	if strings.Contains(out, "private.example.test") || strings.Contains(out, "secret") {
		t.Fatal("preview exposed unrelated settings")
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != original {
		t.Fatal("cancelling review changed config.yaml")
	}
	if saved, err := savedConnections(m.base.Token); err != nil || len(saved) != 2 || saved[0] != choice {
		t.Fatal("cancelling review changed saved choices")
	}
	out = editTranscript(t, m, input+"save\n")
	saved, err := savedConnections(m.base.Token)
	if err != nil || len(saved) != 2 || !saved[1].Disabled || !saved[0].valid() || saved[0].Port != "9877" || saved[0].Named.Name != id || saved[0].Named.Hostname != "new.example.test" {
		t.Fatalf("failed to save the new tunnel: %+v, %v\n%s", saved, err, out)
	}
	if _, err := os.Stat(filepath.Join(dir, "config.yml")); !os.IsNotExist(err) {
		t.Fatal("created a shadow config.yml")
	}
	backups, err := filepath.Glob(path + ".bak.*")
	if err != nil || len(backups) != 1 || !strings.Contains(out, backups[0]) {
		t.Fatal("missing config backup", out)
	}
	if data, err := os.ReadFile(backups[0]); err != nil || string(data) != original {
		t.Fatal("backup did not preserve the original")
	}
	if info, err := os.Stat(backups[0]); err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("expected private backup")
	}
	data, err := os.ReadFile(path)
	if err != nil || !strings.Contains(string(data), "private.example.test") || !strings.Contains(string(data), "# existing config") || !strings.Contains(string(data), id+".json") {
		t.Fatalf("expected options, comments and updated credentials: %s, %v", data, err)
	}
	out = editTranscript(t, m, "named\nreconfigure\ncurrent-tunnel\nphone.example.test\nsave-config\nnext\nsave\n")
	if route := tunnel.FindNamedRoute("9877"); route.Hostname != "phone.example.test" || route.Name != id {
		t.Fatal("could not edit hostname on current tunnel", out)
	}
}

func TestEditSharedTunnelOnlyUpdatesDNSAfterSave(t *testing.T) {
	m := testModel(t)
	writeSetupTool(t, "cloudflared", `[ "$3" = route ] || exit 99
printf '%s' "$*" > "$HOME/route-args"`)
	dir := filepath.Join(os.Getenv("HOME"), ".cloudflared")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	const shared = `tunnel: shared
ingress:
  - hostname: app.example.test
    service: http://localhost:3000
  - hostname: old.example.test
    service: http://localhost:8787
  - service: http_status:404
`
	for name, data := range map[string]string{"config.yml": shared, "cert.pem": "cert"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	const input = "named\nreconfigure\ncurrent-tunnel\nphone.example.test\nsave-config\nnext\n"
	out := editTranscript(t, m, input+"quit\n")
	if strings.Contains(out, "Create tunnel") || !strings.Contains(out, "other routes") {
		t.Fatal("shared config should allow only the current tunnel", out)
	}
	path := filepath.Join(os.Getenv("HOME"), "route-args")
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("DNS changed before saving")
	}
	editTranscript(t, m, input+"save\n")
	if args, err := os.ReadFile(path); err != nil || string(args) != "tunnel --no-autoupdate route dns shared phone.example.test" {
		t.Fatalf("unexpected DNS operation %s, %v", args, err)
	}
	if tunnel.FindNamedRoute("3000").Hostname != "app.example.test" {
		t.Fatal("lost unrelated ingress")
	}
}
