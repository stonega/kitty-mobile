package ghostty

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"

	"charm.land/cvt"
	"github.com/charmbracelet/x/ansi"
	"github.com/stonega/kitty-mobile/server/internal/backend"
	"golang.org/x/term"
)

// WrapOptions configures a `kitty-bridge wrap` PTY proxy session.
// Zero values use sensible defaults from the current process environment.
type WrapOptions struct {
	Command           string
	Args              []string
	IsCustom          bool // true when explicit `-- <cmd>` was passed
	SockDir           string
	Stdin             *os.File
	Stdout            *os.File
	OuterTTY          string
	LaunchID          string
	Cols              int
	Rows              int
	CellWidthPx       float64
	CellHeightPx      float64
	Cwd               string
	Env               []string
	NoRawMode         bool
	ColorProbeTimeout time.Duration
}

// ParseWrapArgs splits arguments after `kitty-bridge wrap`.
// Usage: `kitty-bridge wrap [-- <command> [args...]]`.
func ParseWrapArgs(args []string) (cmd string, cmdArgs []string, isCustom bool) {
	if len(args) > 0 && args[0] == "--" {
		args = args[1:]
	}
	if len(args) == 0 {
		return "", nil, false
	}
	return args[0], args[1:], true
}

// RunWrap runs the `kitty-bridge wrap` PTY proxy until the wrapped child exits
// and returns the child's exit status code.
func RunWrap(args []string) int {
	cmdName, cmdArgs, isCustom := ParseWrapArgs(args)
	opts := WrapOptions{
		Command:  cmdName,
		Args:     cmdArgs,
		IsCustom: isCustom,
		Stdin:    os.Stdin,
		Stdout:   os.Stdout,
	}
	sess, err := StartWrapSession(opts)
	if err != nil {
		fmt.Fprintf(os.Stderr, "kitty-bridge wrap: %v\n", err)
		return 1
	}
	return sess.Wait()
}

// WrapSession represents a live PTY-proxied Ghostty terminal session.
type WrapSession struct {
	sockPath string
	master   *os.File
	stdout   *os.File
	cmd      *exec.Cmd
	listener net.Listener

	emuMu sync.Mutex
	emu   *cvt.Emulator
	gfx   *graphicsTracker

	writeMu  sync.Mutex
	stdoutMu sync.Mutex

	colorsMu sync.RWMutex
	colors   *backend.ThemeColors

	metaMu         sync.RWMutex
	meta           wrapperMeta
	bracketedPaste bool

	stdinFd     int
	savedState  *term.State
	restoreOnce sync.Once

	stopCh   chan struct{}
	stopOnce sync.Once
	ioDone   chan struct{}
}

// SocketPath returns the active Unix socket path for this wrap session.
func (s *WrapSession) SocketPath() string {
	return s.sockPath
}

// ChildPID returns the PID of the wrapped shell/command.
func (s *WrapSession) ChildPID() int {
	s.metaMu.RLock()
	defer s.metaMu.RUnlock()
	return s.meta.ChildPID
}

