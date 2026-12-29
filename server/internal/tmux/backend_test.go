package tmux

import (
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"

	"github.com/stonega/kitty-mobile/server/internal/backend"
)

type recordedCmd struct {
	name string
	args []string
}

func newTestTmuxBackend(t *testing.T, handler func(name string, args []string) ([]byte, error)) (*Backend, string, *[]recordedCmd, *sync.Mutex) {
	t.Helper()
	dir, err := os.MkdirTemp("", "km-tmux-*")
	if err != nil {
		t.Fatalf("mkdirtemp: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })

	sockPath := filepath.Join(dir, "default")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatalf("listen unix %s: %v", sockPath, err)
	}
	t.Cleanup(func() {
		_ = ln.Close()
		_ = os.Remove(sockPath)
	})

	var mu sync.Mutex
	var cmds []recordedCmd
	b := &Backend{
		tmuxBin:             "tmux",
		socketDirs:          []string{dir},
		lookPath:            func(string) (string, error) { return "/usr/bin/tmux", nil },
		disableGhosttyFocus: true,
		run: func(_ context.Context, name string, args ...string) ([]byte, error) {
			mu.Lock()
			cmds = append(cmds, recordedCmd{name: name, args: append([]string(nil), args...)})
			mu.Unlock()
			return handler(name, args)
		},
	}
	return b, sockPath, &cmds, &mu
}

func TestIDMapping(t *testing.T) {
	for _, tc := range []struct {
		raw string
		id  int
	}{
		{"%0", 1},
		{"%1", 2},
		{"%42", 43},
	} {
		got, err := ParsePaneID(tc.raw)
		if err != nil || got != tc.id {
			t.Fatalf("ParsePaneID(%q) = (%d, %v), want (%d, nil)", tc.raw, got, err, tc.id)
		}
		back, err := FormatPaneID(got)
		if err != nil || back != tc.raw {
			t.Fatalf("FormatPaneID(%d) = (%q, %v), want (%q, nil)", got, back, err, tc.raw)
		}
	}
	for _, bad := range []string{"", "0", "%-1", "%abc", "%0;rm", "@0", "$0"} {
		if _, err := ParsePaneID(bad); err == nil {
			t.Errorf("ParsePaneID(%q) should fail", bad)
		}
	}
	if _, err := FormatPaneID(0); err == nil {
		t.Error("FormatPaneID(0) should fail")
	}

	if id, err := ParseWindowID("@0"); err != nil || id != 1 {
		t.Fatalf("ParseWindowID(@0) = (%d, %v)", id, err)
	}
	if raw, err := FormatWindowID(1); err != nil || raw != "@0" {
		t.Fatalf("FormatWindowID(1) = (%q, %v)", raw, err)
	}
	if id, err := ParseSessionID("$0"); err != nil || id != 1 {
		t.Fatalf("ParseSessionID($0) = (%d, %v)", id, err)
	}
	if raw, err := FormatSessionID(1); err != nil || raw != "$0" {
		t.Fatalf("FormatSessionID(1) = (%q, %v)", raw, err)
	}
}

func TestTranslateKittyKey(t *testing.T) {
	tests := []struct {
		in   string
		want string
	}{
		{"enter", "Enter"},
		{"return", "Enter"},
		{"escape", "Escape"},
		{"esc", "Escape"},
		{"tab", "Tab"},
		{"shift+tab", "BTab"},
		{"ctrl+shift+tab", "C-BTab"},
		{"space", "Space"},
		{"backspace", "BSpace"},
		{"delete", "DC"},
		{"up", "Up"},
		{"down", "Down"},
		{"left", "Left"},
		{"right", "Right"},
		{"home", "Home"},
		{"end", "End"},
		{"page_up", "PPage"},
		{"page_down", "NPage"},
		{"ctrl+c", "C-c"},
		{"ctrl+l", "C-l"},
		{"ctrl+u", "C-u"},
		{"ctrl+d", "C-d"},
		{"alt+up", "M-Up"},
		{"alt+down", "M-Down"},
		{"ctrl+alt+r", "C-M-r"},
		{"shift+a", "A"},
		{"f1", "F1"},
		{"f12", "F12"},
		{"+", "+"},
		{"ctrl++", "C-+"},
	}
	for _, tc := range tests {
		got, err := TranslateKittyKey(tc.in)
		if err != nil || got != tc.want {
			t.Errorf("TranslateKittyKey(%q) = (%q, %v), want (%q, nil)", tc.in, got, err, tc.want)
		}
	}
	for _, bad := range []string{"", "   ", "ctrl+", "ctrl+\x00", "nonexistent_key"} {
		if _, err := TranslateKittyKey(bad); err == nil {
			t.Errorf("TranslateKittyKey(%q) should fail", bad)
		}
	}
}

func TestParseListPanesAndForegroundProcesses(t *testing.T) {
	psOut := strings.Join([]string{
		"  100     1 Ss   /bin/zsh",
		"  200   100 S+   node /opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js",
		"  300     1 Ss+  /bin/zsh",
	}, "\n")
	table := parseProcessTable(psOut)

	line1 := strings.Join([]string{
		"$0", "work", "1",
		"@0", "editor", "1", "bb62,120x40,0,0,0",
		"%0", "claude-code", "/Users/alice/repo", "120", "40", "100", "node", "1", "1", "0", "1",
	}, fieldSep)
	line2 := strings.Join([]string{
		"$0", "work", "1",
		"@1", "shell", "0", "bb62,80x24,0,0,1",
		"%3", "", "/Users/alice", "80", "24", "300", "zsh", "1", "0", "1", "0",
	}, fieldSep)

	osws := parseListPanes(line1+"\n"+line2+"\n", table)
	if len(osws) != 1 {
		t.Fatalf("got %d sessions, want 1", len(osws))
	}
	osw := osws[0]
	if osw.ID != 1 || !osw.IsActive || !osw.IsFocused || len(osw.Tabs) != 2 {
		t.Fatalf("unexpected OSWindow: %+v", osw)
	}

	pane0 := osw.Tabs[0].Windows[0]
	if pane0.ID != 1 || pane0.Title != "claude-code" || pane0.Cwd != "/Users/alice/repo" ||
		pane0.Columns != 120 || pane0.Lines != 40 || pane0.PID != 100 ||
		!pane0.IsActive || !pane0.IsFocused || !pane0.InAlternateScreen || !pane0.HasActivitySinceFocus {
		t.Fatalf("unexpected pane0: %+v", pane0)
	}
	if len(pane0.ForegroundProcesses) != 1 || pane0.ForegroundProcesses[0].PID != 200 ||
		pane0.ForegroundProcesses[0].Cmdline[0] != "node" {
		t.Fatalf("expected foreground child process 200, got %+v", pane0.ForegroundProcesses)
	}
	if len(pane0.Cmdline) != 1 || pane0.Cmdline[0] != "/bin/zsh" {
		t.Fatalf("unexpected pane0 cmdline: %+v", pane0.Cmdline)
	}

	pane3 := osw.Tabs[1].Windows[0]
	if pane3.ID != 4 || pane3.Title != "shell" || !pane3.NeedsAttention || pane3.InAlternateScreen {
		t.Fatalf("unexpected pane3: %+v", pane3)
	}
	if len(pane3.ForegroundProcesses) != 1 || pane3.ForegroundProcesses[0].PID != 300 {
		t.Fatalf("expected idle shell fallback fg process 300, got %+v", pane3.ForegroundProcesses)
	}
}

func TestDiscoverAndSecurityValidation(t *testing.T) {
	// Missing tmux binary must return empty slice without error.
	noTmux := &Backend{
		tmuxBin:  "tmux",
		lookPath: func(string) (string, error) { return "", errors.New("not found") },
	}
	if socks, err := noTmux.Discover(t.Context()); err != nil || len(socks) != 0 {
		t.Fatalf("Discover without tmux = (%v, %v), want (nil, nil)", socks, err)
	}
	if insts, err := noTmux.ListInstances(t.Context()); err != nil || len(insts) != 0 {
		t.Fatalf("ListInstances without tmux = (%v, %v), want (nil, nil)", insts, err)
	}

	b, sockPath, _, _ := newTestTmuxBackend(t, func(name string, args []string) ([]byte, error) {
		if len(args) >= 3 && args[2] == "list-sessions" {
			return []byte("$0\n"), nil
		}
		return nil, errors.New("unexpected")
	})

	socks, err := b.Discover(t.Context())
	if err != nil || len(socks) != 1 || socks[0] != SocketPrefix+sockPath {
		t.Fatalf("Discover() = (%v, %v)", socks, err)
	}
	if !b.ValidateTarget(SocketPrefix + sockPath) {
		t.Fatal("expected discovered tmux target to validate")
	}
	for _, bad := range []string{
		sockPath,
		"tmux:",
		"tmux:/tmp/not-discovered",
		"tmux:" + sockPath + "\x00evil",
		"/tmp/kitty-123",
	} {
		if b.ValidateTarget(bad) {
			t.Errorf("ValidateTarget(%q) should be false", bad)
		}
	}
}

func TestGetTextCursorSynthesisAndScrollback(t *testing.T) {
	cursorReply := "4" + fieldSep + "2" + fieldSep + "1\n"
	b, sockPath, cmds, mu := newTestTmuxBackend(t, func(name string, args []string) ([]byte, error) {
		if len(args) >= 3 && args[2] == "capture-pane" {
			return []byte("\x1b[32mprompt$\x1b[0m \n"), nil
		}
		if len(args) >= 3 && args[2] == "display-message" {
			return []byte(cursorReply), nil
		}
		return nil, errors.New("unexpected")
	})

	target := SocketPrefix + sockPath

	// Live screen with ANSI + cursor visible -> appends \x1b[3;5H\x1b[?25h
	got, err := b.GetText(t.Context(), target, 1, "screen", true, true)
	if err != nil {
		t.Fatalf("GetText screen: %v", err)
	}
	want := "\x1b[32mprompt$\x1b[0m \x1b[3;5H\x1b[?25h"
	if got != want {
		t.Fatalf("GetText screen = %q, want %q", got, want)
	}

	// Cursor hidden -> appends \x1b[?25l
	cursorReply = "0" + fieldSep + "0" + fieldSep + "0\n"
	got, err = b.GetText(t.Context(), target, 1, "screen", true, true)
	if err != nil {
		t.Fatalf("GetText hidden cursor: %v", err)
	}
	if !strings.HasSuffix(got, "\x1b[1;1H\x1b[?25l") {
		t.Fatalf("expected hidden cursor sequence, got %q", got)
	}

	// Scrollback extent="all", cursor=false -> uses -S - and does not append cursor
	got, err = b.GetText(t.Context(), target, 2, "all", true, false)
	if err != nil {
		t.Fatalf("GetText scrollback: %v", err)
	}
	if strings.Contains(got, "\x1b[?25") {
		t.Fatalf("scrollback should not synthesize cursor escape: %q", got)
	}
	mu.Lock()
	last := (*cmds)[len(*cmds)-1]
	mu.Unlock()
	wantArgs := []string{"-S", sockPath, "capture-pane", "-p", "-e", "-S", "-", "-t", "%1"}
	if !reflect.DeepEqual(last.args, wantArgs) {
		t.Fatalf("capture-pane scrollback args = %v, want %v", last.args, wantArgs)
	}

	// Plain text (ansi=false) omits -e
	_, err = b.GetText(t.Context(), target, 1, "screen", false, false)
	if err != nil {
		t.Fatalf("GetText plain: %v", err)
	}
	mu.Lock()
	last = (*cmds)[len(*cmds)-1]
	mu.Unlock()
	wantPlain := []string{"-S", sockPath, "capture-pane", "-p", "-t", "%0"}
	if !reflect.DeepEqual(last.args, wantPlain) {
		t.Fatalf("capture-pane plain args = %v, want %v", last.args, wantPlain)
	}
}

func TestSendTextSendKeyLaunchScrollAndLifecycle(t *testing.T) {
	b, sockPath, cmds, mu := newTestTmuxBackend(t, func(name string, args []string) ([]byte, error) {
		if len(args) >= 3 && (args[2] == "new-window" || args[2] == "split-window" || args[2] == "new-session") {
			return []byte("%5\n"), nil
		}
		return []byte{}, nil
	})
	target := SocketPrefix + sockPath

	// Single-line text with leading dash must use `-l -- <text>`.
	if err := b.SendText(t.Context(), target, 1, "--help", "auto"); err != nil {
		t.Fatalf("SendText single line: %v", err)
	}
	mu.Lock()
	last := (*cmds)[len(*cmds)-1]
	mu.Unlock()
	if !reflect.DeepEqual(last.args, []string{"-S", sockPath, "send-keys", "-t", "%0", "-l", "--", "--help"}) {
		t.Fatalf("SendText single line args = %v", last.args)
	}

	// Multi-line text with bracketedPaste="auto" uses named set-buffer + paste-buffer -p -d.
	if err := b.SendText(t.Context(), target, 1, "line1\nline2", "auto"); err != nil {
		t.Fatalf("SendText multiline: %v", err)
	}
	mu.Lock()
	n := len(*cmds)
	setCmd := (*cmds)[n-2]
	pasteCmd := (*cmds)[n-1]
	mu.Unlock()
	if setCmd.args[2] != "set-buffer" || pasteCmd.args[2] != "paste-buffer" || pasteCmd.args[3] != "-p" || pasteCmd.args[4] != "-d" {
		t.Fatalf("unexpected multiline paste commands: %v / %v", setCmd.args, pasteCmd.args)
	}

	// SendKey translates Kitty keys.
	if err := b.SendKey(t.Context(), target, 2, []string{"ctrl+c", "shift+tab", "enter"}); err != nil {
		t.Fatalf("SendKey: %v", err)
	}
	mu.Lock()
	last = (*cmds)[len(*cmds)-1]
	mu.Unlock()
	if !reflect.DeepEqual(last.args, []string{"-S", sockPath, "send-keys", "-t", "%1", "--", "C-c", "BTab", "Enter"}) {
		t.Fatalf("SendKey args = %v", last.args)
	}

	// LaunchWindow vsplit maps to split-window -h and returns pane %5 -> 6.
	id, err := b.LaunchWindow(t.Context(), target, backend.LaunchOptions{
		SourceWindowID: 1,
		Type:           "window",
		Location:       "vsplit",
		Cwd:            "/tmp",
		Title:          "worker",
	})
	if err != nil || id != 6 {
		t.Fatalf("LaunchWindow vsplit = (%d, %v), want (6, nil)", id, err)
	}

	// ScrollWindow page_up enters copy-mode then sends page-up; end cancels copy-mode.
	if err := b.ScrollWindow(t.Context(), target, 1, "page_up"); err != nil {
		t.Fatalf("ScrollWindow page_up: %v", err)
	}
	if err := b.ScrollWindow(t.Context(), target, 1, -5); err != nil {
		t.Fatalf("ScrollWindow -5: %v", err)
	}
	if err := b.ScrollWindow(t.Context(), target, 1, "end"); err != nil {
		t.Fatalf("ScrollWindow end: %v", err)
	}
	if err := b.ScrollWindow(t.Context(), target, 1, "invalid"); err == nil {
		t.Fatal("expected invalid scroll amount error")
	}

	// Lifecycle commands.
	if err := b.FocusWindow(t.Context(), target, 1); err != nil {
		t.Fatalf("FocusWindow: %v", err)
	}
	if err := b.CloseWindow(t.Context(), target, 1); err != nil {
		t.Fatalf("CloseWindow: %v", err)
	}
	if err := b.FocusTab(t.Context(), target, 1); err != nil {
		t.Fatalf("FocusTab: %v", err)
	}
	if err := b.CloseTab(t.Context(), target, 1); err != nil {
		t.Fatalf("CloseTab: %v", err)
	}
	if err := b.SetWindowTitle(t.Context(), target, 1, "my-pane"); err != nil {
		t.Fatalf("SetWindowTitle: %v", err)
	}
	if _, err := b.GetColors(t.Context(), target, 1); !errors.Is(err, backend.ErrUnsupported) {
		t.Fatalf("GetColors = %v, want ErrUnsupported", err)
	}
}
