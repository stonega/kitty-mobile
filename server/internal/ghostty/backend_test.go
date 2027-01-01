package ghostty

import (
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/backend"
)

func shortTempSockDir(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "km-gh-t-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return dir
}

func requireGhosttyAppleScript(t *testing.T) {
	t.Helper()
	if runtime.GOOS != "darwin" {
		t.Skip("requires the macOS Ghostty AppleScript backend")
	}
}

func TestGhosttyBackendAppleScript14JoinAndMutations(t *testing.T) {
	requireGhosttyAppleScript(t)
	sockDir := shortTempSockDir(t)

	// Start two lightweight mock wrapper sockets.
	sock1 := startMockWrapper(t, sockDir, "w1", wrapperMeta{
		ID:        "wrap-1",
		OuterTTY:  "/dev/ttys010",
		ChildPID:  1001,
		Cols:      100,
		Rows:      30,
		Title:     "zsh",
		Cwd:       "/Users/dev/project-a",
		AltScreen: false,
		StartedAt: 100,
	}, "hello-1\x1b[1;1H\x1b[?25h")

	sock2 := startMockWrapper(t, sockDir, "w2", wrapperMeta{
		ID:        "wrap-2",
		OuterTTY:  "/dev/ttys011",
		ChildPID:  1002,
		Cols:      80,
		Rows:      24,
		Title:     "nvim",
		Cwd:       "/Users/dev/project-b",
		AltScreen: true,
		StartedAt: 200,
	}, "hello-2\x1b[1;1H\x1b[?25l")
	_ = sock1
	_ = sock2

	var (
		mu      sync.Mutex
		asCalls [][]string
	)
	b := NewBackend()
	b.sockDir = sockDir
	b.bridgeBin = "/usr/local/bin/kitty-bridge"
	b.disableAppleScript = false
	b.launchPollTimeout = 500 * time.Millisecond
	b.run = func(_ context.Context, name string, args ...string) ([]byte, error) {
		switch name {
		case "ps":
			return []byte("1001 1 Ss /bin/zsh\n1002 1 Ss+ nvim main.go\n"), nil
		case "lsof":
			return nil, errors.New("skip lsof in mock")
		case "osascript":
			mu.Lock()
			asCalls = append(asCalls, append([]string{name}, args...))
			mu.Unlock()
			if len(args) >= 2 && strings.Contains(args[1], "set linesOut to {}") {
				row1 := strings.Join([]string{
					"win-1", "Ghostty", "1",
					"tab-1", "Main", "1", "1",
					"term-1", "zsh", "1", "/Users/dev/project-a", "/dev/ttys010", "1001",
				}, "\x1f")
				row2 := strings.Join([]string{
					"win-1", "Ghostty", "1",
					"tab-1", "Main", "1", "1",
					"term-2", "nvim", "0", "/Users/dev/project-b", "/dev/ttys011", "1002",
				}, "\x1f")
				return []byte(row1 + "\n" + row2 + "\n"), nil
			}
			if len(args) >= 2 && strings.Contains(args[1], "set createdTerm to missing value") {
				// Simulate Ghostty launching a 3rd wrapper socket right away.
				startMockWrapper(t, sockDir, "w3", wrapperMeta{
					ID:        "wrap-3",
					OuterTTY:  "/dev/ttys012",
					ChildPID:  1003,
					Cols:      80,
					Rows:      24,
					Title:     "zsh",
					Cwd:       "/Users/dev/project-a",
					StartedAt: 300,
				}, "hello-3")
				return []byte("term-3\x1f/dev/ttys012\n"), nil
			}
			return []byte("ok\n"), nil
		default:
			return nil, errors.New("unexpected command: " + name)
		}
	}

	ctx := t.Context()
	insts, err := b.ListInstances(ctx)
	if err != nil {
		t.Fatalf("ListInstances: %v", err)
	}
	if len(insts) != 1 || insts[0].Socket != DefaultTarget || insts[0].Backend != "ghostty" {
		t.Fatalf("unexpected instances: %+v", insts)
	}
	if insts[0].Capabilities == nil || !insts[0].Capabilities.ANSICapture || !insts[0].Capabilities.Graphics || !insts[0].Capabilities.Colors {
		t.Fatalf("unexpected capabilities: %+v", insts[0].Capabilities)
	}
	if len(insts[0].OSWindows) != 1 || len(insts[0].OSWindows[0].Tabs) != 1 || len(insts[0].OSWindows[0].Tabs[0].Windows) != 2 {
		t.Fatalf("expected 1 OSWindow -> 1 Tab -> 2 split terminals, got %+v", insts[0].OSWindows)
	}
	w1 := insts[0].OSWindows[0].Tabs[0].Windows[0]
	w2 := insts[0].OSWindows[0].Tabs[0].Windows[1]
	tabID := insts[0].OSWindows[0].Tabs[0].ID

	if !w1.IsFocused || w2.IsFocused {
		t.Fatalf("focus mismatch: w1=%v w2=%v", w1.IsFocused, w2.IsFocused)
	}
	if w1.InAlternateScreen || !w2.InAlternateScreen {
		t.Fatalf("alt screen mismatch: w1=%v w2=%v", w1.InAlternateScreen, w2.InAlternateScreen)
	}

	// Direct wrapper GetText.
	txt, err := b.GetText(ctx, DefaultTarget, w1.ID, "screen", true, true)
	if err != nil || !strings.Contains(txt, "hello-1") {
		t.Fatalf("GetText(w1) = %q, %v", txt, err)
	}

	// AppleScript mutations.
	if err := b.FocusWindow(ctx, DefaultTarget, w1.ID); err != nil {
		t.Fatalf("FocusWindow: %v", err)
	}
	if err := b.FocusTab(ctx, DefaultTarget, tabID); err != nil {
		t.Fatalf("FocusTab: %v", err)
	}
	if err := b.SetWindowTitle(ctx, DefaultTarget, w1.ID, "Renamed"); err != nil {
		t.Fatalf("SetWindowTitle: %v", err)
	}
	if err := b.ScrollWindow(ctx, DefaultTarget, w1.ID, "page_up"); err != nil {
		t.Fatalf("ScrollWindow page_up: %v", err)
	}
	if err := b.ScrollWindow(ctx, DefaultTarget, w1.ID, -5); err != nil {
		t.Fatalf("ScrollWindow -5: %v", err)
	}
	if err := b.ScrollWindow(ctx, DefaultTarget, w1.ID, 3); err != nil {
		t.Fatalf("ScrollWindow +3: %v", err)
	}
	if cols, err := b.GetColors(ctx, DefaultTarget, w1.ID); err != nil || cols == nil || cols.Background != "#1e1e2e" {
		t.Fatalf("GetColors(w1) = %+v, %v", cols, err)
	}

	// Launch split with cwd="current" resolves source Cwd (/Users/dev/project-a) and returns new ID.
	newID, err := b.LaunchWindow(ctx, DefaultTarget, backend.LaunchOptions{
		SourceWindowID: w1.ID,
		Type:           "window",
		Location:       "vsplit",
		Cwd:            "current",
		Title:          "Split Right",
	})
	if err != nil {
		t.Fatalf("LaunchWindow: %v", err)
	}
	if newID <= 0 || newID == w1.ID || newID == w2.ID {
		t.Fatalf("unexpected launched window ID: %d", newID)
	}
	if _, err := b.LaunchWindow(ctx, DefaultTarget, backend.LaunchOptions{Type: "bogus"}); err == nil {
		t.Fatal("expected error for unsupported LaunchWindow type")
	}

	// Verify AppleScript args for scroll and launch.
	mu.Lock()
	defer mu.Unlock()
	foundScrollUp := false
	foundScrollDown := false
	foundLaunchRight := false
	for _, call := range asCalls {
		joined := strings.Join(call, " | ")
		if strings.Contains(joined, "scroll_page_lines:-5") {
			foundScrollUp = true
		}
		if strings.Contains(joined, "scroll_page_lines:3") {
			foundScrollDown = true
		}
		if strings.Contains(joined, "| window | term-1 | right | /Users/dev/project-a | Split Right | /usr/local/bin/kitty-bridge wrap |") {
			foundLaunchRight = true
		}
	}
	if !foundScrollUp || !foundScrollDown {
		t.Fatalf("expected scroll_page_lines:-5 and :3 in AppleScript calls: %v", asCalls)
	}
	if !foundLaunchRight {
		t.Fatalf("expected vsplit right with resolved current cwd and wrapCmd in AppleScript calls: %v", asCalls)
	}
}