// StartWrapSession spawns the wrapped command inside a PTY, starts the
// in-memory VT emulator and per-session Unix control socket, and begins
// proxying I/O. Call Wait() to block until the child exits and clean up.
func StartWrapSession(opts WrapOptions) (*WrapSession, error) {
	sockDir := opts.SockDir
	if sockDir == "" {
		var err error
		sockDir, err = DefaultSocketDir()
		if err != nil {
			return nil, err
		}
	}
	if err := os.MkdirAll(sockDir, 0o700); err != nil {
		return nil, fmt.Errorf("create ghostty socket dir: %w", err)
	}
	_ = os.Chmod(sockDir, 0o700)

	stdin := opts.Stdin
	stdout := opts.Stdout

	outerTTY := opts.OuterTTY
	if outerTTY == "" && stdin != nil {
		outerTTY = getTTYPath(int(stdin.Fd()))
	}
	if outerTTY == "" && stdout != nil {
		outerTTY = getTTYPath(int(stdout.Fd()))
	}

	cols, rows := opts.Cols, opts.Rows
	if stdin != nil && term.IsTerminal(int(stdin.Fd())) {
		if c, r, _, err := getWinSize(int(stdin.Fd())); err == nil && c > 0 && r > 0 {
			if cols <= 0 {
				cols = c
			}
			if rows <= 0 {
				rows = r
			}
		}
	}
	if cols <= 0 {
		cols = 80
	}
	if rows <= 0 {
		rows = 24
	}

	master, slave, _, err := openPTY()
	if err != nil {
		return nil, err
	}
	cleanupPTY := true
	defer func() {
		if cleanupPTY {
			_ = master.Close()
			_ = slave.Close()
		}
	}()

	cellW, cellH := syncInitialWinSize(master, stdin, cols, rows)
	if opts.CellWidthPx > 0 {
		cellW = opts.CellWidthPx
	}
	if opts.CellHeightPx > 0 {
		cellH = opts.CellHeightPx
	}

	cwd := opts.Cwd
	if cwd == "" {
		cwd, _ = os.Getwd()
	}

	launchID := strings.TrimSpace(opts.LaunchID)
	if launchID == "" {
		if opts.Env != nil {
			launchID = strings.TrimSpace(getEnvValue(opts.Env, envLaunchID))
		} else {
			launchID = strings.TrimSpace(os.Getenv(envLaunchID))
		}
	}

	cmd, cmdline, err := buildWrappedCommand(opts, cwd)
	if err != nil {
		return nil, err
	}
	cmd.Stdin = slave
	cmd.Stdout = slave
	cmd.Stderr = slave
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Setsid:  true,
		Setctty: true,
		Ctty:    0,
	}

	var rnd [6]byte
	_, _ = rand.Read(rnd[:])
	wrapID := fmt.Sprintf("%d-%s", os.Getpid(), hex.EncodeToString(rnd[:]))
	sockPath := filepath.Join(sockDir, wrapID+".sock")

	listener, err := net.Listen("unix", sockPath)
	if err != nil {
		return nil, fmt.Errorf("listen %s: %w", sockPath, err)
	}
	_ = os.Chmod(sockPath, 0o600)

	emu := cvt.NewEmulator(cols, rows)
	emu.SetScrollbackSize(cvt.DefaultScrollbackSize)
	emu.SetCellSize(max(1, int(math.Round(cellW))), max(1, int(math.Round(cellH))))
	gfx := newGraphicsTracker(cellW, cellH)

	sess := &WrapSession{
		sockPath: sockPath,
		master:   master,
		stdout:   stdout,
		cmd:      cmd,
		listener: listener,
		emu:      emu,
		gfx:      gfx,
		stdinFd:  -1,
		stopCh:   make(chan struct{}),
		ioDone:   make(chan struct{}),
		meta: wrapperMeta{
			ID:         wrapID,
			LaunchID:   launchID,
			OuterTTY:   outerTTY,
			WrapperPID: os.Getpid(),
			Cols:       cols,
			Rows:       rows,
			Title:      filepath.Base(cmd.Path),
			Cwd:        cwd,
			Cmdline:    cmdline,
			StartedAt:  time.Now().UnixNano(),
		},
	}

	// Register VT callbacks. Callbacks run inside emu.Write (holding emuMu)
	// and must only acquire metaMu — never emuMu.
	emu.SetCallbacks(cvt.Callbacks{
		Title: func(title string) {
			sess.metaMu.Lock()
			sess.meta.Title = title
			sess.metaMu.Unlock()
		},
		WorkingDirectory: func(raw string) {
			if parsed := parseOSC7Path(raw); parsed != "" {
				sess.metaMu.Lock()
				sess.meta.Cwd = parsed
				sess.metaMu.Unlock()
			}
		},
		AltScreen: func(on bool) {
			sess.metaMu.Lock()
			sess.meta.AltScreen = on
			sess.metaMu.Unlock()
		},
		Bell: func() {
			sess.metaMu.Lock()
			sess.meta.Bell = true
			sess.metaMu.Unlock()
		},
		EnableMode: func(mode ansi.Mode) {
			if mode == ansi.ModeBracketedPaste {
				sess.metaMu.Lock()
				sess.bracketedPaste = true
				sess.metaMu.Unlock()
			}
		},
		DisableMode: func(mode ansi.Mode) {
			if mode == ansi.ModeBracketedPaste {
				sess.metaMu.Lock()
				sess.bracketedPaste = false
				sess.metaMu.Unlock()
			}
		},
	})

	// CRITICAL: Always drain the emulator's response pipe so emu.Write never
	// blocks on DSR/DA/OSC queries and never double-answers Ghostty's outer PTY.
	go func() {
		_, _ = io.Copy(io.Discard, emu)
	}()

	// Put outer stdin into raw mode and probe live terminal theme colors via
	// OSC 10/11/12 + OSC 4(0..15) + DA1 sentinel right BEFORE spawning the
	// child shell. Any non-response user keystrokes typed during the brief
	// probe are buffered and forwarded to the child PTY once spawned.
	var initialInput []byte
	if !opts.NoRawMode && stdin != nil && term.IsTerminal(int(stdin.Fd())) {
		if st, err := term.MakeRaw(int(stdin.Fd())); err == nil {
			sess.stdinFd = int(stdin.Fd())
			sess.savedState = st
			if stdout != nil {
				probed, leftover := probeTerminalColors(int(stdin.Fd()), stdout, opts.ColorProbeTimeout)
				if probed != nil {
					sess.colorsMu.Lock()
					sess.colors = probed
					sess.colorsMu.Unlock()
				}
				initialInput = leftover
			}
		}
	}

	if err := cmd.Start(); err != nil {
		sess.restoreTerminal()
		_ = listener.Close()
		_ = os.Remove(sockPath)
		_ = emu.Close()
		return nil, fmt.Errorf("start wrapped command %q: %w", cmd.Path, err)
	}
	cleanupPTY = false
	_ = slave.Close()

	sess.metaMu.Lock()
	sess.meta.ChildPID = cmd.Process.Pid
	sess.metaMu.Unlock()

	if len(initialInput) > 0 {
		_ = sess.writeToMaster(initialInput)
	}

	// Serve control socket RPCs.
	go sess.serveRPC()

	// Always handle termination signals (SIGINT/SIGTERM/SIGHUP) so the child is
	// signalled and Wait()+Close() remove the socket and restore raw mode;
	// also handle SIGWINCH when attached to a TTY.
	sigStdinFd := -1
	sigIsTTY := false
	if stdin != nil {
		sigStdinFd = int(stdin.Fd())
		sigIsTTY = term.IsTerminal(sigStdinFd)
	}
	go sess.handleSignals(sigStdinFd, sigIsTTY)

	// Pump PTY master -> VT emulator + graphics tracker -> outer stdout.
	// CRITICAL: Inspect/decode Kitty Graphics Protocol APC G chunks BEFORE
	// forwarding to outer Ghostty stdout so Ghostty cannot unlink a t=t temp
	// file before wrap has read it.
	go func() {
		defer close(sess.ioDone)
		buf := make([]byte, 32*1024)
		for {
			n, rerr := master.Read(buf)
			if n > 0 {
				chunk := buf[:n]
				sess.emuMu.Lock()
				sess.gfx.processOutput(sess.emu, chunk)
				sess.emuMu.Unlock()

				if stdout != nil {
					sess.stdoutMu.Lock()
					_, _ = stdout.Write(chunk)
					sess.stdoutMu.Unlock()
				}

				sess.metaMu.Lock()
				sess.meta.Activity = true
				sess.metaMu.Unlock()
			}
			if rerr != nil {
				return
			}
		}
	}()

	// Pump outer stdin -> PTY master.
	// When the outer PTY or pipe closes (EOF/EIO, e.g. Ghostty closed the pane),
	// forward SIGHUP to the child process group so the shell exits promptly and
	// Wait()+Close() remove the wrapper socket immediately.
	if stdin != nil {
		hupOnEOF := shouldSignalChildOnStdinClose(stdin)
		go func() {
			buf := make([]byte, 4096)
			for {
				n, rerr := stdin.Read(buf)
				if n > 0 {
					_ = sess.writeToMaster(buf[:n])
				}
				if rerr != nil {
					if hupOnEOF || !errors.Is(rerr, io.EOF) {
						sess.signalChildHangup()
					}
					return
				}
			}
		}()
	}

	return sess, nil
}

