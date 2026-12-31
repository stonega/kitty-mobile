package main

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	tea "charm.land/bubbletea/v2"
	lg "charm.land/lipgloss/v2"
	"github.com/stonega/kitty-mobile/server/internal/tunnel"
)

const setupGlob = "/tmp/kitty-*"

func setupTranscript(t *testing.T, m *uiModel, input string) string {
	t.Helper()
	var out strings.Builder
	m.base.SocketGlob = setupGlob
	if err := runSetup(m.base, strings.NewReader(input), &out, false); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(out.String(), "\x1b[2J") || (m.base.Token != "" && strings.Contains(out.String(), m.base.Token)) {
		t.Fatal("setup cleared previous output or exposed the token")
	}
	return out.String()
}

func TestSetupReviewAndCancel(t *testing.T) {
	for _, input := range []string{"", "quit\n", "\ns\nquit\n", "lang\nr\nquit\n"} {
		m := testModel(t)
		path := filepath.Join(t.TempDir(), "kitty", "kitty.conf")
		t.Setenv("KITTY_CONF", path)
		if s := setupReport(true, setupGlob); !strings.Contains(s, "仅预览") || !strings.Contains(s, "allow_remote_control socket-only") {
			t.Fatal(s)
		}
		out := setupTranscript(t, m, input)
		if !strings.Contains(out, "Step 1 of 4") || strings.Contains(out, "Step 2 of 4") {
			t.Fatal("advanced without allowing remote control:\n", out)
		}
		if _, err := os.Stat(filepath.Dir(path)); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("setup wrote settings without confirmation")
		}
	}
}

func TestSetupNewAndExistingConfig(t *testing.T) {
	for _, original := range []string{"", "font_size 12\nallow_remote_control socket-only"} {
		m := testModel(t)
		path := filepath.Join(t.TempDir(), "kitty.conf")
		t.Setenv("KITTY_CONF", path)
		if original != "" {
			if err := os.WriteFile(path, []byte(original), 0644); err != nil {
				t.Fatal(err)
			}
		}
		out := setupTranscript(t, m, "allow\nquit\n")
		if !strings.Contains(out, "listen_on unix:/tmp/kitty") || strings.Contains(out, "font_size") ||
			!strings.Contains(out, "Restart Kitty") || !strings.Contains(out, "Step 2 of 4") {
			t.Fatal("missing setup transcript", out)
		}
		private := path
		if original != "" {
			files, err := filepath.Glob(path + ".bak.*")
			if err != nil || len(files) != 1 || !strings.Contains(out, files[0]) {
				t.Fatal("expected a single backup and its printed location")
			}
			private = files[0]
			if b, err := os.ReadFile(private); err != nil || string(b) != original {
				t.Fatalf("incorrect backup %q, %v", b, err)
			}
		}
		if info, err := os.Stat(private); err != nil || info.Mode().Perm() != 0600 {
			t.Fatal("expected private file")
		}
		out = setupTranscript(t, m, "quit\n")
		if strings.Contains(out, "Allow and continue") || !strings.Contains(out, "Kitty settings ready") || !strings.Contains(out, "Step 2 of 4 · Connections") {
			t.Fatal("ready settings should advance directly to Step 2 connections:\n", out)
		}
		got, err := os.ReadFile(path)
		if err != nil || !strings.HasPrefix(string(got), original) || strings.Count(string(got), "allow_remote_control socket-only\n") != 1 ||
			strings.Count(string(got), "listen_on unix:/tmp/kitty\n") != 1 || strings.Count(string(got), "# Added") != 1 {
			t.Fatalf("config after rerun: %q, %v", got, err)
		}
	}
}

func TestSetupDoesNotAutoLaunchKitty(t *testing.T) {
	m := testModel(t)
	t.Setenv("SSH_CONNECTION", "")
	t.Setenv("SSH_TTY", "")
	t.Setenv("DISPLAY", ":1")
	path := filepath.Join(os.Getenv("HOME"), "custom config", "kitty.conf")
	t.Setenv("KITTY_CONF", path)
	for _, name := range []string{"open", "kitty"} {
		writeSetupTool(t, name, `printf '%s\n' "$@" >> "$HOME/launch"`)
	}
	out := setupTranscript(t, m, "allow\nquit\n")
	if !strings.Contains(out, "Restart Kitty") || !strings.Contains(out, "Step 2 of 4") {
		t.Fatal("setup should prompt user to restart Kitty and advance to Step 2", out)
	}
	if _, err := os.Stat(filepath.Join(os.Getenv("HOME"), "launch")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("setup must not auto-launch a new Kitty window, got err=%v", err)
	}
}

func TestSetupRemoteChoices(t *testing.T) {
	m := testModel(t)
	out := setupTranscript(t, m, "allow\nnamed\nport\n9876\nenable\nback\ntailscale\nenable\nback\nquick\nenable\nback\nquit\n")
	for _, label := range []string{"Kitty settings updated", "LAN · Same Wi-Fi", "Tailscale", "Cloudflare · Named Tunnel", "Cloudflare · Quick Tunnel", "On by default", "Temporary public HTTPS", "Port 9876", "Download & install cloudflared", "Install Tailscale", "Setup cancelled"} {
		if !strings.Contains(out, label) {
			t.Fatalf("missing %q in %s", label, out)
		}
	}
	if strings.Contains(out, "Setup complete") || strings.Contains(out, "Starting the background bridge") {
		t.Fatal("missing dependency started a bridge")
	}
}

func TestSetupStepByStepBackFromReview(t *testing.T) {
	m := testModel(t)
	writeSetupTool(t, "tailscale", `if [ "$1" = status ]; then echo '{"BackendState":"Running","Self":{"DNSName":"demo.example.ts.net."}}'; else echo '{}'; fi`)
	// Step 1 allow -> Step 2 next -> Step 3 back -> Step 2 enable tailscale -> next -> Step 3 save.
	out := setupTranscript(t, m, "allow\nnext\nback\ntailscale\nenable\nnext\nsave\n")
	choices, err := savedConnections(m.base.Token)
	if err != nil || len(choices) != 2 || choices[0].Mode != tailnet || choices[1].Mode != lan || choices[1].Disabled {
		t.Fatalf("back from review and enable tailscale failed: %v %v", choices, err)
	}
	for _, label := range []string{"Step 1 of 4", "Step 2 of 4", "Step 3 of 4 · Review & Apply", "Step 4/4 · Setup complete"} {
		if !strings.Contains(out, label) {
			t.Fatalf("missing step marker %q in:\n%s", label, out)
		}
	}
}