func TestGhosttyBackend13LaunchIDBindingAndWrapCommand(t *testing.T) {
	requireGhosttyAppleScript(t)
	sockDir := shortTempSockDir(t)

	// Existing wrapper in /Users/dev/same with title "zsh".
	startMockWrapper(t, sockDir, "w1", wrapperMeta{
		ID:        "wrap-existing",
		OuterTTY:  "/dev/ttys030",
		ChildPID:  3001,
		Cols:      80,
		Rows:      24,
		Title:     "zsh",
		Cwd:       "/Users/dev/same",
		StartedAt: 100,
	}, "existing")

	var (
		mu             sync.Mutex
		launched       bool
		capturedCmd    string
		capturedLaunch string
	)

	b := NewBackend()
	b.sockDir = sockDir
	b.bridgeBin = "/Users/js/.local/bin/kitty-bridge"
	b.disableAppleScript = false
	b.launchPollTimeout = 800 * time.Millisecond
	b.run = func(_ context.Context, name string, args ...string) ([]byte, error) {
		switch name {
		case "ps":
			return []byte("3001 1 Ss /bin/zsh\n3002 1 Ss /bin/zsh\n"), nil
		case "lsof":
			return nil, errors.New("skip")
		case "osascript":
			script := args[1]
			if strings.Contains(script, "name override") {
				return nil, errors.New("compilation error: A identifier can’t go after this property. (-2740)")
			}
			if strings.Contains(script, "set linesOut to {}") {
				row1 := strings.Join([]string{
					"win-1", "Ghostty", "1",
					"tab-1", "TabOne", "1", "0",
					"term-1", "zsh", "1", "/Users/dev/same", "", "0",
				}, "\x1f")
				mu.Lock()
				isLaunched := launched
				mu.Unlock()
				if !isLaunched {
					return []byte(row1 + "\n"), nil
				}
				// Second tab has IDENTICAL CWD & title, and NO TTY (Ghostty 1.3.1)!
				row2 := strings.Join([]string{
					"win-1", "Ghostty", "1",
					"tab-2", "TabTwo", "2", "1",
					"term-2", "zsh", "1", "/Users/dev/same", "", "0",
				}, "\x1f")
				return []byte(row1 + "\n" + row2 + "\n"), nil
			}
			if strings.Contains(script, "set createdTerm to missing value") {
				// argv: -- launchType sourceTermID splitDir cwd title wrapCmd launchID
				if len(args) < 10 {
					t.Errorf("expected 7 launch argv args, got %v", args)
				}
				wrapCmd := args[8]
				launchID := args[9]
				mu.Lock()
				launched = true
				capturedCmd = wrapCmd
				capturedLaunch = launchID
				mu.Unlock()

				startMockWrapper(t, sockDir, "w2", wrapperMeta{
					ID:        "wrap-launched",
					LaunchID:  launchID,
					OuterTTY:  "/dev/ttys031",
					ChildPID:  3002,
					Cols:      80,
					Rows:      24,
					Title:     "zsh",
					Cwd:       "/Users/dev/same",
					StartedAt: 200,
				}, "launched")
				return []byte("term-2\x1f\n"), nil
			}
			return []byte("ok\n"), nil
		default:
			return nil, errors.New("unexpected command: " + name)
		}
	}

	ctx := t.Context()
	// Prime initial state.
	insts, err := b.ListInstances(ctx)
	if err != nil || len(insts) != 1 {
		t.Fatalf("initial ListInstances: %+v, %v", insts, err)
	}
	origWinID := insts[0].OSWindows[0].Tabs[0].Windows[0].ID

	// Launch a new tab on Ghostty 1.3.1.
	newWinID, err := b.LaunchWindow(ctx, DefaultTarget, backend.LaunchOptions{
		SourceWindowID: origWinID,
		Type:           "tab",
		Cwd:            "current",
	})
	if err != nil {
		t.Fatalf("LaunchWindow 1.3.1: %v", err)
	}
	if newWinID <= 0 || newWinID == origWinID {
		t.Fatalf("unexpected newWinID=%d (orig=%d)", newWinID, origWinID)
	}

	mu.Lock()
	gotCmd := capturedCmd
	gotLaunch := capturedLaunch
	mu.Unlock()
	if gotCmd != "/Users/js/.local/bin/kitty-bridge wrap" {
		t.Fatalf("wrapCmd passed to AppleScript = %q, want plain path without direct:", gotCmd)
	}
	if gotLaunch == "" {
		t.Fatal("expected non-empty launchID passed to AppleScript")
	}

	// Verify ListInstances bound wrap-launched deterministically to term-2 / tab-2.
	entry, err := b.resolveEntry(ctx, DefaultTarget, newWinID)
	if err != nil {
		t.Fatalf("resolveEntry(newWinID): %v", err)
	}
	if entry.ASTermID != "term-2" || entry.ASTabID != "tab-2" {
		t.Fatalf("expected deterministic 1.3.1 binding term-2/tab-2, got %+v", entry)
	}
}