// Wait blocks until the wrapped child exits, tears down the socket and PTY,
// restores raw mode if enabled, and returns the child's exit code.
func (s *WrapSession) Wait() int {
	err := s.cmd.Wait()
	// Give the master reader a brief moment to flush trailing child output.
	select {
	case <-s.ioDone:
	case <-time.After(150 * time.Millisecond):
	}
	s.Close()
	if err == nil {
		return 0
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		return exitErr.ExitCode()
	}
	return 1
}

// Close stops the RPC listener, removes the Unix socket, closes the PTY and
// emulator, and restores the outer terminal state.
func (s *WrapSession) Close() {
	s.stopOnce.Do(func() {
		close(s.stopCh)
		if s.listener != nil {
			_ = s.listener.Close()
		}
		if s.sockPath != "" {
			_ = os.Remove(s.sockPath)
		}
		if s.master != nil {
			_ = s.master.Close()
		}
		s.emuMu.Lock()
		if s.emu != nil {
			_ = s.emu.Close()
		}
		s.emuMu.Unlock()
		s.restoreTerminal()
	})
}

func (s *WrapSession) restoreTerminal() {
	s.restoreOnce.Do(func() {
		if s.savedState != nil && s.stdinFd >= 0 {
			_ = term.Restore(s.stdinFd, s.savedState)
		}
	})
}

