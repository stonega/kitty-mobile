//go:build darwin || linux

package ghostty

import (
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestWrapSessionLivePTYEndToEnd spawns a real PTY + /bin/sh through
// StartWrapSession and exercises GhosttyBackend end-to-end: discovery, ANSI
// 24-bit colors, CJK wide chars, cursor escape synthesis, scrollback,
// send_text, send_key (Enter + Ctrl+C), live cwd, title override, stale socket
// pruning, and clean socket removal on exit.
func TestWrapSessionLivePTYEndToEnd(t *testing.T) {
	// Use short temp dir in /tmp so Unix socket paths stay well under 104 bytes on macOS.
	sockDir, err := os.MkdirTemp("/tmp", "km-gh-e2e-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })

	// Create a stale socket that should be pruned on discovery.
	stalePath := filepath.Join(sockDir, "stale-dead.sock")
	if ln, err := net.Listen("unix", stalePath); err == nil {
		// On macOS, Close() unlinks by default on Go net.UnixListener unless SetUnlinkOnClose(false).
		if uln, ok := ln.(*net.UnixListener); ok {
			uln.SetUnlinkOnClose(false)
		}
		_ = ln.Close()
	}

	workDir := t.TempDir()
	// Resolve symlinks on macOS (/var -> /private/var) for CWD assertions.
	if resolved, err := filepath.EvalSymlinks(workDir); err == nil {
		workDir = resolved
	}

	outR, outW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = outR.Close()
		_ = outW.Close()
	})
	var outerBuf strings.Builder
	outerDone := make(chan struct{})
	go func() {
		defer close(outerDone)
		buf := make([]byte, 4096)
		for {
			n, rerr := outR.Read(buf)
			if n > 0 {
				outerBuf.Write(buf[:n])
			}
			if rerr != nil {
				return
			}
		}
	}()

	sess, err := StartWrapSession(WrapOptions{
		Command:   "/bin/sh",
		IsCustom:  true,
		SockDir:   sockDir,
		Stdout:    outW,
		OuterTTY:  "/dev/ttys999",
		Cols:      80,
		Rows:      24,
		Cwd:       workDir,
		Env:       []string{"PATH=/usr/bin:/bin", "TERM=xterm-256color", "LANG=en_US.UTF-8", "LC_CTYPE=UTF-8", "PS1=$ ", "KITTY_BRIDGE_LAUNCH_ID=e2e-launch-123"},
		NoRawMode: true,
	})
	if err != nil {
		t.Fatalf("StartWrapSession: %v", err)
	}
	sockPath := sess.SocketPath()
	t.Cleanup(func() {
		sess.Close()
	})

	b := NewBackend()
	b.sockDir = sockDir
	b.disableAppleScript = true

	ctx := t.Context()

	// 1. Discover & ValidateTarget + stale socket pruning.
	sockets, err := b.Discover(ctx)
	if err != nil || len(sockets) != 1 || sockets[0] != DefaultTarget {
		t.Fatalf("Discover() = %v, %v; want [%s]", sockets, err, DefaultTarget)
	}
	if !b.ValidateTarget(DefaultTarget) || b.ValidateTarget("ghostty:other") {
		t.Fatal("ValidateTarget mismatch")
	}
	if _, err := os.Stat(stalePath); !os.IsNotExist(err) {
		t.Fatalf("expected stale socket %s to be pruned, stat err=%v", stalePath, err)
	}

	// 2. ListInstances metadata.
	insts, err := b.ListInstances(ctx)
	if err != nil || len(insts) != 1 {
		t.Fatalf("ListInstances() = %+v, %v", insts, err)
	}
	win := insts[0].OSWindows[0].Tabs[0].Windows[0]
	if win.Columns != 80 || win.Lines != 24 {
		t.Fatalf("expected 80x24, got %dx%d", win.Columns, win.Lines)
	}
	if win.PID != sess.ChildPID() || win.PID <= 0 {
		t.Fatalf("unexpected PID: got %d, want %d", win.PID, sess.ChildPID())
	}
	if win.Cwd != workDir {
		t.Fatalf("expected Cwd %q, got %q", workDir, win.Cwd)
	}

	// 2b. Verify KITTY_BRIDGE_LAUNCH_ID was captured in wrapper meta AND stripped from child env.
	respMeta, err := callWrapper(ctx, sockPath, rpcRequest{Op: rpcMeta})
	if err != nil || respMeta.Meta == nil || respMeta.Meta.LaunchID != "e2e-launch-123" {
		t.Fatalf("expected wrapper Meta.LaunchID=e2e-launch-123, got %+v, err=%v", respMeta, err)
	}
	if err := b.SendText(ctx, DefaultTarget, win.ID, `printf 'LID=[%s]\n' "$KITTY_BRIDGE_LAUNCH_ID"`, "no"); err != nil {
		t.Fatalf("SendText launch id check: %v", err)
	}
	if err := b.SendKey(ctx, DefaultTarget, win.ID, []string{"enter"}); err != nil {
		t.Fatalf("SendKey enter launch id check: %v", err)
	}

	// 3. SendText + SendKey("enter") with 24-bit TrueColor ANSI + CJK wide characters.
	cmd := `printf '\033[38;2;255;128;64mCOLOR_OK\033[0m 中文测试\n'`
	if err := b.SendText(ctx, DefaultTarget, win.ID, cmd, "no"); err != nil {
		t.Fatalf("SendText: %v", err)
	}
	if err := b.SendKey(ctx, DefaultTarget, win.ID, []string{"enter"}); err != nil {
		t.Fatalf("SendKey enter: %v", err)
	}

	waitForText := func(extent string, ansi, cursor bool, substr string) string {
		t.Helper()
		deadline := time.Now().Add(4 * time.Second)
		var last string
		for time.Now().Before(deadline) {
			txt, err := b.GetText(ctx, DefaultTarget, win.ID, extent, ansi, cursor)
			if err == nil {
				last = txt
				if strings.Contains(txt, substr) {
					return txt
				}
			}
			time.Sleep(40 * time.Millisecond)
		}
		t.Fatalf("timed out waiting for %q in %s output; last:\n%q", substr, extent, last)
		return ""
	}

	ansiScreen := waitForText("screen", true, true, "COLOR_OK")
	if !strings.Contains(ansiScreen, "LID=[]") {
		t.Fatalf("expected KITTY_BRIDGE_LAUNCH_ID stripped from child env (LID=[]), got:\n%q", ansiScreen)
	}
	if !strings.Contains(ansiScreen, "38;2;255;128;64") {
		t.Fatalf("expected 24-bit TrueColor SGR sequence in ANSI screen:\n%q", ansiScreen)
	}
	if !strings.Contains(ansiScreen, "中文测试") {
		t.Fatalf("expected CJK wide characters in ANSI screen:\n%q", ansiScreen)
	}
	if !strings.Contains(ansiScreen, "\x1b[?25h") {
		t.Fatalf("expected synthesized cursor visibility \\x1b[?25h in ANSI screen:\n%q", ansiScreen)
	}

	plainScreen := waitForText("screen", false, false, "COLOR_OK")
	if strings.Contains(plainScreen, "\x1b[") {
		t.Fatalf("plain text should not contain ANSI escapes:\n%q", plainScreen)
	}

	// 4. Scrollback capture (40 lines > 24-row viewport).
	scrollCmd := `i=1; while [ $i -le 40 ]; do printf '\033[32mSCROLL_LINE_%02d\033[0m\n' $i; i=$((i+1)); done`
	if err := b.SendText(ctx, DefaultTarget, win.ID, scrollCmd, "no"); err != nil {
		t.Fatalf("SendText scroll: %v", err)
	}
	if err := b.SendKey(ctx, DefaultTarget, win.ID, []string{"enter"}); err != nil {
		t.Fatalf("SendKey enter scroll: %v", err)
	}
	allPlain := waitForText("all", false, false, "SCROLL_LINE_40")
	if !strings.Contains(allPlain, "SCROLL_LINE_01") {
		t.Fatalf("expected early scrolled-off SCROLL_LINE_01 in extent=all:\n%s", allPlain)
	}
	allANSI := waitForText("all", true, false, "SCROLL_LINE_40")
	if !strings.Contains(allANSI, "SCROLL_LINE_01") || !strings.Contains(allANSI, "\x1b[") {
		t.Fatalf("expected ANSI-styled scrolled-off lines in extent=all:\n%q", allANSI)
	}

	// 5. Ctrl+C interrupts a running command.
	if err := b.SendText(ctx, DefaultTarget, win.ID, "sleep 30", "no"); err != nil {
		t.Fatalf("SendText sleep: %v", err)
	}
	if err := b.SendKey(ctx, DefaultTarget, win.ID, []string{"enter"}); err != nil {
		t.Fatalf("SendKey enter sleep: %v", err)
	}
	time.Sleep(150 * time.Millisecond)
	if err := b.SendKey(ctx, DefaultTarget, win.ID, []string{"ctrl+c"}); err != nil {
		t.Fatalf("SendKey ctrl+c: %v", err)
	}
	if err := b.SendText(ctx, DefaultTarget, win.ID, "echo AFTER_SIGINT", "no"); err != nil {
		t.Fatalf("SendText after sigint: %v", err)
	}
	if err := b.SendKey(ctx, DefaultTarget, win.ID, []string{"enter"}); err != nil {
		t.Fatalf("SendKey enter after sigint: %v", err)
	}
	waitForText("screen", false, false, "AFTER_SIGINT")

	// 6. Bracketed paste "auto" respects DECSET ?2004 (off vs on) and strips embedded end sequence.
	if sess.isBracketedPasteEnabled() {
		t.Fatal("expected bracketed paste mode ?2004 to start disabled")
	}
	rawAutoOff := string(sess.formatSendText("line1\nline2", "auto"))
	if strings.Contains(rawAutoOff, "\x1b[200~") || strings.Contains(rawAutoOff, "\x1b[201~") {
		t.Fatalf("bracketed_paste=auto must not wrap when ?2004 is off: %q", rawAutoOff)
	}
	// Enable ?2004 in live PTY and verify callback tracks it.
	if err := b.SendText(ctx, DefaultTarget, win.ID, `printf '\033[?2004hBP_ON\n'`, "no"); err != nil {
		t.Fatalf("SendText ?2004h: %v", err)
	}
	if err := b.SendKey(ctx, DefaultTarget, win.ID, []string{"enter"}); err != nil {
		t.Fatalf("SendKey enter ?2004h: %v", err)
	}
	waitForText("screen", false, false, "BP_ON")
	if !sess.isBracketedPasteEnabled() {
		t.Fatal("expected bracketed paste mode ?2004 to be enabled after DECSET ?2004h")
	}
	rawAutoOn := string(sess.formatSendText("line1\x1b[201~\nline2", "auto"))
	wantWrapped := "\x1b[200~line1\nline2\x1b[201~"
	if rawAutoOn != wantWrapped {
		t.Fatalf("bracketed_paste=auto with ?2004 on = %q, want %q", rawAutoOn, wantWrapped)
	}
	// Disable ?2004 again and verify callback flips back off.
	if err := b.SendText(ctx, DefaultTarget, win.ID, `printf '\033[?2004lBP_OFF\n'`, "no"); err != nil {
		t.Fatalf("SendText ?2004l: %v", err)
	}
	if err := b.SendKey(ctx, DefaultTarget, win.ID, []string{"enter"}); err != nil {
		t.Fatalf("SendKey enter ?2004l: %v", err)
	}
	waitForText("screen", false, false, "BP_OFF")
	if sess.isBracketedPasteEnabled() {
		t.Fatal("expected bracketed paste mode ?2004 to be disabled after DECRST ?2004l")
	}

	// 7. SetWindowTitle updates metadata and emits sanitized OSC 2 to outer stdout.
	if err := b.SetWindowTitle(ctx, DefaultTarget, win.ID, "My\x1b[31m Ghostty\x07 Pane\nTitle"); err != nil {
		t.Fatalf("SetWindowTitle: %v", err)
	}
	meta, err := b.GetWindowMeta(ctx, DefaultTarget, win.ID)
	if err != nil || meta.Title != "My\x1b[31m Ghostty\x07 Pane\nTitle" {
		t.Fatalf("GetWindowMeta title = %q, err=%v", meta.Title, err)
	}

	// 8. Exit child cleanly and verify socket file is removed.
	if err := b.SendText(ctx, DefaultTarget, win.ID, "exit 0", "no"); err != nil {
		t.Fatalf("SendText exit: %v", err)
	}
	if err := b.SendKey(ctx, DefaultTarget, win.ID, []string{"enter"}); err != nil {
		t.Fatalf("SendKey enter exit: %v", err)
	}

	done := make(chan int, 1)
	go func() { done <- sess.Wait() }()
	select {
	case code := <-done:
		if code != 0 {
			t.Fatalf("expected child exit code 0, got %d", code)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("timed out waiting for wrapped shell to exit")
	}

	_ = outW.Close()
	<-outerDone
	if !strings.Contains(outerBuf.String(), "\x1b]2;My[31m Ghostty PaneTitle\x07") {
		t.Fatalf("expected sanitized OSC 2 title sequence in outer stdout, got:\n%q", outerBuf.String())
	}

	if _, err := os.Stat(sockPath); !os.IsNotExist(err) {
		t.Fatalf("expected wrapper socket %s to be cleaned up on exit, stat err=%v", sockPath, err)
	}
}

// TestWrapSessionOuterStdinEOFCleansUpSocket verifies that when Ghostty closes
// the outer PTY (producing EOF on stdin), kitty-bridge wrap forwards SIGHUP to
// the child process group so the shell exits promptly and the wrapper socket
// file is removed immediately without lingering.
func TestWrapSessionOuterStdinEOFCleansUpSocket(t *testing.T) {
	sockDir, err := os.MkdirTemp("/tmp", "km-gh-eof-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })

	inR, inW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = inR.Close()
		_ = inW.Close()
	})

	sess, err := StartWrapSession(WrapOptions{
		Command:   "/bin/sh",
		IsCustom:  true,
		SockDir:   sockDir,
		Stdin:     inR,
		OuterTTY:  "/dev/ttys998",
		Cols:      80,
		Rows:      24,
		Cwd:       t.TempDir(),
		Env:       []string{"PATH=/usr/bin:/bin", "TERM=xterm-256color", "PS1=$ "},
		NoRawMode: true,
	})
	if err != nil {
		t.Fatalf("StartWrapSession: %v", err)
	}
	sockPath := sess.SocketPath()
	t.Cleanup(func() {
		sess.Close()
	})

	if _, err := os.Stat(sockPath); err != nil {
		t.Fatalf("expected socket %s to exist while session is active: %v", sockPath, err)
	}

	done := make(chan int, 1)
	go func() { done <- sess.Wait() }()

	// Simulate Ghostty closing the outer PTY / tab.
	_ = inW.Close()

	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for wrapped shell to exit after outer stdin EOF")
	}

	if _, err := os.Stat(sockPath); !os.IsNotExist(err) {
		t.Fatalf("expected wrapper socket %s to be removed after outer stdin EOF, stat err=%v", sockPath, err)
	}
}