func TestGhosttyLinuxLaunchHelperAndCapabilities(t *testing.T) {
	darwinCaps := backend.GhosttyCapabilitiesForOS("darwin")
	if !darwinCaps.ANSICapture || !darwinCaps.Scrollback || !darwinCaps.Colors || !darwinCaps.Graphics ||
		!darwinCaps.Scroll || !darwinCaps.Tabs || !darwinCaps.Splits || !darwinCaps.WindowTitle {
		t.Fatalf("unexpected darwin capabilities: %+v", darwinCaps)
	}

	linuxCaps := backend.GhosttyCapabilitiesForOS("linux")
	if !linuxCaps.ANSICapture || !linuxCaps.Scrollback || !linuxCaps.Colors || !linuxCaps.Graphics ||
		linuxCaps.Scroll || linuxCaps.Tabs || linuxCaps.Splits || !linuxCaps.WindowTitle {
		t.Fatalf("unexpected linux capabilities: %+v", linuxCaps)
	}

	argsWithCwd := buildLinuxGhosttyArgs("/usr/bin/kitty-bridge", "/home/dev/repo")
	wantWithCwd := "--working-directory=/home/dev/repo -e /usr/bin/kitty-bridge wrap"
	if strings.Join(argsWithCwd, " ") != wantWithCwd {
		t.Fatalf("buildLinuxGhosttyArgs(cwd) = %q, want %q", strings.Join(argsWithCwd, " "), wantWithCwd)
	}
	argsNoCwd := buildLinuxGhosttyArgs("/usr/bin/kitty-bridge", "")
	wantNoCwd := "-e /usr/bin/kitty-bridge wrap"
	if strings.Join(argsNoCwd, " ") != wantNoCwd {
		t.Fatalf("buildLinuxGhosttyArgs(no cwd) = %q, want %q", strings.Join(argsNoCwd, " "), wantNoCwd)
	}

	var (
		gotBin  string
		gotArgs []string
		gotEnv  []string
	)
	b := NewBackend()
	b.bridgeBin = "/usr/local/bin/kitty-bridge"
	b.lookPath = func(file string) (string, error) {
		if file != "ghostty" {
			return "", errors.New("unexpected binary")
		}
		return "/usr/bin/ghostty", nil
	}
	b.startDetached = func(name string, args []string, env []string) error {
		gotBin = name
		gotArgs = append([]string(nil), args...)
		gotEnv = append([]string(nil), env...)
		return nil
	}
	if err := b.launchLinuxGhostty("/home/dev/app", "launch-linux-42"); err != nil {
		t.Fatalf("launchLinuxGhostty: %v", err)
	}
	if gotBin != "/usr/bin/ghostty" {
		t.Fatalf("gotBin = %q", gotBin)
	}
	if strings.Join(gotArgs, " ") != "--working-directory=/home/dev/app -e /usr/local/bin/kitty-bridge wrap" {
		t.Fatalf("gotArgs = %v", gotArgs)
	}
	if getEnvValue(gotEnv, envLaunchID) != "launch-linux-42" {
		t.Fatalf("expected %s=launch-linux-42 in env", envLaunchID)
	}

	// FocusWindow when AppleScript is disabled (Linux behavior) succeeds for valid window, errors for missing.
	sockDir := shortTempSockDir(t)
	startMockWrapper(t, sockDir, "wlin", wrapperMeta{
		ID:        "wrap-linux",
		ChildPID:  4001,
		Cols:      80,
		Rows:      24,
		Title:     "bash",
		Cwd:       "/home/dev",
		StartedAt: 100,
	}, "linux-ok")
	b.sockDir = sockDir
	b.disableAppleScript = true
	b.run = func(_ context.Context, name string, _ ...string) ([]byte, error) {
		if name == "ps" {
			return []byte("4001 1 Ss /bin/bash\n"), nil
		}
		return nil, errors.New("unexpected")
	}
	insts, err := b.ListInstances(t.Context())
	if err != nil || len(insts) != 1 {
		t.Fatalf("ListInstances linux mock: %+v, %v", insts, err)
	}
	winID := insts[0].OSWindows[0].Tabs[0].Windows[0].ID
	if err := b.FocusWindow(t.Context(), DefaultTarget, winID); err != nil {
		t.Fatalf("FocusWindow on disabled AppleScript should succeed gracefully, got %v", err)
	}
	if err := b.FocusWindow(t.Context(), DefaultTarget, 9999); err == nil {
		t.Fatal("expected FocusWindow to fail for unknown window ID")
	}
}