func shouldSignalChildOnStdinClose(stdin *os.File) bool {
	if stdin == nil {
		return false
	}
	if term.IsTerminal(int(stdin.Fd())) {
		return true
	}
	fi, err := stdin.Stat()
	if err != nil {
		return false
	}
	// Signal on pipe close (e.g. outer PTY proxy pipe or tests), but avoid
	// killing non-interactive runs invoked with `< /dev/null` or a regular file.
	return fi.Mode()&os.ModeNamedPipe != 0
}

func (s *WrapSession) signalChildHangup() {
	select {
	case <-s.stopCh:
		return
	default:
	}
	if s.cmd == nil || s.cmd.Process == nil {
		return
	}
	pid := s.cmd.Process.Pid
	if err := syscall.Kill(-pid, syscall.SIGHUP); err != nil {
		_ = s.cmd.Process.Signal(syscall.SIGHUP)
	}
}

func (s *WrapSession) writeToMaster(data []byte) error {
	if len(data) == 0 {
		return nil
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.master.Write(data)
	return err
}

func (s *WrapSession) handleSignals(stdinFd int, isTTY bool) {
	sigCh := make(chan os.Signal, 4)
	if isTTY {
		signal.Notify(sigCh, syscall.SIGWINCH, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	} else {
		signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	}
	defer signal.Stop(sigCh)
	for {
		select {
		case <-s.stopCh:
			return
		case sig := <-sigCh:
			switch sig {
			case syscall.SIGWINCH:
				if !isTTY || stdinFd < 0 {
					continue
				}
				c, r, ws, err := getWinSize(stdinFd)
				if err == nil && c > 0 && r > 0 {
					_ = setWinSize(int(s.master.Fd()), ws)
					cw, ch := cellSizeFromWinsize(ws)
					s.emuMu.Lock()
					s.emu.Resize(c, r)
					s.emu.SetCellSize(max(1, int(math.Round(cw))), max(1, int(math.Round(ch))))
					s.gfx.setCellSize(cw, ch)
					s.emuMu.Unlock()
					s.metaMu.Lock()
					s.meta.Cols = c
					s.meta.Rows = r
					s.metaMu.Unlock()
				}
			case syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP:
				if s.cmd != nil && s.cmd.Process != nil {
					sysSig, ok := sig.(syscall.Signal)
					if ok {
						if err := syscall.Kill(-s.cmd.Process.Pid, sysSig); err != nil {
							_ = s.cmd.Process.Signal(sysSig)
						}
					} else {
						_ = s.cmd.Process.Signal(sig)
					}
				}
			}
		}
	}
}

func (s *WrapSession) serveRPC() {
	for {
		conn, err := s.listener.Accept()
		if err != nil {
			return
		}
		go s.handleRPCConn(conn)
	}
}

func (s *WrapSession) handleRPCConn(conn net.Conn) {
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))

	reader := bufio.NewReaderSize(conn, 64*1024)
	line, err := reader.ReadBytes('\n')
	if err != nil {
		return
	}
	var req rpcRequest
	if err := json.Unmarshal(line, &req); err != nil {
		writeRPCResp(conn, rpcResponse{OK: false, Error: "invalid request json"})
		return
	}

	switch req.Op {
	case rpcMeta:
		s.metaMu.RLock()
		metaCopy := s.meta
		s.metaMu.RUnlock()
		writeRPCResp(conn, rpcResponse{OK: true, Meta: &metaCopy})

	case rpcGetText:
		text := s.snapshotText(req.Extent, req.ANSI, req.Cursor)
		writeRPCResp(conn, rpcResponse{OK: true, Text: text})

	case rpcGetColors:
		s.colorsMu.RLock()
		colorsCopy := cloneThemeColors(s.colors)
		s.colorsMu.RUnlock()
		writeRPCResp(conn, rpcResponse{OK: true, Colors: colorsCopy})

	case rpcGetGraphics:
		s.emuMu.Lock()
		rev, gfx := s.gfx.snapshot(s.emu)
		s.emuMu.Unlock()
		if req.HasKnownRev && rev == req.KnownRevision {
			writeRPCResp(conn, rpcResponse{OK: true, Revision: rev, Unchanged: true})
			return
		}
		writeRPCResp(conn, rpcResponse{OK: true, Revision: rev, Graphics: gfx})

	case rpcSendText:
		data := s.formatSendText(req.Text, req.BracketedPaste)
		if err := s.writeToMaster(data); err != nil {
			writeRPCResp(conn, rpcResponse{OK: false, Error: err.Error()})
			return
		}
		s.clearAttention()
		writeRPCResp(conn, rpcResponse{OK: true})

	case rpcSendKey:
		seq, err := EncodeKittyKeys(req.Keys)
		if err != nil {
			writeRPCResp(conn, rpcResponse{OK: false, Error: err.Error()})
			return
		}
		if err := s.writeToMaster(seq); err != nil {
			writeRPCResp(conn, rpcResponse{OK: false, Error: err.Error()})
			return
		}
		s.clearAttention()
		writeRPCResp(conn, rpcResponse{OK: true})

	case rpcSetTitle:
		s.metaMu.Lock()
		s.meta.TitleOverride = req.Title
		s.metaMu.Unlock()
		s.emitOuterTitle(req.Title)
		writeRPCResp(conn, rpcResponse{OK: true})

	case rpcClear:
		s.emuMu.Lock()
		s.emu.ClearScrollback()
		s.emuMu.Unlock()
		writeRPCResp(conn, rpcResponse{OK: true})

	case rpcClose:
		if s.cmd != nil && s.cmd.Process != nil {
			if err := syscall.Kill(-s.cmd.Process.Pid, syscall.SIGHUP); err != nil {
				_ = s.cmd.Process.Signal(syscall.SIGTERM)
			}
		}
		writeRPCResp(conn, rpcResponse{OK: true})

	default:
		writeRPCResp(conn, rpcResponse{OK: false, Error: fmt.Sprintf("unknown op %q", req.Op)})
	}
}

