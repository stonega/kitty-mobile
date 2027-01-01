//go:build darwin || linux

package ghostty

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"image/color"
	"image/png"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/backend"
	ansikitty "github.com/charmbracelet/x/ansi/kitty"
	"golang.org/x/sys/unix"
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

	// When /bin/sh is Bash, Readline would re-enable bracketed paste at each
	// prompt. Let the test's explicit DECSET and DECRST control the PTY mode.
	inputrc := filepath.Join(t.TempDir(), "inputrc")
	if err := os.WriteFile(inputrc, []byte("set enable-bracketed-paste off\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	sess, err := StartWrapSession(WrapOptions{
		Command:   "/bin/sh",
		IsCustom:  true,
		SockDir:   sockDir,
		Stdout:    outW,
		OuterTTY:  "/dev/ttys999",
		Cols:      80,
		Rows:      24,
		Cwd:       workDir,
		Env:       []string{"PATH=/usr/bin:/bin", "TERM=xterm-256color", "LANG=en_US.UTF-8", "LC_CTYPE=UTF-8", "PS1=$ ", "INPUTRC=" + inputrc, "KITTY_BRIDGE_LAUNCH_ID=e2e-launch-123"},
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

// TestWrapSessionLiveColorsAndStrayKeystrokesE2E connects StartWrapSession to
// a real outer PTY (raw mode active), answers the OSC 10/11/12 + OSC 4(0..15)
// probe with interleaved user keystrokes and a DA1 sentinel, and verifies
// GhosttyBackend.GetColors returns the live theme while the child shell
// receives the typed keystrokes cleanly without OSC garbage.
func TestWrapSessionLiveColorsAndStrayKeystrokesE2E(t *testing.T) {
	sockDir, err := os.MkdirTemp("/tmp", "km-gh-col-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })

	outerMaster, outerSlave, _, err := openPTY()
	if err != nil {
		t.Fatalf("openPTY outer: %v", err)
	}
	t.Cleanup(func() {
		_ = outerMaster.Close()
		_ = outerSlave.Close()
	})
	_ = setWinSize(int(outerSlave.Fd()), &unix.Winsize{
		Col: 80, Row: 24, Xpixel: 800, Ypixel: 480,
	})

	// Simulate Ghostty responding to OSC color queries + DA1, with user typing
	// during the probe window.
	probeReplied := make(chan struct{})
	go func() {
		var acc bytes.Buffer
		buf := make([]byte, 4096)
		replied := false
		for {
			n, rerr := outerMaster.Read(buf)
			if n > 0 && !replied {
				acc.Write(buf[:n])
				if strings.Contains(acc.String(), "\x1b[c") {
					replied = true
					reply := "\x1b]10;rgb:d8d8/dede/e9e9\x1b\\" +
						"echo " +
						"\x1b]11;rgb:2e2e/3434/4040\x1b\\" +
						"\x1b]12;rgb:8888/c0c0/d0d0\x1b\\" +
						"\x1b]4;0;rgb:3b3b/4242/5252\x1b\\" +
						"\x1b]4;1;rgb:bfbf/6161/6a6a\x1b\\" +
						"\x1b]4;15;rgb:ecec/efef/f4f4\x1b\\" +
						"STRAY_KEY_OK\r" +
						"\x1b[?62;22c"
					_, _ = outerMaster.Write([]byte(reply))
					close(probeReplied)
				}
			}
			if rerr != nil {
				return
			}
		}
	}()

	start := time.Now()
	sess, err := StartWrapSession(WrapOptions{
		Command:           "/bin/sh",
		IsCustom:          true,
		SockDir:           sockDir,
		Stdin:             outerSlave,
		Stdout:            outerSlave,
		Cwd:               t.TempDir(),
		Env:               []string{"PATH=/usr/bin:/bin", "TERM=xterm-256color", "PS1=$ "},
		ColorProbeTimeout: 500 * time.Millisecond,
	})
	if err != nil {
		t.Fatalf("StartWrapSession: %v", err)
	}
	t.Cleanup(func() { sess.Close() })

	if elapsed := time.Since(start); elapsed > 400*time.Millisecond {
		t.Fatalf("expected fast DA1 early stop, StartWrapSession took %v", elapsed)
	}
	<-probeReplied

	b := NewBackend()
	b.sockDir = sockDir
	b.disableAppleScript = true

	ctx := t.Context()
	insts, err := b.ListInstances(ctx)
	if err != nil || len(insts) != 1 {
		t.Fatalf("ListInstances: %+v, %v", insts, err)
	}
	winID := insts[0].OSWindows[0].Tabs[0].Windows[0].ID

	colors, err := b.GetColors(ctx, DefaultTarget, winID)
	if err != nil || colors == nil {
		t.Fatalf("GetColors = %+v, %v", colors, err)
	}
	if colors.Foreground != "#d8dee9" || colors.Background != "#2e3440" || colors.Cursor != "#88c0d0" ||
		colors.Black != "#3b4252" || colors.Red != "#bf616a" || colors.BrightWhite != "#eceff4" {
		t.Fatalf("unexpected live Ghostty colors: %+v", colors)
	}

	// Verify stray user keystrokes typed during the probe reached /bin/sh cleanly.
	deadline := time.Now().Add(4 * time.Second)
	var lastScreen string
	for time.Now().Before(deadline) {
		txt, err := b.GetText(ctx, DefaultTarget, winID, "screen", false, false)
		if err == nil {
			lastScreen = txt
			if strings.Contains(txt, "STRAY_KEY_OK") {
				break
			}
		}
		time.Sleep(30 * time.Millisecond)
	}
	if !strings.Contains(lastScreen, "STRAY_KEY_OK") {
		t.Fatalf("expected buffered stray keystrokes to run in child shell; screen:\n%q", lastScreen)
	}
	if strings.Contains(lastScreen, "rgb:") {
		t.Fatalf("OSC color garbage leaked into child shell:\n%q", lastScreen)
	}
}

// TestWrapSessionLiveGraphicsAndWatchE2E verifies live PTY Kitty Graphics
// Protocol interception (t=d PNG, t=t temp file unlinked by outer Ghostty the
// instant ST reaches stdout, a=t + a=p + a=d, and U=1 Unicode placeholders)
// together with GhosttyBackend.WatchGraphics emit and clear events.
func TestWrapSessionLiveGraphicsAndWatchE2E(t *testing.T) {
	sockDir, err := os.MkdirTemp("/tmp", "km-gh-gfx-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })

	outR, outW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = outR.Close()
		_ = outW.Close()
	})

	// Simulate Ghostty unlinking a t=t temp file the instant the terminating ST
	// reaches outer stdout — proving wrap reads t=t BEFORE forwarding to stdout.
	tempImgDir := t.TempDir()
	tempImgPath := filepath.Join(tempImgDir, "tty-graphics-protocol-e2e.png")
	redPNG := makeTestPNG(t, 20, 40, color.NRGBA{R: 255, G: 0, B: 0, A: 255})
	greenPNG := makeTestPNG(t, 30, 40, color.NRGBA{R: 0, G: 255, B: 0, A: 255})
	bluePNG := makeTestPNG(t, 20, 40, color.NRGBA{R: 0, G: 0, B: 255, A: 255})
	if err := os.WriteFile(tempImgPath, greenPNG, 0o600); err != nil {
		t.Fatal(err)
	}
	tempPathB64 := base64.StdEncoding.EncodeToString([]byte(tempImgPath))

	var (
		unlinkedMu sync.Mutex
		unlinked   bool
	)
	go func() {
		var acc bytes.Buffer
		buf := make([]byte, 8192)
		for {
			n, rerr := outR.Read(buf)
			if n > 0 {
				acc.Write(buf[:n])
				if strings.Contains(acc.String(), tempPathB64+"\x1b\\") {
					unlinkedMu.Lock()
					if !unlinked {
						unlinked = true
						_ = os.Remove(tempImgPath)
					}
					unlinkedMu.Unlock()
				}
			}
			if rerr != nil {
				return
			}
		}
	}()

	sess, err := StartWrapSession(WrapOptions{
		Command:      "/bin/sh",
		IsCustom:     true,
		SockDir:      sockDir,
		Stdout:       outW,
		Cols:         80,
		Rows:         24,
		CellWidthPx:  10,
		CellHeightPx: 20,
		Cwd:          tempImgDir,
		Env:          []string{"PATH=/usr/bin:/bin", "TERM=xterm-256color", "LANG=en_US.UTF-8", "LC_CTYPE=UTF-8", "PS1=$ "},
		NoRawMode:    true,
	})
	if err != nil {
		t.Fatalf("StartWrapSession: %v", err)
	}
	t.Cleanup(func() { sess.Close() })

	b := NewBackend()
	b.sockDir = sockDir
	b.disableAppleScript = true
	b.graphicsPollInterval = 25 * time.Millisecond

	ctx := t.Context()
	insts, err := b.ListInstances(ctx)
	if err != nil || len(insts) != 1 {
		t.Fatalf("ListInstances: %+v, %v", insts, err)
	}
	winID := insts[0].OSWindows[0].Tabs[0].Windows[0].ID

	updates := make(chan *backend.Graphics, 32)
	watchCtx, watchCancel := context.WithCancel(ctx)
	watchDone := make(chan struct{})
	defer func() {
		watchCancel()
		<-watchDone
	}()
	go func() {
		defer close(watchDone)
		b.WatchGraphics(watchCtx, DefaultTarget, winID, func(g *backend.Graphics) error {
			updates <- g
			return nil
		})
	}()

	waitEvent := func(wantNonNil bool, desc string) *backend.Graphics {
		t.Helper()
		deadline := time.After(4 * time.Second)
		for {
			select {
			case g := <-updates:
				if (g != nil) == wantNonNil {
					return g
				}
			case <-deadline:
				t.Fatalf("timed out waiting for WatchGraphics %s (wantNonNil=%v)", desc, wantNonNil)
				return nil
			}
		}
	}

	runShell := func(shCmd string) {
		t.Helper()
		if err := b.SendText(ctx, DefaultTarget, winID, shCmd, "no"); err != nil {
			t.Fatalf("SendText %q: %v", shCmd, err)
		}
		if err := b.SendKey(ctx, DefaultTarget, winID, []string{"enter"}); err != nil {
			t.Fatalf("SendKey enter: %v", err)
		}
	}

	// 1. Direct PNG (t=d, a=T).
	redB64 := base64.StdEncoding.EncodeToString(redPNG)
	runShell(fmt.Sprintf(`printf '\033[1;1H\033_Ga=T,f=100,i=1,C=1;%s\033\\'`, redB64))
	g1 := waitEvent(true, "direct PNG")
	if g1.Width != 2 || g1.Height != 2 {
		t.Fatalf("unexpected direct PNG bounds: %+v", g1)
	}

	// 2. Clear via a=d,d=A -> WatchGraphics emits nil.
	runShell(`printf '\033_Ga=d,d=A\033\\'`)
	waitEvent(false, "clear after direct PNG")

	// 3. t=t temp file (unlinked immediately by simulated outer Ghostty upon receiving ST).
	runShell(fmt.Sprintf(`printf '\033[2;3H\033_Ga=T,f=100,t=t,i=2,C=1;%s\033\\'`, tempPathB64))
	g2 := waitEvent(true, "t=t temp file")
	if g2.X != 2 || g2.Y != 1 || g2.Width != 3 || g2.Height != 2 {
		t.Fatalf("unexpected t=t bounds: %+v", g2)
	}
	img2, err := png.Decode(bytes.NewReader(g2.PNG))
	if err != nil {
		t.Fatalf("decode t=t composite: %v", err)
	}
	if px := color.NRGBAModel.Convert(img2.At(10, 10)); px != (color.NRGBA{G: 255, A: 255}) {
		t.Fatalf("unexpected t=t green pixel: %v", px)
	}
	// Confirm simulated Ghostty did unlink it afterwards.
	unlinkedMu.Lock()
	wasUnlinked := unlinked
	unlinkedMu.Unlock()
	if !wasUnlinked {
		t.Fatal("expected simulated outer Ghostty to have unlinked t=t file after receiving ST")
	}

	// Clear before U=1 test.
	runShell(`printf '\033_Ga=d,d=A\033\\'`)
	waitEvent(false, "clear after t=t")

	// 4. U=1 Unicode placeholder + CSI 2J screen clear.
	blueB64 := base64.StdEncoding.EncodeToString(bluePNG)
	ph := string(ansikitty.Placeholder)
	r0 := string(ansikitty.Diacritic(0))
	r1 := string(ansikitty.Diacritic(1))
	c0 := string(ansikitty.Diacritic(0))
	runShell(fmt.Sprintf(`printf '\033_Ga=T,f=100,U=1,i=7,c=2,r=2;%s\033\\'`, blueB64))
	runShell(fmt.Sprintf(`printf '\033[38;5;7m\033[3;5H%s%s%s%s\033[4;5H%s%s%s%s\033[0m'`, ph, r0, c0, ph, ph, r1, c0, ph))
	g3 := waitEvent(true, "U=1 placeholder")
	if g3.X != 4 || g3.Y != 2 || g3.Width != 2 || g3.Height != 2 {
		t.Fatalf("unexpected U=1 bounds: %+v", g3)
	}
	img3, err := png.Decode(bytes.NewReader(g3.PNG))
	if err != nil {
		t.Fatalf("decode U=1 composite: %v", err)
	}
	if px := color.NRGBAModel.Convert(img3.At(5, 5)); px != (color.NRGBA{B: 255, A: 255}) {
		t.Fatalf("unexpected U=1 blue pixel: %v", px)
	}

	// Clear screen via CSI 2J -> WatchGraphics emits nil.
	runShell(`printf '\033[2J'`)
	waitEvent(false, "clear after CSI 2J")
}