func TestGhosttyCloseWindowAndTabOrder(t *testing.T) {
	// Subcase 1: Wrapper exits cleanly and Ghostty closes pane -> closeTerminalAS NOT called.
	t.Run("rpcClose_first_pane_closes_naturally", func(t *testing.T) {
		sockDir := shortTempSockDir(t)
		var (
			mu       sync.Mutex
			events   []string
			termGone bool
		)
		startRecordingMockWrapper(t, sockDir, "w1", wrapperMeta{
			ID:        "wrap-close-1",
			OuterTTY:  "/dev/ttys050",
			ChildPID:  5001,
			Cols:      80,
			Rows:      24,
			Title:     "zsh",
			Cwd:       "/tmp/a",
			StartedAt: 100,
		}, func(op string) {
			mu.Lock()
			events = append(events, "rpc:"+op)
			if op == rpcClose {
				termGone = true
			}
			mu.Unlock()
		})

		b := NewBackend()
		b.sockDir = sockDir
		b.closeWaitTimeout = 80 * time.Millisecond
		b.run = func(_ context.Context, name string, args ...string) ([]byte, error) {
			if name == "ps" {
				return []byte("5001 1 Ss /bin/zsh\n"), nil
			}
			if name == "lsof" {
				return nil, errors.New("skip")
			}
			if name == "osascript" {
				script := args[1]
				if strings.Contains(script, "set linesOut to {}") {
					mu.Lock()
					gone := termGone
					mu.Unlock()
					if gone {
						return []byte(""), nil
					}
					row := strings.Join([]string{
						"win-1", "Ghostty", "1",
						"tab-1", "Main", "1", "1",
						"term-1", "zsh", "1", "/tmp/a", "/dev/ttys050", "5001",
					}, "\x1f")
					return []byte(row + "\n"), nil
				}
				if strings.Contains(script, "close term") {
					mu.Lock()
					events = append(events, "as:close_term")
					mu.Unlock()
					return []byte("ok\n"), nil
				}
			}
			return []byte("ok\n"), nil
		}

		ctx := t.Context()
		insts, err := b.ListInstances(ctx)
		if err != nil || len(insts) != 1 {
			t.Fatalf("ListInstances: %+v, %v", insts, err)
		}
		winID := insts[0].OSWindows[0].Tabs[0].Windows[0].ID
		if err := b.CloseWindow(ctx, DefaultTarget, winID); err != nil {
			t.Fatalf("CloseWindow: %v", err)
		}
		mu.Lock()
		got := append([]string(nil), events...)
		mu.Unlock()
		joined := strings.Join(got, ",")
		if !strings.Contains(joined, "rpc:close") {
			t.Fatalf("expected rpc:close to be called, events=%v", got)
		}
		if strings.Contains(joined, "as:close_term") {
			t.Fatalf("closeTerminalAS should NOT be called when Ghostty closed pane naturally, events=%v", got)
		}
	})

	// Subcase 2: Ghostty terminal stays open (e.g. wait-after-command) -> rpcClose FIRST, then closeTerminalAS fallback.
	t.Run("rpcClose_then_closeTerminalAS_fallback", func(t *testing.T) {
		requireGhosttyAppleScript(t)
		sockDir := shortTempSockDir(t)
		var (
			mu     sync.Mutex
			events []string
		)
		startRecordingMockWrapper(t, sockDir, "w2", wrapperMeta{
			ID:        "wrap-close-2",
			OuterTTY:  "/dev/ttys051",
			ChildPID:  5002,
			Cols:      80,
			Rows:      24,
			Title:     "zsh",
			Cwd:       "/tmp/b",
			StartedAt: 100,
		}, func(op string) {
			if op == rpcClose {
				mu.Lock()
				events = append(events, "rpc:close")
				mu.Unlock()
			}
		})

		b := NewBackend()
		b.sockDir = sockDir
		b.closeWaitTimeout = 40 * time.Millisecond
		b.run = func(_ context.Context, name string, args ...string) ([]byte, error) {
			if name == "ps" {
				return []byte("5002 1 Ss /bin/zsh\n"), nil
			}
			if name == "lsof" {
				return nil, errors.New("skip")
			}
			if name == "osascript" {
				script := args[1]
				if strings.Contains(script, "set linesOut to {}") {
					// Simulate terminal staying open (wait-after-command = true).
					row := strings.Join([]string{
						"win-1", "Ghostty", "1",
						"tab-1", "Main", "1", "1",
						"term-2", "zsh", "1", "/tmp/b", "/dev/ttys051", "5002",
					}, "\x1f")
					return []byte(row + "\n"), nil
				}
				if strings.Contains(script, "close term") {
					mu.Lock()
					events = append(events, "as:close_term")
					mu.Unlock()
					return []byte("ok\n"), nil
				}
				if strings.Contains(script, "close tab") {
					mu.Lock()
					events = append(events, "as:close_tab")
					mu.Unlock()
					return []byte("ok\n"), nil
				}
			}
			return []byte("ok\n"), nil
		}

		ctx := t.Context()
		insts, err := b.ListInstances(ctx)
		if err != nil || len(insts) != 1 {
			t.Fatalf("ListInstances: %+v, %v", insts, err)
		}
		winID := insts[0].OSWindows[0].Tabs[0].Windows[0].ID
		tabID := insts[0].OSWindows[0].Tabs[0].ID

		if err := b.CloseWindow(ctx, DefaultTarget, winID); err != nil {
			t.Fatalf("CloseWindow fallback: %v", err)
		}
		mu.Lock()
		gotWin := append([]string(nil), events...)
		events = nil
		mu.Unlock()
		if strings.Join(gotWin, ",") != "rpc:close,as:close_term" {
			t.Fatalf("expected order [rpc:close, as:close_term], got %v", gotWin)
		}

		if err := b.CloseTab(ctx, DefaultTarget, tabID); err != nil {
			t.Fatalf("CloseTab fallback: %v", err)
		}
		mu.Lock()
		gotTab := append([]string(nil), events...)
		mu.Unlock()
		if strings.Join(gotTab, ",") != "rpc:close,as:close_tab" {
			t.Fatalf("expected order [rpc:close, as:close_tab], got %v", gotTab)
		}
	})
}