func (s *WrapSession) isBracketedPasteEnabled() bool {
	s.metaMu.RLock()
	defer s.metaMu.RUnlock()
	return s.bracketedPaste
}

func (s *WrapSession) formatSendText(text, mode string) []byte {
	wrapPaste := false
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "yes":
		wrapPaste = true
	case "auto":
		wrapPaste = strings.Contains(text, "\n") && s.isBracketedPasteEnabled()
	}
	if !wrapPaste {
		return []byte(text)
	}
	// Strip embedded bracketed-paste end sequences to prevent paste breakout.
	sanitized := strings.ReplaceAll(text, "\x1b[201~", "")
	wrapped := make([]byte, 0, len(sanitized)+12)
	wrapped = append(wrapped, "\x1b[200~"...)
	wrapped = append(wrapped, sanitized...)
	wrapped = append(wrapped, "\x1b[201~"...)
	return wrapped
}

func sanitizeOSC2Title(title string) string {
	var b strings.Builder
	b.Grow(len(title))
	for _, r := range title {
		if r < 0x20 || r == 0x7f || (r >= 0x80 && r <= 0x9f) {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

func (s *WrapSession) emitOuterTitle(title string) {
	if s.stdout == nil {
		return
	}
	clean := sanitizeOSC2Title(title)
	seq := "\x1b]2;" + clean + "\x07"
	s.stdoutMu.Lock()
	_, _ = s.stdout.Write([]byte(seq))
	s.stdoutMu.Unlock()
}

func (s *WrapSession) clearAttention() {
	s.metaMu.Lock()
	s.meta.Bell = false
	s.meta.Activity = false
	s.metaMu.Unlock()
}

func (s *WrapSession) snapshotText(extent string, ansiMode, includeCursor bool) string {
	if extent == "" {
		extent = "screen"
	}
	s.emuMu.Lock()
	defer s.emuMu.Unlock()

	var viewport string
	if ansiMode {
		viewport = s.emu.Render()
	} else {
		viewport = s.emu.String()
	}
	viewport = strings.ReplaceAll(viewport, "\r\n", "\n")

	var text string
	if extent == "all" && !s.emu.IsAltScreen() {
		if sb := s.emu.Scrollback(); sb != nil && sb.Len() > 0 {
			lines := sb.Lines()
			var b strings.Builder
			for _, line := range lines {
				if ansiMode {
					b.WriteString(line.Render())
				} else {
					b.WriteString(line.String())
				}
				b.WriteByte('\n')
			}
			b.WriteString(viewport)
			text = b.String()
		} else {
			text = viewport
		}
	} else {
		text = viewport
	}

	if ansiMode && includeCursor && extent == "screen" {
		pos := s.emu.CursorPosition()
		vis := "\x1b[?25h"
		if s.emu.CursorHidden() {
			vis = "\x1b[?25l"
		}
		text = strings.TrimSuffix(text, "\n") + fmt.Sprintf("\x1b[%d;%dH%s", pos.Y+1, pos.X+1, vis)
	}
	return text
}

func writeRPCResp(conn net.Conn, resp rpcResponse) {
	payload, err := json.Marshal(resp)
	if err != nil {
		return
	}
	payload = append(payload, '\n')
	_, _ = conn.Write(payload)
}

func parseOSC7Path(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if strings.HasPrefix(raw, "file://") {
		u, err := url.Parse(raw)
		if err == nil && u.Path != "" {
			if decoded, derr := url.PathUnescape(u.Path); derr == nil && decoded != "" {
				return decoded
			}
			return u.Path
		}
	}
	if strings.HasPrefix(raw, "/") {
		return raw
	}
	return ""
}

func resolveDefaultShell() string {
	if sh := strings.TrimSpace(os.Getenv("SHELL")); sh != "" {
		if _, err := os.Stat(sh); err == nil {
			return sh
		}
	}
	if runtime.GOOS == "darwin" {
		if _, err := os.Stat("/bin/zsh"); err == nil {
			return "/bin/zsh"
		}
	}
	return "/bin/sh"
}

func buildWrappedCommand(opts WrapOptions, cwd string) (*exec.Cmd, []string, error) {
	env := opts.Env
	if env == nil {
		env = os.Environ()
	} else {
		env = append([]string(nil), env...)
	}
	// Strip KITTY_BRIDGE_LAUNCH_ID so nested shells/commands don't inherit it.
	env = unsetEnvValue(env, envLaunchID)

	if opts.IsCustom && opts.Command != "" {
		path := opts.Command
		if !filepath.IsAbs(path) {
			resolved, err := exec.LookPath(path)
			if err != nil {
				return nil, nil, fmt.Errorf("lookup %q: %w", path, err)
			}
			path = resolved
		}
		cmd := exec.Command(path, opts.Args...)
		cmd.Dir = cwd
		cmd.Env = env
		cmdline := append([]string{path}, opts.Args...)
		return cmd, cmdline, nil
	}

	shellPath := opts.Command
	if shellPath == "" {
		shellPath = resolveDefaultShell()
	}
	base := filepath.Base(shellPath)
	args := []string{"-" + base}
	args = append(args, opts.Args...)

	env, extraArgs := injectGhosttyShellIntegration(shellPath, env)
	if len(extraArgs) > 0 {
		args = append(args, extraArgs...)
	}

	cmd := &exec.Cmd{
		Path: shellPath,
		Args: args,
		Dir:  cwd,
		Env:  env,
	}
	cmdline := append([]string{shellPath}, opts.Args...)
	return cmd, cmdline, nil
}

// injectGhosttyShellIntegration preserves Ghostty's automatic shell integration
// (OSC 7 CWD, OSC 133 prompt marks, cursor shape, sudo/ssh wrappers) when
// Ghostty launches `kitty-bridge wrap` via `command = ...`.
func injectGhosttyShellIntegration(shellPath string, env []string) ([]string, []string) {
	resDir := getEnvValue(env, "GHOSTTY_RESOURCES_DIR")
	if resDir == "" {
		return env, nil
	}
	base := filepath.Base(shellPath)
	switch base {
	case "zsh":
		zshDir := filepath.Join(resDir, "shell-integration", "zsh")
		if info, err := os.Stat(filepath.Join(zshDir, ".zshenv")); err == nil && info.Mode().IsRegular() {
			if curZdot, ok := lookupEnvValue(env, "ZDOTDIR"); ok && curZdot != zshDir {
				env = setEnvValue(env, "GHOSTTY_ZSH_ZDOTDIR", curZdot)
			}
			env = setEnvValue(env, "ZDOTDIR", zshDir)
		}
	case "fish":
		fishDir := filepath.Join(resDir, "shell-integration", "fish")
		fishScript := filepath.Join(fishDir, "vendor_conf.d", "ghostty-shell-integration.fish")
		if info, err := os.Stat(fishScript); err == nil && info.Mode().IsRegular() {
			curXDG := getEnvValue(env, "XDG_DATA_DIRS")
			if curXDG == "" {
				env = setEnvValue(env, "XDG_DATA_DIRS", fishDir+":/usr/local/share:/usr/share")
			} else if !strings.Contains(":"+curXDG+":", ":"+fishDir+":") {
				env = setEnvValue(env, "XDG_DATA_DIRS", fishDir+":"+curXDG)
			}
		}
	case "bash":
		// Skip macOS system /bin/bash (3.2), which Ghostty does not auto-inject.
		if runtime.GOOS == "darwin" && shellPath == "/bin/bash" {
			return env, nil
		}
		bashScript := filepath.Join(resDir, "shell-integration", "bash", "ghostty.bash")
		if info, err := os.Stat(bashScript); err == nil && info.Mode().IsRegular() {
			if prevEnv, ok := lookupEnvValue(env, "ENV"); ok && prevEnv != bashScript {
				env = setEnvValue(env, "GHOSTTY_BASH_ENV", prevEnv)
			}
			env = setEnvValue(env, "ENV", bashScript)
			env = setEnvValue(env, "GHOSTTY_BASH_INJECT", "1")
			return env, []string{"--posix"}
		}
	}
	return env, nil
}

func lookupEnvValue(env []string, key string) (string, bool) {
	prefix := key + "="
	for i := len(env) - 1; i >= 0; i-- {
		if strings.HasPrefix(env[i], prefix) {
			return env[i][len(prefix):], true
		}
	}
	return "", false
}

func getEnvValue(env []string, key string) string {
	v, _ := lookupEnvValue(env, key)
	return v
}

func setEnvValue(env []string, key, val string) []string {
	prefix := key + "="
	entry := prefix + val
	for i := range env {
		if strings.HasPrefix(env[i], prefix) {
			env[i] = entry
			return env
		}
	}
	return append(env, entry)
}

func unsetEnvValue(env []string, key string) []string {
	prefix := key + "="
	out := make([]string, 0, len(env))
	for _, e := range env {
		if strings.HasPrefix(e, prefix) {
			continue
		}
		out = append(out, e)
	}
	return out
}