func TestSetupRequiresStartConfirmation(t *testing.T) {
	for _, answer := range []string{"", "quit\n", "start\nquit\n"} {
		m := testModel(t)
		m.base.Token = ""
		out := setupTranscript(t, m, "allow\nnext\n"+answer)
		if !strings.Contains(out, "Step 3 of 4 · Review & Apply") ||
			!strings.Contains(out, "Setup cancelled") || strings.Contains(out, "Starting the background") ||
			strings.Contains(out, "Step 4/4") || existingToken("") != "" {
			t.Fatal("setup must wait for explicit confirmation before launching or saving", out)
		}
	}
}

func TestSetupSaveForLater(t *testing.T) {
	m := testModel(t)
	m.base.Token = ""
	out := setupTranscript(t, m, "allow\nlan\nport\n9876\nback\nnext\nsave\n")
	for _, label := range []string{"HTTP on all interfaces · Port 9876", "Save only", "Settings saved", "kitty-bridge start", "kitty-bridge"} {
		if !strings.Contains(out, label) {
			t.Fatalf("missing %q in %s", label, out)
		}
	}
	token := existingToken("")
	choices, err := savedConnections(token)
	if err != nil || len(choices) != 1 || choices[0] != (setupChoice{Mode: lan, Port: "9876"}) {
		t.Fatalf("deferred connection not saved: %v %v", choices, err)
	}
	if strings.Contains(out, token) || strings.Contains(out, "Starting the background") ||
		strings.Contains(out, "=^.^=") || len(routesForToken(token)) != 0 {
		t.Fatal("saving settings must not launch the bridge or print credentials")
	}
}

func TestSetupReviewDoesNotMixQRAndKeepsRunningBridge(t *testing.T) {
	m := testModel(t)
	token := m.base.Token
	d, err := openDevice(token)
	if err != nil {
		t.Fatal(err)
	}
	const url = "https://four-sunny-words-today.trycloudflare.com"
	_, release, err := d.register(pairingPayload{URL: url}, "127.0.0.1:50321", true)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	review := setupTranscript(t, m, "allow\nnext\nquit\n")
	if strings.Index(review, "[to start]") < 0 || strings.Index(review, "[running]") < 0 ||
		strings.Index(review, "[to start]") > strings.Index(review, "[running]") {
		t.Fatal("review must list LAN first in phone priority order:\n", review)
	}
	// Step 3 Review must NOT dump a QR code mid-wizard.
	if strings.Contains(review, "=^.^=") || strings.Contains(review, "Step 4/4") || len(d.endpoints()) != 1 {
		t.Fatal("Step 3 review must not print a QR or alter the running bridge:\n", review)
	}
	out := setupTranscript(t, m, "quick\ndisable\nnext\nsave\n")
	if !strings.Contains(out, "kitty-bridge restart") || len(d.endpoints()) != 1 {
		t.Fatal("deferring changes should leave the current bridge running", out)
	}
	if err := controlBridge(stopCommand, token, io.Discard, false); err != nil {
		t.Fatal(err)
	}
	choices, err := savedConnections(token)
	if err != nil || len(choices) != 2 || choices[0].Mode != quickTunnel || !choices[0].Disabled || choices[1].Mode != lan {
		t.Fatal("stop overwrote the deferred connection", err)
	}
}

func writeSetupTool(t *testing.T, name, body string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(os.Getenv("HOME"), name), []byte("#!/bin/sh\n"+body+"\n"), 0700); err != nil {
		t.Fatal(err)
	}
}

func TestSetupProviderCommandColors(t *testing.T) {
	t.Setenv("NO_COLOR", "")
	for _, command := range []string{"tailscale up", "tailscale serve status", "cloudflared tunnel login", "cloudflared tunnel route dns demo kitty.example.test"} {
		style := accent
		if strings.HasPrefix(command, "cloudflared") {
			style = warn
		}
		if got := providerCommand(command, true); got != style.Render(command) || !strings.Contains(got, command) {
			t.Fatal("command should use the provider color", got)
		}
		if got := providerCommand(command, false); got != command {
			t.Fatal("unexpected formatting in plain text", got)
		}
	}
	t.Setenv("NO_COLOR", "1")
	if got := providerCommand("tailscale up", true); got != "tailscale up" {
		t.Fatal("NO_COLOR should leave commands unstyled")
	}
}

func TestSetupConnectTailscale(t *testing.T) {
	m := testModel(t)
	writeSetupTool(t, "tailscale", `case "$1" in
status)
 if [ -e "$HOME/connected" ]; then echo '{"BackendState":"Running","Self":{"DNSName":"test.example.ts.net."}}'
 else echo '{"BackendState":"NeedsLogin"}'; fi ;;
up) : > "$HOME/connected" ;;
serve) [ "$2" = status ] || exit 99; echo '{}' ;;
esac`)
	out := setupTranscript(t, m, "allow\ntailscale\nenable\nconnect\nnext\nsave\n")
	for _, label := range []string{"› Connect (tailscale up)", "Enabled Tailscale", "Settings saved", tailscaleDownloadURL} {
		if !strings.Contains(out, label) {
			t.Fatalf("Tailscale setup missing %q:\n%s", label, out)
		}
	}
}