func startRecordingMockWrapper(t *testing.T, dir, name string, meta wrapperMeta, onOp func(op string)) string {
	t.Helper()
	sockPath := filepath.Join(dir, name+".sock")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = ln.Close()
		_ = os.Remove(sockPath)
	})
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				buf := make([]byte, 8192)
				n, rerr := c.Read(buf)
				if rerr != nil || n == 0 {
					return
				}
				line := string(buf[:n])
				switch {
				case strings.Contains(line, `"op":"meta"`):
					if onOp != nil {
						onOp(rpcMeta)
					}
					m := meta
					writeRPCResp(c, rpcResponse{OK: true, Meta: &m})
				case strings.Contains(line, `"op":"close"`):
					if onOp != nil {
						onOp(rpcClose)
					}
					writeRPCResp(c, rpcResponse{OK: true})
				default:
					writeRPCResp(c, rpcResponse{OK: true})
				}
			}(conn)
		}
	}()
	return sockPath
}

func TestGhosttyBackend13AndTCCFallback(t *testing.T) {
	requireGhosttyAppleScript(t)
	sockDir := shortTempSockDir(t)
	startMockWrapper(t, sockDir, "w1", wrapperMeta{
		ID:        "wrap-13",
		OuterTTY:  "/dev/ttys020",
		ChildPID:  2001,
		Cols:      90,
		Rows:      25,
		Title:     "shell",
		Cwd:       "/tmp/work",
		StartedAt: 100,
	}, "ok-13")

	// Case 1: AppleScript returns 1.3.x row (empty TTY) — matches via WorkingDir.
	b := NewBackend()
	b.sockDir = sockDir
	b.run = func(_ context.Context, name string, args ...string) ([]byte, error) {
		switch name {
		case "ps":
			return []byte("2001 1 Ss /bin/zsh\n"), nil
		case "lsof":
			return nil, errors.New("skip")
		case "osascript":
			row := strings.Join([]string{
				"win-13", "Ghostty", "1",
				"tab-13", "Work", "1", "1",
				"term-13", "shell", "1", "/tmp/work", "", "0",
			}, "\x1f")
			return []byte(row + "\n"), nil
		default:
			return nil, errors.New("unexpected")
		}
	}

	insts, err := b.ListInstances(t.Context())
	if err != nil || len(insts) != 1 || len(insts[0].OSWindows) != 1 {
		t.Fatalf("1.3.x fallback ListInstances failed: %+v, %v", insts, err)
	}
	if insts[0].OSWindows[0].Tabs[0].Title != "Work" {
		t.Fatalf("expected matched 1.3.x tab title 'Work', got %q", insts[0].OSWindows[0].Tabs[0].Title)
	}

	// Case 2: AppleScript fails completely (TCC denied) — synthetic fallback still exposes wrapper!
	b.run = func(_ context.Context, name string, _ ...string) ([]byte, error) {
		if name == "ps" {
			return []byte("2001 1 Ss /bin/zsh\n"), nil
		}
		return nil, errors.New("Not authorized to send Apple events to Ghostty")
	}
	insts, err = b.ListInstances(t.Context())
	if err != nil || len(insts) != 1 || len(insts[0].OSWindows) != 1 || len(insts[0].OSWindows[0].Tabs[0].Windows) != 1 {
		t.Fatalf("TCC-denied fallback failed: %+v, %v", insts, err)
	}
}

