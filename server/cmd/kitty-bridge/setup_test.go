package main

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	tea "charm.land/bubbletea/v2"
	lg "charm.land/lipgloss/v2"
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
	for _, input := range []string{"", "q\n", "\ns\nq\n", "l\nr\nq\n"} {
		m := testModel(t)
		path := filepath.Join(t.TempDir(), "kitty", "kitty.conf")
		t.Setenv("KITTY_CONF", path)
		if s := setupReport(true, setupGlob); !strings.Contains(s, "仅预览") || !strings.Contains(s, "allow_remote_control socket-only") {
			t.Fatal(s)
		}
		out := setupTranscript(t, m, input)
		if !strings.Contains(out, "[1/4]") || strings.Contains(out, "[2/4]") {
			t.Fatal("advanced without allowing remote control")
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
		out := setupTranscript(t, m, "y\nq\n")
		if !strings.Contains(out, "listen_on unix:/tmp/kitty") || strings.Contains(out, "font_size") ||
			!strings.Contains(out, "new Kitty process") || !strings.Contains(out, "[2/4]") {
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
		out = setupTranscript(t, m, "q\n")
		if strings.Contains(out, "Y  Allow") || !strings.Contains(out, "Kitty settings ready") || !strings.Contains(out, "Configure connection") {
			t.Fatal("ready settings should advance directly to connection choices")
		}
		got, err := os.ReadFile(path)
		if err != nil || !strings.HasPrefix(string(got), original) || strings.Count(string(got), "allow_remote_control socket-only\n") != 1 ||
			strings.Count(string(got), "listen_on unix:/tmp/kitty\n") != 1 || strings.Count(string(got), "# Added") != 1 {
			t.Fatalf("config after rerun: %q, %v", got, err)
		}
	}
}

func TestSetupLaunchesKittyOnlyAfterWrite(t *testing.T) {
	m := testModel(t)
	t.Setenv("SSH_CONNECTION", "")
	t.Setenv("SSH_TTY", "")
	t.Setenv("DISPLAY", ":1")
	path := filepath.Join(os.Getenv("HOME"), "custom config", "kitty.conf")
	t.Setenv("KITTY_CONF", path)
	for _, name := range []string{"open", "kitty"} {
		writeSetupTool(t, name, `[ -s "$KITTY_CONF" ] || exit 1
printf '%s\n' "$@" >> "$HOME/launch"`)
	}
	setupReport(false, setupGlob)
	setupTranscript(t, m, "q\n")
	out := setupTranscript(t, m, "y\nq\n")
	if !strings.Contains(out, "Opening a new Kitty window") || !strings.Contains(out, "[2/4]") {
		t.Fatal("setup should continue in the current terminal", out)
	}
	setupTranscript(t, m, "q\n")
	args, err := os.ReadFile(filepath.Join(os.Getenv("HOME"), "launch"))
	if err != nil || strings.Count(string(args), "--config\n"+path+"\n") != 1 {
		t.Fatalf("expected one launch with the updated config, got %q, %v", args, err)
	}
}

func TestLaunchKitty(t *testing.T) {
	testModel(t)
	t.Setenv("SSH_CONNECTION", "")
	t.Setenv("SSH_TTY", "")
	t.Setenv("DISPLAY", "")
	t.Setenv("WAYLAND_DISPLAY", "")
	writeSetupTool(t, "open", `[ "$#" = 7 ] && [ "$*" = "-g -n -a kitty --args --config /test config" ]`)
	writeSetupTool(t, "kitty", `[ "$#" = 3 ] && [ "$*" = "--detach --config /test config" ]`)
	if !launchKitty("darwin", "/test config") || launchKitty("linux", "/test config") {
		t.Fatal("expected a background macOS launch and no headless Linux launch")
	}
	t.Setenv("WAYLAND_DISPLAY", "wayland-0")
	if !launchKitty("linux", "/test config") {
		t.Fatal("expected detached Kitty on Linux")
	}
	t.Setenv("SSH_CONNECTION", "remote")
	if launchKitty("linux", "/test config") || launchKitty("darwin", "/test config") {
		t.Fatal("should not open windows over SSH")
	}
}

func TestSetupRemoteChoices(t *testing.T) {
	m := testModel(t)
	out := setupTranscript(t, m, "y\n2\np\n9876\ny\nb\n1\ny\nb\n3\ny\nq\n")
	for _, label := range []string{"Kitty settings ready", "› 1  Tailscale", "2  Cloudflare · Named", "3  Cloudflare · Quick", "On by default", "Temporary public HTTPS", "Port 9876", "Set up Cloudflare Named Tunnel", "Install cloudflared", "Set up Tailscale", "Install Tailscale", "Setup cancelled"} {
		if !strings.Contains(out, label) {
			t.Fatalf("missing %q in %s", label, out)
		}
	}
	if strings.Contains(out, "Setup complete") || strings.Contains(out, "Starting the background bridge") {
		t.Fatal("missing dependency started a bridge")
	}
}

func TestSetupConnectionShortcuts(t *testing.T) {
	for _, tc := range []struct {
		key  string
		want connection
	}{{"", tailnet}, {"1", tailnet}, {"3", quickTunnel}} {
		m := testModel(t)
		writeSetupTool(t, "tailscale", `if [ "$1" = status ]; then echo '{"BackendState":"Running","Self":{"DNSName":"demo.example.ts.net."}}'; else echo '{}'; fi`)
		out := setupTranscript(t, m, "y\n"+tc.key+"\ny\nc\nn\n")
		choices, err := savedConnections(m.base.Token)
		if err != nil || len(choices) != 2 || choices[0].Mode != tc.want || choices[1].Mode != lan || choices[1].Disabled ||
			!strings.Contains(out, "[3/4] Start the background bridge") || strings.Contains(out, "Starting the background") {
			t.Fatalf("wrong connection or skipped confirmation for %q: %v %v", tc.key, choices, err)
		}
	}
}

func TestSetupRequiresStartConfirmation(t *testing.T) {
	for _, answer := range []string{"", "q\n", "start\nq\n"} {
		m := testModel(t)
		m.base.Token = ""
		out := setupTranscript(t, m, "y\nc\n"+answer)
		if !strings.Contains(out, "[3/4] Start the background bridge?") ||
			!strings.Contains(out, "Setup cancelled") || strings.Contains(out, "Starting the background") ||
			strings.Contains(out, "[4/4]") || existingToken("") != "" {
			t.Fatal("setup must wait for explicit confirmation before launching or saving", out)
		}
	}
}

func TestSetupSaveForLater(t *testing.T) {
	m := testModel(t)
	m.base.Token = ""
	out := setupTranscript(t, m, "y\n4\np\n9876\ny\nc\nN\n")
	for _, label := range []string{"HTTP on all interfaces · Port 9876", "N  Save for later", "Settings saved", "kitty-bridge start", "kitty-bridge"} {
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
		strings.Contains(out, "[4/4]") || strings.Contains(out, "=^.^=") || len(routesForToken(token)) != 0 {
		t.Fatal("saving settings must not launch the bridge or print credentials")
	}
}

func TestSetupSaveForLaterKeepsRunningBridge(t *testing.T) {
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
	review := setupTranscript(t, m, "y\nc\nq\n")
	if !strings.Contains(review, "Your phone tries LAN first") ||
		strings.Index(review, "[pending] LAN") > strings.Index(review, "[running] Cloudflare") {
		t.Fatal("review must list LAN first without changing setup shortcuts")
	}
	if q := strings.Index(review, "=^.^="); q < 0 || q >= strings.Index(review, "[3/4]") ||
		!strings.Contains(review, "[pending] LAN") || !strings.Contains(review, "[running] Cloudflare") ||
		strings.Contains(review, "[4/4]") || len(d.endpoints()) != 1 {
		t.Fatal("review must show only the current QR before confirmation and leave the bridge alone")
	}
	out := setupTranscript(t, m, "3\nd\nc\nn\n")
	if !strings.Contains(out, "kitty-bridge restart") || len(d.endpoints()) != 1 {
		t.Fatal("deferring changes should leave the current bridge running", out)
	}
	out = setupTranscript(t, m, "c\nr\n")
	if !strings.Contains(out, "› Y  Restart now") || !strings.Contains(out, "[4/4]") || len(d.endpoints()) != 1 || strings.Contains(out, "Restarting the background") || strings.Count(out, "=^.^=") != 1 {
		t.Fatal("keeping a bridge should show the current QR without restarting", out)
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
	out := setupTranscript(t, m, "y\n\ny\nu\nc\nn\n")
	for _, label := range []string{"Set up Tailscale", "U  Connect", "Enabled  Tailscale", "Settings saved"} {
		if !strings.Contains(out, label) {
			t.Fatal("Tailscale setup did not return to the selected connection", out)
		}
	}
	_, setup, _ := strings.Cut(out, "Set up Tailscale")
	if !strings.Contains(setup, tailscaleDownloadURL) {
		t.Fatal("sign-in step should also include the download link for the phone")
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
	input := "2\ny\nc\n" + id + "\nkitty.example.test\n"
	setupTranscript(t, m, "y\n"+input+"n\nq\n")
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("created config without confirmation")
	}
	out := setupTranscript(t, m, input+"y\nc\nn\n")
	choices, err := savedConnections(m.base.Token)
	if err != nil || len(choices) != 2 || choices[1].Mode != lan || choices[1].Port != "8788" || choices[0].Mode != namedTunnel || choices[0].Named.Hostname != "kitty.example.test" ||
		strings.Contains(out, "private-test-credentials") || !strings.Contains(out, "cloudflared tunnel route dns") {
		t.Fatal("failed to prepare a named tunnel", out)
	}
	if err := os.Rename(path, filepath.Join(dir, "config.yaml")); err != nil {
		t.Fatal(err)
	}
	out = setupTranscript(t, m, "y\n2\np\n9876\ny\np\n8787\nc\nn\n")
	if _, err := os.Stat(path); !os.IsNotExist(err) || strings.Contains(out, "Create config") || !strings.Contains(out, "Settings saved") {
		t.Fatal("should keep config.yaml and recheck with the corrected port", out)
	}
	if err := os.Remove(filepath.Join(dir, id+".json")); err != nil {
		t.Fatal(err)
	}
	out = setupTranscript(t, m, "2\ny\nq\n")
	if !strings.Contains(out, "credentials-file") || strings.Contains(out, "[3/4]") {
		t.Fatal("a missing credentials file must lead to the provider setup step")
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
	out := setupTranscript(t, m, "y\nc\ny\nq\n")
	if !strings.Contains(out, "Restart now") || !strings.Contains(out, "Install cloudflared") || len(d.endpoints()) != 1 {
		t.Fatal("missing executable must not stop a running bridge", out)
	}
}

func TestKittyPromptNavigation(t *testing.T) {
	p := &setupPrompt{ui: &uiModel{}, menu: kittyMenu, width: 80, kitty: setupPlan{
		path: "/home/user/.config/kitty/kitty.conf", exists: true,
		additions: "allow_remote_control socket-only\nlisten_on unix:/tmp/kitty\n",
	}}
	view := p.View()
	if view.AltScreen || !strings.Contains(view.Content, "[1/4] Kitty remote control") ||
		!strings.Contains(view.Content, "private backup") || !strings.Contains(view.Content, p.kitty.additions) {
		t.Fatal("missing inline review", view.Content)
	}
	for _, step := range []struct {
		code rune
		want string
	}{
		{tea.KeyDown, "› Q  Quit"}, {tea.KeyUp, "› Y  Allow"}, {tea.KeyUp, "› Q  Quit"},
		{'s', "› Q  Quit"}, {'r', "› Q  Quit"}, {'l', "› Q  退出"}, {'y', "› Y  允许"}, {'l', "› Y  Allow"},
	} {
		_, cmd := p.Update(tea.KeyPressMsg{Code: step.code})
		if cmd != nil || p.answer != "" || !strings.Contains(p.View().Content, step.want) {
			t.Fatal("selection should wait for Enter", p.View().Content)
		}
	}
	if _, cmd := p.Update(tea.KeyPressMsg{Code: tea.KeyEnter}); cmd == nil || p.answer != "y" {
		t.Fatal("Enter should confirm Allow")
	}
}

func TestKittyPromptManualReview(t *testing.T) {
	for _, plan := range []setupPlan{{conflict: "listen_on"}, {err: errors.New("unreadable file")}} {
		p := &setupPrompt{ui: &uiModel{}, menu: kittyMenu, kitty: plan, width: 40}
		p.Update(tea.KeyPressMsg{Code: 'y'})
		view := p.View().Content
		_, options := p.options()
		if lg.Width(view) > p.width || len(options) != 1 || !strings.Contains(view, "› Q  Quit") {
			t.Fatal("manual review should only offer Quit", view)
		}
		if _, cmd := p.Update(tea.KeyPressMsg{Code: tea.KeyEnter}); cmd == nil || p.answer != "q" {
			t.Fatal("expected Quit")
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
	for _, input := range []string{"y\n", "y\nq\n", "y\n\ny\n"} {
		out := setupTranscript(t, m, input)
		if !strings.Contains(out, "Override existing Kitty settings?") || !strings.Contains(out, "› Q  Quit") ||
			!strings.Contains(out, changes) || strings.Contains(out, "private") || strings.Contains(out, "[2/4]") {
			t.Fatal("expected a separate confirmation with Quit selected", out)
		}
		if b, err := os.ReadFile(path); err != nil || string(b) != original {
			t.Fatal("changed config before confirmation", err)
		}
		if files, err := filepath.Glob(path + ".bak.*"); err != nil || len(files) != 0 {
			t.Fatal("created backup before confirmation", files, err)
		}
	}
	out := setupTranscript(t, m, "y\ny\nq\n")
	if !strings.Contains(out, "[2/4]") || strings.Contains(out, "private") {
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
	if out := setupTranscript(t, m, "q\n"); !strings.Contains(out, "Kitty settings ready") || strings.Contains(out, "Y  Allow") {
		t.Fatal("confirmed settings should be recognized on the next run", out)
	}
}

func TestKittyOverrideRespectsSocketGlob(t *testing.T) {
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
	p := &setupPrompt{ui: &uiModel{}, width: 80}
	key := func(code rune) tea.Cmd {
		_, cmd := p.Update(tea.KeyPressMsg{Code: code})
		return cmd
	}
	view := p.View().Content
	if !strings.Contains(view, "Configure connection") || !strings.Contains(view, "↑/↓ Move   Space Toggle   Enter Edit") ||
		!strings.Contains(view, "› 1  Tailscale") || key(tea.KeyEnter) == nil || p.answer != "1" {
		t.Fatal("Enter should confirm the default Tailscale selection", view)
	}
	p.answer = ""
	for _, step := range []struct {
		code rune
		want int
	}{
		{tea.KeyDown, 1}, {tea.KeyUp, 0}, {tea.KeyUp, 4}, {tea.KeyDown, 0},
		{'2', 1}, {'s', 1}, {'4', 3}, {'c', 4}, {'1', 0}, {'3', 2}, {'l', 2},
	} {
		if key(step.code) != nil || p.selected != step.want || p.answer != "" {
			t.Fatalf("wrong selection after %d", step.code)
		}
	}
	if key(tea.KeyEnter) == nil || p.answer != "3" {
		t.Fatal("Enter must confirm the highlighted option")
	}
	p.selected = 0
	key(tea.KeyUp)
	if key(tea.KeyEnter) == nil || p.answer != "c" {
		t.Fatal("Up should wrap from Tailscale to Continue")
	}
	if key(tea.KeyEsc) == nil || p.answer != "q" {
		t.Fatal("Esc should cancel")
	}
}

func TestSpaceTogglesConnectionInPlace(t *testing.T) {
	m := testModel(t)
	m.hasTS = true
	p := &setupPrompt{ui: m, menu: connectionMenu, width: 96, plan: connectionPlan{
		tailnet: {Mode: tailnet, Port: "9765"},
		lan:     {Mode: lan, Port: "9876"},
	}}
	for _, step := range []struct {
		index int
		on    bool
		port  string
	}{
		{0, false, "9765"}, {0, true, "9765"},
		{2, true, "8787"}, {2, false, "8787"},
		{3, false, "9876"}, {3, true, "9876"},
	} {
		p.selected = step.index
		mode := connectionOrder[step.index]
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
		_, highlighted, _ := strings.Cut(p.View().Content, "› ")
		row, _, _ := strings.Cut(highlighted, "\n")
		if !strings.Contains(row, state) {
			t.Fatalf("missing %s on selected row %s", state, row)
		}
	}
	p.ui.zh = true
	if !strings.Contains(p.View().Content, "空格 开关") {
		t.Fatal("missing Chinese toggle hint")
	}
	p.selected = len(connectionOrder)
	if _, cmd := p.Update(tea.KeyPressMsg{Code: ' '}); cmd != nil || p.answer != "" {
		t.Fatal("Space should not confirm Continue")
	}
	if saved, err := savedConnections(m.base.Token); err != nil || len(saved) != 0 || len(routesForToken(m.base.Token)) != 0 {
		t.Fatal("Space must not save settings or start workers")
	}
}

func TestSpaceChecksProviderBeforeEnabling(t *testing.T) {
	for i, mode := range []connection{tailnet, namedTunnel} {
		p := &setupPrompt{ui: testModel(t), width: 80, plan: connectionPlan{}, selected: i}
		_, cmd := p.Update(tea.KeyPressMsg{Code: ' '})
		if cmd == nil || p.answer != "enable" || p.plan.enabled(mode) || p.selected != i {
			t.Fatal("a missing provider must enter setup without enabling the connection early")
		}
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
			{tea.KeyDown, "› N  "}, {tea.KeyUp, "› Y  "}, {tea.KeyUp, "› Q  Quit"}, {tea.KeyDown, "› Y  "}, {'n', "› N  "},
		} {
			_, cmd := p.Update(tea.KeyPressMsg{Code: step.code})
			if cmd != nil || !strings.Contains(p.View().Content, step.want) {
				t.Fatal("unexpected startup selection", p.View().Content)
			}
		}
		if _, cmd := p.Update(tea.KeyPressMsg{Code: tea.KeyEnter}); cmd == nil || p.answer != "n" {
			t.Fatal("Enter should confirm the selected action")
		}
	}
}

func TestTailscaleInstallLink(t *testing.T) {
	for _, zh := range []bool{false, true} {
		for _, width := range []int{40, 80} {
			p := &setupPrompt{ui: &uiModel{zh: zh, hasTS: true}, width: width}
			plain := p.View().Content
			if !strings.Contains(plain, "https://tailscale.com/download") || strings.Contains(plain, "\x1b") || lg.Width(plain) > width {
				t.Fatal("missing or wrapped download URL", plain)
			}
			p.color = true
			linked := p.View().Content
			if !strings.Contains(linked, "\x1b]8;;"+tailscaleDownloadURL) || lg.Height(linked) != lg.Height(plain) {
				t.Fatal("missing hyperlink or changed menu height", linked)
			}
			p.Update(tea.KeyPressMsg{Code: tea.KeyDown})
			if strings.Contains(p.View().Content, tailscaleDownloadURL) {
				t.Fatal("hide the Tailscale link when configuring another provider")
			}
		}
	}
}

func TestConnectionPromptLayout(t *testing.T) {
	p := &setupPrompt{ui: &uiModel{}, selected: 1}
	p.ui.named.Name, p.ui.named.Hostname = "test", "kitty.example.test"
	for _, zh := range []bool{false, true} {
		p.ui.zh = zh
		for _, width := range []int{40, 49, 80, 112} {
			p.Update(tea.WindowSizeMsg{Width: width, Height: 24})
			p.color = false
			v := p.View()
			if v.AltScreen || lg.Width(v.Content) > width || !strings.Contains(v.Content, "› 2  Cloudflare") ||
				strings.Contains(v.Content, "1–3 / S") || !strings.Contains(v.Content, "8787") || strings.Contains(v.Content, "\x1b") {
				t.Fatalf("unexpected connection prompt at %d columns: %s", width, v.Content)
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
	out := setupTranscript(t, m, "y\n4\np\n9876\ny\nc\ny\n")
	if strings.Index(out, "Scan kitty-bridge Pairing QR") <= strings.Index(out, "=^.^=") ||
		!strings.Contains(out, "Test & Add") || !strings.Contains(out, "Test & Update") {
		t.Fatal("setup should leave the phone pairing instructions below the QR")
	}
	for _, label := range []string{"[1/4]", "Kitty settings ready", "[2/4]", "[3/4]", "[4/4]", "LAN · Trusted networks only", "Keep the original process running", url, "Setup complete", "kitty-bridge stop", "kitty-bridge", "=^.^="} {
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
	out := setupTranscript(t, m, "y\n3\ny\n2\ny\n1\ny\nc\nn\n")
	for _, hint := range []string{"Tailscale account", "Install on phone and computer", "Cloudflare account", "Domain managed by Cloudflare", "No account or domain", "Trusted networks only", "LAN will use port 8788", "All public routes start"} {
		if !strings.Contains(out, hint) {
			t.Fatalf("missing setup guidance %q", hint)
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
	setupTranscript(t, m, "2\nb\n1\np\n9443\ny\n3\nd\nc\nn\n")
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
	out := setupTranscript(t, m, "y\n3\nd\n4\nd\nc\ny\n")
	if !strings.Contains(out, "Save and stop") || strings.Contains(out, "[4/4]") {
		t.Fatal("disabling all connections must not open a listener", out)
	}
	var result strings.Builder
	if err := controlBridge(startCommand, m.base.Token, &result, false); err != nil || !strings.Contains(result.String(), "No enabled connections") {
		t.Fatal("a disabled connection was started", err, result.String())
	}
}

func TestSetupDefaultLAN(t *testing.T) {
	m := testModel(t)
	out := setupTranscript(t, m, "y\nc\nn\n")
	choices, err := savedConnections(m.base.Token)
	if err != nil || len(choices) != 1 || choices[0] != (setupChoice{Mode: lan, Port: "8787"}) || len(routesForToken(m.base.Token)) != 0 {
		t.Fatalf("Continue without any edits should save only LAN: %v %v", choices, err)
	}
	if !strings.Contains(out, "4  LAN · Same Wi-Fi") || !strings.Contains(out, "[on]") || strings.Contains(out, "Continue [on]") || !strings.Contains(out, "On by default") || !strings.Contains(out, "HTTP on all interfaces · Port 8787") {
		t.Fatal("expected editable LAN row enabled by default with port review", out)
	}
	setupTranscript(t, m, "4\nd\nc\nn\n")
	out = setupTranscript(t, m, "c\nn\n")
	choices, err = savedConnections(m.base.Token)
	if err != nil || len(choices) != 1 || !choices[0].Disabled || strings.Contains(out, "On by default") || !strings.Contains(out, "4  LAN · Same Wi-Fi") {
		t.Fatal("explicitly disabled LAN must stay disabled", out)
	}
}