func TestSetupTailscaleGuidedPortSwitchAndDNS(t *testing.T) {
	// Busy port 8787 suggests 8788 as first option and switches automatically.
	m := testModel(t)
	writeSetupTool(t, "tailscale", `case "$1" in
status) echo '{"BackendState":"Running","Self":{"DNSName":"box.example.ts.net."}}' ;;
serve) echo '{"TCP":{"8787":{"HTTPS":true}}}' ;;
esac`)
	out := setupTranscript(t, m, "allow\ntailscale\nenable\nuse-port\nnext\nsave\n")
	for _, want := range []string{"› Use port 8788", "Enabled Tailscale", "Port 8788", "Settings saved"} {
		if !strings.Contains(out, want) {
			t.Fatalf("Tailscale port switch missing %q:\n%s", want, out)
		}
	}
	choices, err := savedConnections(m.base.Token)
	if err != nil || len(choices) != 2 || choices[0].Mode != tailnet || choices[0].Port != "8788" {
		t.Fatalf("expected saved tailscale on port 8788, got %+v, %v", choices, err)
	}

	// Missing MagicDNS shows admin DNS console link.
	m2 := testModel(t)
	writeSetupTool(t, "tailscale", `echo '{"BackendState":"Running"}'`)
	out2 := setupTranscript(t, m2, "allow\ntailscale\nenable\nquit\n")
	if !strings.Contains(out2, tailscaleAdminDNSURL) {
		t.Fatalf("missing Tailscale admin DNS link:\n%s", out2)
	}

	// Operator permission error shows exact sudo command.
	m3 := testModel(t)
	t.Setenv("USER", "alice")
	writeSetupTool(t, "tailscale", `case "$1" in
status) echo '{"BackendState":"Running","Self":{"DNSName":"box.example.ts.net."}}' ;;
serve) echo 'Access denied: serve config denied' >&2; exit 1 ;;
esac`)
	out3 := setupTranscript(t, m3, "allow\ntailscale\nenable\nquit\n")
	if !strings.Contains(out3, "sudo tailscale set --operator=alice") {
		t.Fatalf("missing operator permission command:\n%s", out3)
	}

	// Self-hosted Headscale login server flow connects with --login-server and enables direct WireGuard IP.
	m4 := testModel(t)
	writeSetupTool(t, "tailscale", `case "$1" in
status)
  if [ -e "$HOME/hs-connected" ]; then
    echo '{"BackendState":"Running","Self":{"DNSName":"moon.tail.example.com.","TailscaleIPs":["100.64.0.9"]}}'
  else
    echo '{"BackendState":"Stopped"}'
  fi ;;
up)
  printf '%s\n' "$*" > "$HOME/ts-up-args"
  : > "$HOME/hs-connected" ;;
esac`)
	out4 := setupTranscript(t, m4, "allow\ntailscale\nenable\nconnect-headscale\nhttps://hs.example.com\nnext\nsave\n")
	for _, want := range []string{"Connect to self-hosted (Headscale)", "Enabled Tailscale", "Settings saved"} {
		if !strings.Contains(out4, want) {
			t.Fatalf("Headscale setup missing %q:\n%s", want, out4)
		}
	}
	upArgs, err := os.ReadFile(filepath.Join(os.Getenv("HOME"), "ts-up-args"))
	if err != nil || strings.TrimSpace(string(upArgs)) != "up --login-server=https://hs.example.com" {
		t.Fatalf("expected --login-server arg, got %q, %v", upArgs, err)
	}

	// Missing Tailscale on Linux offers automatic install via curl | sh.
	if runtime.GOOS == "linux" {
		m5 := testModel(t)
		out5 := setupTranscript(t, m5, "allow\ntailscale\nenable\nquit\n")
		if !strings.Contains(out5, "curl -fsSL https://tailscale.com/install.sh | sh") {
			t.Fatalf("expected Linux Tailscale auto-install option:\n%s", out5)
		}
	}
}

func TestSetupNamedConfig(t *testing.T) {
	m := testModel(t)
	writeSetupTool(t, "cloudflared", "exit 99")
	const id = "00000000-1111-2222-3333-444444444444"
	dir := filepath.Join(os.Getenv("HOME"), ".cloudflared")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, id+".json"), []byte("private-test-credentials"), 0600); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "config.yml")
	// Select discovered local tunnel (no manual UUID entry) -> enter hostname -> cancel confirm.
	input := "named\nenable\ntunnel:" + id + "\nkitty.example.test\n"
	setupTranscript(t, m, "allow\n"+input+"back\nquit\n")
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("created config without confirmation")
	}
	out := setupTranscript(t, m, input+"save-config\nnext\nsave\n")
	choices, err := savedConnections(m.base.Token)
	if err != nil || len(choices) != 2 || choices[1].Mode != lan || choices[1].Port != "8788" || choices[0].Mode != namedTunnel || choices[0].Named.Hostname != "kitty.example.test" ||
		strings.Contains(out, "private-test-credentials") || !strings.Contains(out, "cloudflared tunnel route dns") {
		t.Fatal("failed to prepare a named tunnel", out)
	}
	if err := os.Rename(path, filepath.Join(dir, "config.yaml")); err != nil {
		t.Fatal(err)
	}
	out = setupTranscript(t, m, "allow\nnamed\nport\n9876\nenable\nport\n8787\nnext\nsave\n")
	if _, err := os.Stat(path); !os.IsNotExist(err) || strings.Contains(out, "Create tunnel") || !strings.Contains(out, "Settings saved") {
		t.Fatal("should keep config.yaml and recheck with the corrected port", out)
	}
	if err := os.Remove(filepath.Join(dir, id+".json")); err != nil {
		t.Fatal(err)
	}
	out = setupTranscript(t, m, "named\nenable\nquit\n")
	if !strings.Contains(out, "credentials-file") || strings.Contains(out, "Step 3 of 4") {
		t.Fatal("a missing credentials file must lead to the provider setup step")
	}
}