func TestInjectGhosttyShellIntegrationAndOSC7(t *testing.T) {
	resDir := t.TempDir()
	zshDir := filepath.Join(resDir, "shell-integration", "zsh")
	fishDir := filepath.Join(resDir, "shell-integration", "fish", "vendor_conf.d")
	bashDir := filepath.Join(resDir, "shell-integration", "bash")
	for _, d := range []string{zshDir, fishDir, bashDir} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	_ = os.WriteFile(filepath.Join(zshDir, ".zshenv"), []byte("# zsh\n"), 0o600)
	_ = os.WriteFile(filepath.Join(fishDir, "ghostty-shell-integration.fish"), []byte("# fish\n"), 0o600)
	_ = os.WriteFile(filepath.Join(bashDir, "ghostty.bash"), []byte("# bash\n"), 0o600)

	// Zsh preserves prior ZDOTDIR into GHOSTTY_ZSH_ZDOTDIR.
	env, extra := injectGhosttyShellIntegration("/bin/zsh", []string{
		"GHOSTTY_RESOURCES_DIR=" + resDir,
		"ZDOTDIR=/Users/me/.zsh",
	})
	if len(extra) != 0 {
		t.Fatalf("unexpected zsh extra args: %v", extra)
	}
	if getEnvValue(env, "ZDOTDIR") != zshDir || getEnvValue(env, "GHOSTTY_ZSH_ZDOTDIR") != "/Users/me/.zsh" {
		t.Fatalf("unexpected zsh env: %v", env)
	}

	// Fish prepends vendor_conf.d parent to XDG_DATA_DIRS.
	env, _ = injectGhosttyShellIntegration("/opt/homebrew/bin/fish", []string{
		"GHOSTTY_RESOURCES_DIR=" + resDir,
	})
	if !strings.HasPrefix(getEnvValue(env, "XDG_DATA_DIRS"), filepath.Join(resDir, "shell-integration", "fish")+":") {
		t.Fatalf("unexpected fish XDG_DATA_DIRS: %q", getEnvValue(env, "XDG_DATA_DIRS"))
	}

	// Homebrew bash gets POSIX inject; macOS /bin/bash is skipped.
	env, extra = injectGhosttyShellIntegration("/opt/homebrew/bin/bash", []string{
		"GHOSTTY_RESOURCES_DIR=" + resDir,
	})
	if getEnvValue(env, "GHOSTTY_BASH_INJECT") != "1" || len(extra) != 1 || extra[0] != "--posix" {
		t.Fatalf("unexpected homebrew bash inject: env=%v extra=%v", env, extra)
	}

	// OSC 7 URL decoding.
	if got := parseOSC7Path("file://my-mac.local/Users/dev/my%20repo"); got != "/Users/dev/my repo" {
		t.Fatalf("parseOSC7Path = %q", got)
	}
}