func TestSetupNamedTunnelGuidedLoginCreateAndDNS(t *testing.T) {
	m := testModel(t)
	if err := os.Mkdir(filepath.Join(os.Getenv("HOME"), ".cloudflared"), 0700); err != nil {
		t.Fatal(err)
	}
	const id = "11111111-2222-3333-4444-555555555555"
	writeSetupTool(t, "cloudflared", `
shift # tunnel
if [ "$1" = "--no-autoupdate" ]; then shift; fi
case "$1" in
login)
  printf 'cert' > "$HOME/.cloudflared/cert.pem"
  ;;
create)
  printf '%s' "$2" > "$HOME/created-name"
  printf '{}' > "$HOME/.cloudflared/`+id+`.json"
  echo "Created tunnel $2 with id `+id+`"
  ;;
route)
  printf '%s\n' "$*" > "$HOME/dns-route"
  ;;
list)
  echo '[]'
  ;;
esac`)
	// Clean ~/.cloudflared: login -> create-tunnel -> hostname -> save-config -> next -> save.
	out := setupTranscript(t, m, "allow\nnamed\nenable\nlogin\ncreate-tunnel\nkitty.demo.test\nsave-config\nnext\nsave\n")
	name, err := os.ReadFile(filepath.Join(os.Getenv("HOME"), "created-name"))
	if err != nil || !strings.HasPrefix(string(name), "kitty-") || len(name) == len("kitty-") {
		t.Fatalf("expected a cat breed in the generated name, got %q, %v", name, err)
	}
	for _, want := range []string{"Sign in to Cloudflare", "Create tunnel (" + string(name) + ")", "Create config & configure DNS", "kitty.demo.test", "Settings saved"} {
		if !strings.Contains(out, want) {
			t.Fatalf("missing %q in guided Cloudflare setup:\n%s", want, out)
		}
	}
	routeArgs, err := os.ReadFile(filepath.Join(os.Getenv("HOME"), "dns-route"))
	if err != nil || strings.TrimSpace(string(routeArgs)) != "route dns "+id+" kitty.demo.test" {
		t.Fatalf("expected automatic DNS route command, got %q, %v", routeArgs, err)
	}
	choices, err := savedConnections(m.base.Token)
	if err != nil || len(choices) != 2 || choices[0].Mode != namedTunnel || choices[0].Named.Hostname != "kitty.demo.test" {
		t.Fatalf("expected saved named tunnel choice, got %+v, %v", choices, err)
	}

	// Existing DNS record prompts to confirm overwrite and runs --overwrite-dns when confirmed.
	m2 := testModel(t)
	if err := os.Mkdir(filepath.Join(os.Getenv("HOME"), ".cloudflared"), 0700); err != nil {
		t.Fatal(err)
	}
	writeSetupTool(t, "cloudflared", `
shift # tunnel
if [ "$1" = "--no-autoupdate" ]; then shift; fi
case "$1" in
login)
  printf 'cert' > "$HOME/.cloudflared/cert.pem"
  ;;
create)
  printf '{}' > "$HOME/.cloudflared/`+id+`.json"
  echo "Created tunnel $2 with id `+id+`"
  ;;
route)
  if [ "$3" = "--overwrite-dns" ]; then
    printf '%s\n' "$*" > "$HOME/dns-overwrite"
    exit 0
  fi
  echo "Failed to add route: A record with that host already exists" >&2
  exit 1
  ;;
esac`)
	out2 := setupTranscript(t, m2, "allow\nnamed\nenable\nlogin\ncreate-tunnel\nkitty.demo.test\nsave-config\noverwrite-dns\nnext\nsave\n")
	if !strings.Contains(out2, "› Keep existing DNS record") || !strings.Contains(out2, "Overwrite DNS record") {
		t.Fatalf("expected DNS overwrite confirmation defaulting to Keep, got:\n%s", out2)
	}
	overwriteArgs, err := os.ReadFile(filepath.Join(os.Getenv("HOME"), "dns-overwrite"))
	if err != nil || strings.TrimSpace(string(overwriteArgs)) != "route dns --overwrite-dns "+id+" kitty.demo.test" {
		t.Fatalf("expected --overwrite-dns command, got %q, %v", overwriteArgs, err)
	}
}

func TestInlineHostnamePrompt(t *testing.T) {
	p := &setupPrompt{ui: &uiModel{mode: namedTunnel, port: "8787"}, menu: hostnameMenu, width: 80}
	for _, r := range "bad" {
		p.Update(tea.KeyPressMsg{Code: r, Text: string(r)})
	}
	if _, cmd := p.Update(tea.KeyPressMsg{Code: tea.KeyEnter}); cmd != nil || p.hostnameErr == "" {
		t.Fatal("invalid hostname without dot should show inline validation error")
	}
	for range 3 {
		p.Update(tea.KeyPressMsg{Code: tea.KeyBackspace})
	}
	for _, r := range "Kitty.Example.Com" {
		p.Update(tea.KeyPressMsg{Code: r, Text: string(r)})
	}
	if _, cmd := p.Update(tea.KeyPressMsg{Code: tea.KeyEnter}); cmd == nil || p.answer != "kitty.example.com" {
		t.Fatalf("Enter should confirm normalized hostname, got %q", p.answer)
	}
	p2 := &setupPrompt{ui: &uiModel{mode: namedTunnel, port: "8787"}, menu: hostnameMenu, width: 80}
	if _, cmd := p2.Update(tea.KeyPressMsg{Code: tea.KeyEsc}); cmd == nil || p2.answer != "back" {
		t.Fatal("Esc should return back from hostname prompt")
	}
}

func TestSetupRestartChecksBeforeStopping(t *testing.T) {
	m := testModel(t)
	d, err := openDevice(m.base.Token)
	if err != nil {
		t.Fatal(err)
	}
	const url = "https://four-sunny-words-today.trycloudflare.com"
	_, release, err := d.register(pairingPayload{URL: url}, "127.0.0.1:50321", true)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	out := setupTranscript(t, m, "allow\nnext\napply\nquit\n")
	if !strings.Contains(out, "Save and restart bridge") || !strings.Contains(out, "Install cloudflared") || len(d.endpoints()) != 1 {
		t.Fatal("missing executable must not stop a running bridge", out)
	}
}

func TestKittyPromptNavigation(t *testing.T) {
	p := &setupPrompt{ui: &uiModel{}, menu: kittyMenu, width: 80, kitty: setupPlan{
		path: "/home/user/.config/kitty/kitty.conf", exists: true,
		additions: "allow_remote_control socket-only\nlisten_on unix:/tmp/kitty\n",
	}}
	view := p.View()
	if view.AltScreen || !strings.Contains(view.Content, "Step 1 of 4 · Kitty remote control") ||
		!strings.Contains(view.Content, "private backup") || !strings.Contains(view.Content, p.kitty.additions) {
		t.Fatal("missing inline review", view.Content)
	}
	// Pure ↑/↓ navigation; single letter keys must not trigger selection.
	for _, step := range []struct {
		code rune
		want string
	}{
		{tea.KeyDown, "› Language"},
		{tea.KeyDown, "› Cancel setup"},
		{tea.KeyUp, "› Language"},
		{'y', "› Language"},
		{'q', "› Language"},
	} {
		_, cmd := p.Update(tea.KeyPressMsg{Code: step.code})
		if cmd != nil || p.answer != "" || !strings.Contains(p.View().Content, step.want) {
			t.Fatalf("unexpected state after %v:\n%s", step.code, p.View().Content)
		}
	}
	// Pressing Enter on Language toggles zh in place.
	_, cmd := p.Update(tea.KeyPressMsg{Code: tea.KeyEnter})
	if cmd != nil || !p.ui.zh || !strings.Contains(p.View().Content, "› 语言") {
		t.Fatal("Enter on Language should toggle Chinese in place:\n", p.View().Content)
	}
	p.Update(tea.KeyPressMsg{Code: tea.KeyEnter}) // toggle back to English
	p.Update(tea.KeyPressMsg{Code: tea.KeyUp})    // Allow and continue
	if _, cmd := p.Update(tea.KeyPressMsg{Code: tea.KeyEnter}); cmd == nil || p.answer != "allow" || !p.done {
		t.Fatalf("Enter should confirm allow, got answer=%q done=%v", p.answer, p.done)
	}
}

func TestKittyPromptManualReview(t *testing.T) {
	for _, plan := range []setupPlan{{conflict: "listen_on"}, {err: errors.New("unreadable file")}} {
		p := &setupPrompt{ui: &uiModel{}, menu: kittyMenu, kitty: plan, width: 48}
		p.Update(tea.KeyPressMsg{Code: 'y'})
		view := p.View().Content
		_, options := p.options()
		if lg.Width(view) > p.width || len(options) != 1 || !strings.Contains(view, "› Exit setup") {
			t.Fatal("manual review should only offer Exit setup", view)
		}
		if _, cmd := p.Update(tea.KeyPressMsg{Code: tea.KeyEnter}); cmd == nil || p.answer != "quit" {
			t.Fatal("expected quit")
		}
	}
}

func TestSetupConfirmKittyOverride(t *testing.T) {
	m := testModel(t)
	path := filepath.Join(t.TempDir(), "kitty.conf")
	t.Setenv("KITTY_CONF", path)
	const original = "include private.conf\nallow_remote_control no\nlisten_on unix:/tmp/private"
	const changes = "allow_remote_control socket-only\nlisten_on unix:/tmp/kitty\n"
	if err := os.WriteFile(path, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}
	for _, input := range []string{"allow\n", "allow\nquit\n", "allow\n\nallow\n"} {
		out := setupTranscript(t, m, input)
		if !strings.Contains(out, "Confirm Kitty override") || !strings.Contains(out, "› Cancel setup") ||
			!strings.Contains(out, changes) || strings.Contains(out, "private") || strings.Contains(out, "Step 2 of 4") {
			t.Fatal("expected a separate confirmation with Cancel selected", out)
		}
		if b, err := os.ReadFile(path); err != nil || string(b) != original {
			t.Fatal("changed config before confirmation", err)
		}
		if files, err := filepath.Glob(path + ".bak.*"); err != nil || len(files) != 0 {
			t.Fatal("created backup before confirmation", files, err)
		}
	}
	out := setupTranscript(t, m, "allow\nallow\nquit\n")
	if !strings.Contains(out, "Step 2 of 4") || strings.Contains(out, "private") {
		t.Fatal("expected to proceed after confirmation", out)
	}
	files, err := filepath.Glob(path + ".bak.*")
	if err != nil || len(files) != 1 {
		t.Fatal("expected one backup", files, err)
	}
	if b, err := os.ReadFile(files[0]); err != nil || string(b) != original {
		t.Fatal("backup does not match original", err)
	}
	if b, err := os.ReadFile(path); err != nil || string(b) != original+"\n# Added by kitty-mobile\n"+changes {
		t.Fatal("expected only the reviewed lines to be appended", err)
	}
	if out := setupTranscript(t, m, "quit\n"); !strings.Contains(out, "Kitty settings ready") || strings.Contains(out, "Allow and continue") {
		t.Fatal("confirmed settings should be recognized on the next run", out)
	}
}