func TestGhosttyScrollAction(t *testing.T) {
	for _, tc := range []struct {
		in   any
		want string
	}{
		{"page_up", "scroll_page_up"},
		{"page_down", "scroll_page_down"},
		{"home", "scroll_to_top"},
		{"start", "scroll_to_top"},
		{"end", "scroll_to_bottom"},
		{-10, "scroll_page_lines:-10"},
		{4, "scroll_page_lines:4"},
		{0, ""},
	} {
		got, err := ghosttyScrollAction(tc.in)
		if err != nil || got != tc.want {
			t.Fatalf("ghosttyScrollAction(%v) = %q, %v; want %q", tc.in, got, err, tc.want)
		}
	}
	if _, err := ghosttyScrollAction("sideways"); err == nil {
		t.Fatal("expected error for invalid scroll action")
	}
}

func startMockWrapper(t *testing.T, dir, name string, meta wrapperMeta, screenText string) string {
	t.Helper()
	sockPath := filepath.Join(dir, name+".sock")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = ln.Close()
		_ = os.Remove(sockPath)
	})
	var mu sync.Mutex
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				buf := make([]byte, 8192)
				n, rerr := c.Read(buf)
				if rerr != nil || n == 0 {
					return
				}
				line := string(buf[:n])
				mu.Lock()
				defer mu.Unlock()
				switch {
				case strings.Contains(line, `"op":"meta"`):
					m := meta
					writeRPCResp(c, rpcResponse{OK: true, Meta: &m})
				case strings.Contains(line, `"op":"get_text"`):
					writeRPCResp(c, rpcResponse{OK: true, Text: screenText})
				case strings.Contains(line, `"op":"get_colors"`):
					writeRPCResp(c, rpcResponse{OK: true, Colors: &backend.ThemeColors{Background: "#1e1e2e", Foreground: "#cdd6f4"}})
				case strings.Contains(line, `"op":"set_title"`):
					meta.TitleOverride = "Renamed"
					writeRPCResp(c, rpcResponse{OK: true})
				default:
					writeRPCResp(c, rpcResponse{OK: true})
				}
			}(conn)
		}
	}()
	return sockPath
}