func TestKittyOverrideRespectsSocketGlob(t *testing.T) {
	isolateTestHome(t)
	path := filepath.Join(t.TempDir(), "kitty.conf")
	t.Setenv("KITTY_CONF", path)
	if err := os.WriteFile(path, []byte("allow_remote_control no\nlisten_on unix:/tmp/custom\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if plan := inspectSetup("/tmp/custom-*"); plan.overrides != "allow_remote_control socket-only\n" {
		t.Fatal("must preserve a compatible custom socket")
	}
	if plan := inspectSetup("/tmp/other-*"); plan.conflict != "listen_on" || plan.overrides != "" || plan.additions != "" {
		t.Fatal("must not propose a socket that the bridge cannot find")
	}
}

func TestConnectionPromptNavigation(t *testing.T) {
	p := &setupPrompt{ui: &uiModel{}, menu: connectionMenu, width: 84}
	key := func(code rune) tea.Cmd {
		_, cmd := p.Update(tea.KeyPressMsg{Code: code})
		return cmd
	}
	view := p.View().Content
	if !strings.Contains(view, "Step 2 of 4 · Connections") || !strings.Contains(view, "↑/↓ Move   Enter Edit/Select   Space Toggle") ||
		!strings.Contains(view, "› [on]  LAN · Same Wi-Fi") {
		t.Fatal("unexpected Step 2 connection prompt:\n", view)
	}
	// Pure ↑/↓ navigation across 4 connections + Continue + Cancel.
	for _, step := range []struct {
		code rune
		want int
	}{
		{tea.KeyDown, 1}, {tea.KeyDown, 2}, {tea.KeyDown, 3}, {tea.KeyDown, 4}, {tea.KeyDown, 5},
		{tea.KeyDown, 0}, {tea.KeyUp, 5}, {tea.KeyUp, 4},
		{'c', 4}, {'2', 4}, // letter/number shortcuts do not jump
	} {
		if key(step.code) != nil || p.selected != step.want || p.answer != "" {
			t.Fatalf("wrong selection after %v: got %d want %d", step.code, p.selected, step.want)
		}
	}
	if key(tea.KeyEnter) == nil || p.answer != "next" {
		t.Fatalf("Enter on Continue should return next, got %q", p.answer)
	}
	p.answer, p.done = "", false
	if key(tea.KeyEsc) == nil || p.answer != "quit" {
		t.Fatalf("Esc should cancel setup, got %q", p.answer)
	}
}

func TestInlinePortPrompt(t *testing.T) {
	p := &setupPrompt{ui: &uiModel{mode: lan, port: "8787"}, menu: portMenu, portValue: "8787", width: 80}
	if !strings.Contains(p.View().Content, "8787") {
		t.Fatal("port prompt should show current port")
	}
	p.Update(tea.KeyPressMsg{Code: tea.KeyBackspace})
	p.Update(tea.KeyPressMsg{Code: '8', Text: "8"})
	if p.portValue != "8788" {
		t.Fatalf("expected 8788, got %q", p.portValue)
	}
	// Non-digits ignored.
	p.Update(tea.KeyPressMsg{Code: 'a', Text: "a"})
	if p.portValue != "8788" {
		t.Fatalf("non-digit accepted: %q", p.portValue)
	}
	if _, cmd := p.Update(tea.KeyPressMsg{Code: tea.KeyEnter}); cmd == nil || p.answer != "8788" {
		t.Fatalf("Enter should confirm port 8788, got %q", p.answer)
	}
	// Esc cancels port edit.
	p2 := &setupPrompt{ui: &uiModel{mode: lan, port: "8787"}, menu: portMenu, portValue: "99999", width: 80}
	if _, cmd := p2.Update(tea.KeyPressMsg{Code: tea.KeyEnter}); cmd != nil || p2.portErr == "" {
		t.Fatal("port > 65535 should show inline validation error")
	}
	if _, cmd := p2.Update(tea.KeyPressMsg{Code: tea.KeyEsc}); cmd == nil || p2.answer != "back" {
		t.Fatal("Esc should return back from port edit")
	}
}

func TestSpaceTogglesConnectionInPlace(t *testing.T) {
	m := testModel(t)
	m.hasTS = true
	m.hasCF = true
	m.tsStatus = tunnel.TailscaleStatus{Installed: true, Connected: true, Hostname: "demo.example.ts.net", URL: "https://demo.example.ts.net:9765"}
	p := &setupPrompt{ui: m, menu: connectionMenu, width: 96, plan: connectionPlan{
		lan:     {Mode: lan, Port: "9876"},
		tailnet: {Mode: tailnet, Port: "9765"},
	}}
	// setupConnectionOrder: 0=lan, 1=tailnet, 2=namedTunnel, 3=quickTunnel
	for _, step := range []struct {
		index int
		on    bool
		port  string
	}{
		{0, false, "9876"}, {0, true, "9876"},
		{1, false, "9765"}, {1, true, "9765"},
		{3, true, "8787"}, {3, false, "8787"},
	} {
		p.selected = step.index
		mode := setupConnectionOrder[step.index]
		_, cmd := p.Update(tea.KeyPressMsg{Code: ' ', Text: " "})
		if cmd != nil || p.answer != "" || p.selected != step.index {
			t.Fatal("Space left the list or moved the cursor")
		}
		if c := p.plan[mode]; c.Mode != mode || c.Port != step.port || p.plan.enabled(mode) != step.on {
			t.Fatalf("unexpected entry after toggling %d: %+v", step.index, c)
		}
		state := "[off]"
		if step.on {
			state = "[on]"
		}
		_, highlighted, _ := strings.Cut(p.View().Content, "\n› ")
		row, _, _ := strings.Cut(highlighted, "\n")
		if !strings.Contains(row, state) {
			t.Fatalf("missing %s on selected row %s", state, row)
		}
	}
	p.ui.zh = true
	if !strings.Contains(p.View().Content, "空格 开关") {
		t.Fatal("missing Chinese toggle hint")
	}
	p.selected = len(setupConnectionOrder)
	if _, cmd := p.Update(tea.KeyPressMsg{Code: ' '}); cmd != nil || p.answer != "" {
		t.Fatal("Space should not confirm Continue")
	}
	if saved, err := savedConnections(m.base.Token); err != nil || len(saved) != 0 || len(routesForToken(m.base.Token)) != 0 {
		t.Fatal("Space must not save settings or start workers")
	}
}

func TestSpaceChecksProviderBeforeEnabling(t *testing.T) {
	// index 1 = tailnet, index 2 = namedTunnel, index 3 = quickTunnel in setupConnectionOrder
	for _, tc := range []struct {
		index int
		mode  connection
	}{{1, tailnet}, {2, namedTunnel}, {3, quickTunnel}} {
		p := &setupPrompt{ui: testModel(t), menu: connectionMenu, width: 80, plan: connectionPlan{}, selected: tc.index}
		_, cmd := p.Update(tea.KeyPressMsg{Code: ' '})
		if cmd == nil || p.answer != "enable" || p.plan.enabled(tc.mode) || p.selected != tc.index {
			t.Fatal("a missing provider must enter setup without enabling the connection early")
		}
	}
	// Installed but disconnected Tailscale must NOT toggle [on] via Space even if previously configured.
	ui := testModel(t)
	ui.hasTS = true
	ui.tsStatus = tunnel.TailscaleStatus{Installed: true, Connected: false, BackendState: "Stopped", Err: tunnel.ErrTailscaleDisconnected}
	p := &setupPrompt{
		ui:       ui,
		menu:     connectionMenu,
		width:    84,
		selected: 1,
		plan:     connectionPlan{tailnet: {Mode: tailnet, Port: "8787", Disabled: true}},
	}
	if !strings.Contains(p.View().Content, "Not connected") {
		t.Fatalf("expected Not connected status in Step 2 list:\n%s", p.View().Content)
	}
	_, cmd := p.Update(tea.KeyPressMsg{Code: ' '})
	if cmd == nil || p.answer != "enable" || p.plan.enabled(tailnet) {
		t.Fatalf("Space must enter Tailscale setup instead of enabling disconnected Tailscale, got answer=%q enabled=%v", p.answer, p.plan.enabled(tailnet))
	}
}

func TestStartPromptNavigation(t *testing.T) {
	for _, menu := range []setupMenu{startMenu, restartMenu} {
		p := &setupPrompt{ui: &uiModel{}, menu: menu, width: 80, color: true}
		if v := p.View(); v.AltScreen || !strings.Contains(v.Content, "\x1b[") {
			t.Fatal("startup menu should use inline colors")
		}
		p.color = false
		if _, cmd := p.Update(tea.KeyPressMsg{Code: ' '}); cmd != nil || p.answer != "" {
			t.Fatal("Space must not start or restart the bridge")
		}
		for _, step := range []struct {
			code rune
			want string
		}{
			{tea.KeyDown, "› Save only"},
			{tea.KeyDown, "› Back to connections"},
			{tea.KeyDown, "› Cancel setup"},
			{tea.KeyUp, "› Back to connections"},
			{tea.KeyUp, "› Save only"},
		} {
			_, cmd := p.Update(tea.KeyPressMsg{Code: step.code})
			if cmd != nil || !strings.Contains(p.View().Content, step.want) {
				t.Fatal("unexpected startup selection", p.View().Content)
			}
		}
		if _, cmd := p.Update(tea.KeyPressMsg{Code: tea.KeyEnter}); cmd == nil || p.answer != "save" {
			t.Fatalf("Enter should confirm Save only, got %q", p.answer)
		}
		// Esc from Step 3 returns back to Step 2.
		p2 := &setupPrompt{ui: &uiModel{}, menu: menu, width: 80}
		if _, cmd := p2.Update(tea.KeyPressMsg{Code: tea.KeyEsc}); cmd == nil || p2.answer != "back" {
			t.Fatalf("Esc in Step 3 should go back to Step 2, got %q", p2.answer)
		}
	}
}

func TestTailscaleInstallLink(t *testing.T) {
	if got := tailscaleInstallLink(false); got != tailscaleDownloadURL {
		t.Fatalf("plain link = %q", got)
	}
	if got := tailscaleInstallLink(true); !strings.Contains(got, "\x1b]8;;"+tailscaleDownloadURL) || lg.Width(got) != lg.Width(tailscaleDownloadURL) {
		t.Fatalf("styled hyperlink = %q", got)
	}
	// Step 2 connection list must stay compact and omit the Install Tailscale footer link.
	p := &setupPrompt{ui: &uiModel{hasTS: true}, menu: connectionMenu, selected: 1, width: 80}
	if strings.Contains(p.View().Content, tailscaleDownloadURL) {
		t.Fatalf("Step 2 connection list should not show Install Tailscale footer link:\n%s", p.View().Content)
	}
}

func TestConnectionPromptLayout(t *testing.T) {
	p := &setupPrompt{ui: &uiModel{}, menu: connectionMenu, selected: 2}
	p.ui.named.Name, p.ui.named.Hostname = "test", "kitty.example.test"
	for _, zh := range []bool{false, true} {
		p.ui.zh = zh
		for _, width := range []int{44, 52, 80, 112} {
			p.Update(tea.WindowSizeMsg{Width: width, Height: 24})
			p.color = false
			v := p.View()
			wantRow := "› [off] Cloudflare"
			if zh {
				wantRow = "› [关] Cloudflare"
			}
			if v.AltScreen || lg.Width(v.Content) > width || !strings.Contains(v.Content, wantRow) ||
				!strings.Contains(v.Content, "8787") || strings.Contains(v.Content, "\x1b") {
				t.Fatalf("unexpected connection prompt at %d columns:\n%s", width, v.Content)
			}
			p.color = true
			colored := p.View().Content
			if !strings.Contains(colored, "\x1b[") || lg.Width(colored) != lg.Width(v.Content) || lg.Height(colored) != lg.Height(v.Content) {
				t.Fatalf("changed layout at %d (%d x %d -> %d x %d)\n%s\n%s", width, lg.Width(v.Content), lg.Height(v.Content), lg.Width(colored), lg.Height(colored), v.Content, colored)
			}
		}
	}
}

func TestSetupWifiAndPairRunningBridge(t *testing.T) {
	m := testModel(t)
	t.Setenv("TERM", "xterm-256color")
	d, err := openDevice(m.base.Token)
	if err != nil {
		t.Fatal(err)
	}
	const url = "http://192.168.1.10:9876"
	release, err := d.publish(pairingPayload{URL: url, LocalURL: url}, "192.168.1.10:9876")
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	out := setupTranscript(t, m, "allow\nlan\nport\n9876\nback\nnext\napply\n")
	if strings.Index(out, "Scan kitty-bridge Pairing QR") <= strings.Index(out, "=^.^=") ||
		!strings.Contains(out, "Test & Add") || !strings.Contains(out, "Test & Update") {
		t.Fatal("setup should leave the phone pairing instructions below the QR:\n", out)
	}
	for _, label := range []string{"Step 1 of 4", "Kitty settings updated", "Step 2 of 4", "Step 3 of 4", "Step 4/4", "LAN · Trusted networks only", "Keep existing foreground process running", url, "Setup complete", "kitty-bridge stop", "kitty-bridge", "=^.^="} {
		if !strings.Contains(out, label) {
			t.Fatalf("missing %q in %s", label, out)
		}
	}
	if len(d.endpoints()) != 1 || strings.Contains(out, "Starting the background bridge") {
		t.Fatal("setup must leave existing bridges running")
	}
}

func TestSetupProtectsCustomConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "kitty.conf")
	testModel(t)
	t.Setenv("KITTY_CONF", path)
	write := func(s string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(s), 0600); err != nil {
			t.Fatal(err)
		}
	}
	plan := inspectSetup(setupGlob)
	write("font_size 12")
	if _, err := plan.apply(); err == nil {
		t.Fatal("created over a new file")
	}
	for _, conf := range []string{"allow_remote_control no", "listen_on tcp:localhost:8000", "include private.conf", "listen_on unix:/tmp/other"} {
		plan := inspectSetup(setupGlob)
		write(conf)
		if _, err := plan.apply(); err == nil {
			t.Fatal("accepted an unreviewed edit")
		}
		if plan := inspectSetup(setupGlob); plan.conflict == "" || plan.additions != "" {
			t.Fatal("expected manual review for", conf)
		}
		if b, err := os.ReadFile(path); err != nil || string(b) != conf {
			t.Fatal("overwrote", conf)
		}
	}
	if plan := inspectSetup("/tmp/other-*"); plan.conflict != "" || plan.additions != "allow_remote_control socket-only\n" {
		t.Fatal("custom socket not recognized")
	}
	link := path + ".link"
	if err := os.Symlink(path, link); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KITTY_CONF", link)
	if inspectSetup(setupGlob).err == nil {
		t.Fatal("followed a symlink")
	}
}

func TestSetupConfigLocation(t *testing.T) {
	home := t.TempDir()
	for _, name := range []string{"XDG_CONFIG_HOME", "KITTY_CONFIG_DIRECTORY", "KITTY_CONF"} {
		t.Setenv(name, "")
	}
	for _, tc := range []struct{ key, value, want string }{
		{"HOME", home, ".config/kitty/kitty.conf"},
		{"XDG_CONFIG_HOME", filepath.Join(home, "xdg"), "xdg/kitty/kitty.conf"},
		{"KITTY_CONFIG_DIRECTORY", filepath.Join(home, "custom dir"), "custom dir/kitty.conf"},
		{"KITTY_CONF", filepath.Join(home, "personal.conf"), "personal.conf"},
	} {
		t.Setenv(tc.key, tc.value)
		if got, err := kittyConfigPath(); err != nil || got != filepath.Join(home, tc.want) {
			t.Fatalf("%s: %q, %v", tc.key, got, err)
		}
	}
}

func TestInlinePickerAndPairingExit(t *testing.T) {
	for _, msg := range []tea.Msg{tea.KeyPressMsg{Code: 'q'}, exitRequest{}} {
		m := testModel(t)
		m.Update(tea.WindowSizeMsg{Width: 120, Height: 48})
		if view := m.View(); view.AltScreen || lg.Height(view.Content) > 20 {
			t.Fatal("home view should only use its own rows")
		}
		m.page = home
		m.routes = []liveRoute{{mode: namedTunnel, url: "https://bridge.example"}}
		m.qr = "test-qr"
		m.info.pair = pairingPayload{URL: "https://bridge.example", Token: "test-token"}
		if view := m.View(); view.AltScreen || !strings.Contains(view.Content, m.qr) {
			t.Fatal("expected inline code")
		}
		_, cmd := m.Update(msg)
		if cmd == nil || m.qr != "" || m.info.pair.Token != "" || m.View().Content != "" {
			t.Fatal("pairing QR left visible on exit")
		}
	}
}

func TestSetupMultipleConnections(t *testing.T) {
	m := testModel(t)
	writeSetupTool(t, "tailscale", `if [ "$1" = status ]; then echo '{"BackendState":"Running","Self":{"DNSName":"demo.example.ts.net."}}'; else echo '{}'; fi`)
	writeSetupTool(t, "cloudflared", "exit 99")
	dir := filepath.Join(os.Getenv("HOME"), ".cloudflared")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "config.yml"), []byte("tunnel: test\ningress:\n  - hostname: kitty.example.test\n    service: http://127.0.0.1:8787\n  - service: http_status:404\n"), 0600); err != nil {
		t.Fatal(err)
	}
	out := setupTranscript(t, m, "allow\nquick\nenable\nnamed\nenable\ntailscale\nenable\nnext\nsave\n")
	for _, hint := range []string{"Ready · https://demo.example.ts.net:8787", "Ready · https://kitty.example.test", "No account needed", "Trusted networks only", "LAN will use port 8788", "All public routes start"} {
		if !strings.Contains(out, hint) {
			t.Fatalf("missing setup guidance %q in:\n%s", hint, out)
		}
	}
	settings := func() []setupChoice {
		t.Helper()
		choices, err := savedConnections(m.base.Token)
		if err != nil || len(choices) != 4 || len(routesForToken(m.base.Token)) != 0 {
			t.Fatalf("wrong save-only result %v %v", choices, err)
		}
		return choices
	}
	first := settings()
	for i, want := range []connection{tailnet, namedTunnel, quickTunnel, lan} {
		if first[i].Mode != want || first[i].Disabled {
			t.Fatalf("wrong priority after reverse order edit %v", first)
		}
	}
	if first[3].Port != "8788" || first[1].Port != "8787" || first[0].Port != "8787" {
		t.Fatal("named and Wi-Fi listener conflict")
	}
	setupTranscript(t, m, "named\nback\ntailscale\nport\n9443\nback\nquick\ndisable\nnext\nsave\n")
	next := settings()
	if next[0].Port != "9443" || next[1] != first[1] || !next[2].Disabled || next[3] != first[3] {
		t.Fatal("editing one provider changed unrelated connections", next)
	}
}

func TestSetupDisableLastConnection(t *testing.T) {
	m := testModel(t)
	if err := saveConnections(m.base.Token, []setupChoice{{Mode: quickTunnel, Port: "8787"}}); err != nil {
		t.Fatal(err)
	}
	out := setupTranscript(t, m, "allow\nquick\ndisable\nlan\ndisable\nnext\napply\n")
	if !strings.Contains(out, "Save and stop bridge") || strings.Contains(out, "=^.^=") {
		t.Fatal("disabling all connections must not open a listener", out)
	}
	var result strings.Builder
	if err := controlBridge(startCommand, m.base.Token, &result, false); err != nil || !strings.Contains(result.String(), "No enabled connections") {
		t.Fatal("a disabled connection was started", err, result.String())
	}
}

func TestSetupDefaultLAN(t *testing.T) {
	m := testModel(t)
	out := setupTranscript(t, m, "allow\nnext\nsave\n")
	choices, err := savedConnections(m.base.Token)
	if err != nil || len(choices) != 1 || choices[0] != (setupChoice{Mode: lan, Port: "8787"}) || len(routesForToken(m.base.Token)) != 0 {
		t.Fatalf("Continue without any edits should save only LAN: %v %v", choices, err)
	}
	if !strings.Contains(out, "[on]  LAN · Same Wi-Fi") || strings.Contains(out, "Continue [on]") || !strings.Contains(out, "On by default") || !strings.Contains(out, "HTTP on all interfaces · Port 8787") {
		t.Fatal("expected editable LAN row enabled by default with port review:\n", out)
	}
	setupTranscript(t, m, "lan\ndisable\nnext\nsave\n")
	out = setupTranscript(t, m, "next\nsave\n")
	choices, err = savedConnections(m.base.Token)
	if err != nil || len(choices) != 1 || !choices[0].Disabled || strings.Contains(out, "On by default") {
		t.Fatal("explicitly disabled LAN must stay disabled", out)
	}
}

func TestSetupDoneStaysOpenAndHidesQROnExit(t *testing.T) {
	ui := testModel(t)
	d, err := openDevice(ui.base.Token)
	if err != nil {
		t.Fatal(err)
	}
	const wifi = "http://192.168.1.20:8788"
	release, err := d.publish(pairingPayload{URL: wifi, LocalURL: wifi}, "192.168.1.20:8788")
	if err != nil {
		t.Fatal(err)
	}
	defer release()

	m := &setupDoneModel{ui: ui, color: false}
	m.Init()
	if m.done || !m.ui.isRunning() || m.ui.qr == "" {
		t.Fatal("Step 4 done model should stay open and display QR")
	}
	view := m.View().Content
	for _, want := range []string{"● 4 Done", "Step 4 of 4", wifi, "████", "Done (hide QR & exit)"} {
		if !strings.Contains(view, want) {
			t.Fatalf("Step 4 done view missing %q:\n%s", want, view)
		}
	}

	// Pulse refresh keeps Step 4 open (does not auto-exit).
	_, cmd := m.Update(pulse{})
	if m.done || cmd == nil {
		t.Fatal("Step 4 must not auto-exit on pulse")
	}

	// Space hides and shows QR.
	m.Update(tea.KeyPressMsg{Code: ' ', Text: " "})
	if !m.ui.hidden || strings.Contains(m.View().Content, "████") {
		t.Fatal("Space should hide QR in Step 4")
	}
	m.Update(tea.KeyPressMsg{Code: ' ', Text: " "})
	if m.ui.hidden || !strings.Contains(m.View().Content, "████") {
		t.Fatal("Space should show QR again in Step 4")
	}

	// Kitty image protocol renders inline image and clears it on exit.
	m.Update(tea.ImageSupportMsg{Protocol: tea.ImageProtocolKitty, CellWidth: 10, CellHeight: 20})
	if len(m.View().Images) != 1 {
		t.Fatal("expected inline Kitty QR image in Step 4")
	}

	// Pressing Enter exits cleanly and hides/clears QR + image + token.
	_, cmd = m.Update(tea.KeyPressMsg{Code: tea.KeyEnter})
	if cmd == nil || !m.done || m.ui.qr != "" || m.ui.qrImage != nil || m.ui.info.pair.Token != "" {
		t.Fatal("exiting Step 4 must clear QR, image, and token")
	}
	finalView := m.View()
	if finalView.Content != "" || len(finalView.Images) != 0 {
		t.Fatalf("Step 4 must clear terminal view and images on exit, got %q images=%d", finalView.Content, len(finalView.Images))
	}
}
