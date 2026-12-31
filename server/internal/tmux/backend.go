package tmux

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/backend"
)

const (
	SocketPrefix = backend.TmuxPrefix // "tmux:"

	fieldSep = "\x1f"

	listPanesFormat = "#{session_id}" + fieldSep +
		"#{session_name}" + fieldSep +
		"#{session_attached}" + fieldSep +
		"#{window_id}" + fieldSep +
		"#{window_name}" + fieldSep +
		"#{window_active}" + fieldSep +
		"#{window_layout}" + fieldSep +
		"#{pane_id}" + fieldSep +
		"#{pane_title}" + fieldSep +
		"#{pane_current_path}" + fieldSep +
		"#{pane_width}" + fieldSep +
		"#{pane_height}" + fieldSep +
		"#{pane_pid}" + fieldSep +
		"#{pane_current_command}" + fieldSep +
		"#{pane_active}" + fieldSep +
		"#{alternate_on}" + fieldSep +
		"#{window_bell_flag}" + fieldSep +
		"#{window_activity_flag}"

	cursorFormat = "#{cursor_x}" + fieldSep + "#{cursor_y}" + fieldSep + "#{cursor_flag}"
)

var (
	paneIDRe    = regexp.MustCompile(`^%([0-9]+)$`)
	windowIDRe  = regexp.MustCompile(`^@([0-9]+)$`)
	sessionIDRe = regexp.MustCompile(`^\$([0-9]+)$`)
)

// Runner executes an external command without a shell and returns stdout.
type Runner func(ctx context.Context, name string, args ...string) ([]byte, error)

// LookPathFunc resolves an executable in PATH.
type LookPathFunc func(file string) (string, error)

// Backend implements backend.Backend by driving local tmux server sockets.
type Backend struct {
	tmuxBin             string
	run                 Runner
	lookPath            LookPathFunc
	socketDirs          []string // optional override for tests
	disableGhosttyFocus bool
}

// NewBackend creates a TmuxBackend using the system tmux binary.
func NewBackend() *Backend {
	return &Backend{
		tmuxBin:  "tmux",
		run:      defaultRunner,
		lookPath: exec.LookPath,
	}
}

var _ backend.Backend = (*Backend)(nil)

func defaultRunner(ctx context.Context, name string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	return cmd.Output()
}

func (b *Backend) Name() string {
	return "tmux"
}

func (b *Backend) Capabilities() backend.Capabilities {
	return backend.TmuxCapabilities()
}

// ParsePaneID converts a tmux pane ID ("%0", "%1", ...) to a positive integer (1, 2, ...).
func ParsePaneID(raw string) (int, error) {
	m := paneIDRe.FindStringSubmatch(strings.TrimSpace(raw))
	if m == nil {
		return 0, fmt.Errorf("invalid tmux pane id %q", raw)
	}
	n, err := strconv.Atoi(m[1])
	if err != nil || n < 0 {
		return 0, fmt.Errorf("invalid tmux pane id %q", raw)
	}
	return n + 1, nil
}

// FormatPaneID converts a positive integer ID (1, 2, ...) back to a tmux pane ID ("%0", "%1", ...).
func FormatPaneID(id int) (string, error) {
	if id <= 0 {
		return "", fmt.Errorf("invalid window id %d", id)
	}
	return fmt.Sprintf("%%%d", id-1), nil
}

// ParseWindowID converts a tmux window ID ("@0", "@1", ...) to a positive integer (1, 2, ...).
func ParseWindowID(raw string) (int, error) {
	m := windowIDRe.FindStringSubmatch(strings.TrimSpace(raw))
	if m == nil {
		return 0, fmt.Errorf("invalid tmux window id %q", raw)
	}
	n, err := strconv.Atoi(m[1])
	if err != nil || n < 0 {
		return 0, fmt.Errorf("invalid tmux window id %q", raw)
	}
	return n + 1, nil
}

// FormatWindowID converts a positive integer tab ID (1, 2, ...) back to a tmux window ID ("@0", "@1", ...).
func FormatWindowID(id int) (string, error) {
	if id <= 0 {
		return "", fmt.Errorf("invalid tab id %d", id)
	}
	return fmt.Sprintf("@%d", id-1), nil
}

// ParseSessionID converts a tmux session ID ("$0", "$1", ...) to a positive integer (1, 2, ...).
func ParseSessionID(raw string) (int, error) {
	m := sessionIDRe.FindStringSubmatch(strings.TrimSpace(raw))
	if m == nil {
		return 0, fmt.Errorf("invalid tmux session id %q", raw)
	}
	n, err := strconv.Atoi(m[1])
	if err != nil || n < 0 {
		return 0, fmt.Errorf("invalid tmux session id %q", raw)
	}
	return n + 1, nil
}

// FormatSessionID converts a positive integer OSWindow ID (1, 2, ...) back to a tmux session ID ("$0", "$1", ...).
func FormatSessionID(id int) (string, error) {
	if id <= 0 {
		return "", fmt.Errorf("invalid session id %d", id)
	}
	return fmt.Sprintf("$%d", id-1), nil
}

func (b *Backend) hasTmux() bool {
	if b.lookPath == nil {
		return true
	}
	_, err := b.lookPath(b.tmuxBin)
	return err == nil
}

func (b *Backend) candidateSocketDirs() []string {
	if b.socketDirs != nil {
		return b.socketDirs
	}
	uid := os.Getuid()
	suffix := fmt.Sprintf("tmux-%d", uid)
	seen := make(map[string]bool)
	var dirs []string
	add := func(d string) {
		d = filepath.Clean(d)
		if d == "" || d == "." || seen[d] {
			return
		}
		seen[d] = true
		dirs = append(dirs, d)
	}
	if tmpDir := strings.TrimSpace(os.Getenv("TMUX_TMPDIR")); tmpDir != "" {
		add(filepath.Join(tmpDir, suffix))
	}
	add(filepath.Join("/tmp", suffix))
	if osTmp := strings.TrimSpace(os.TempDir()); osTmp != "" {
		add(filepath.Join(osTmp, suffix))
	}
	return dirs
}

func isUnixSocket(path string) bool {
	if path == "" || strings.ContainsRune(path, 0) {
		return false
	}
	fi, err := os.Stat(path)
	return err == nil && fi.Mode()&os.ModeSocket != 0
}

func (b *Backend) candidateSockets(ctx context.Context) []string {
	seen := make(map[string]bool)
	var sockets []string
	add := func(p string) {
		p = strings.TrimSpace(p)
		if p == "" || strings.ContainsRune(p, 0) {
			return
		}
		p = filepath.Clean(p)
		if seen[p] || !isUnixSocket(p) {
			return
		}
		seen[p] = true
		sockets = append(sockets, p)
	}

	// Check current $TMUX socket first when running inside tmux.
	if envTmux := strings.TrimSpace(os.Getenv("TMUX")); envTmux != "" {
		if sock, _, ok := strings.Cut(envTmux, ","); ok {
			add(sock)
		}
	}

	for _, dir := range b.candidateSocketDirs() {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, e := range entries {
			add(filepath.Join(dir, e.Name()))
		}
	}

	// Fallback: ask default tmux server for its socket path if nothing was found in standard dirs.
	if len(sockets) == 0 && b.socketDirs == nil {
		probeCtx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
		out, err := b.run(probeCtx, b.tmuxBin, "display-message", "-p", "#{socket_path}")
		cancel()
		if err == nil {
			add(string(out))
		}
	}

	sort.Strings(sockets)
	return sockets
}

func (b *Backend) isLiveSocket(ctx context.Context, sockPath string) bool {
	probeCtx, cancel := context.WithTimeout(ctx, 750*time.Millisecond)
	defer cancel()
	out, err := b.run(probeCtx, b.tmuxBin, "-S", sockPath, "list-sessions", "-F", "#{session_id}")
	if err != nil {
		return false
	}
	return strings.TrimSpace(string(out)) != ""
}

// Discover returns prefixed routing keys ("tmux:<socket-path>") for all live tmux servers.
func (b *Backend) Discover(ctx context.Context) ([]string, error) {
	if !b.hasTmux() {
		return nil, nil
	}
	candidates := b.candidateSockets(ctx)
	var live []string
	for _, sock := range candidates {
		if b.isLiveSocket(ctx, sock) {
			live = append(live, SocketPrefix+sock)
		}
	}
	return live, nil
}

func parseTargetSocket(target string) (string, error) {
	if !strings.HasPrefix(target, SocketPrefix) {
		return "", errors.New("socket not found or not allowed")
	}
	raw := strings.TrimPrefix(target, SocketPrefix)
	if raw == "" || strings.ContainsRune(raw, 0) {
		return "", errors.New("socket not found or not allowed")
	}
	return raw, nil
}

// ValidateTarget checks that target has the "tmux:" prefix and points to an
// existing, allowed tmux server socket in the discovered socket locations.
func (b *Backend) ValidateTarget(target string) bool {
	if !b.hasTmux() {
		return false
	}
	raw, err := parseTargetSocket(target)
	if err != nil {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	for _, cand := range b.candidateSockets(ctx) {
		if cand == raw {
			return true
		}
	}
	return false
}

func (b *Backend) validateAndExtractSocket(target string) (string, error) {
	if !b.ValidateTarget(target) {
		return "", errors.New("socket not found or not allowed")
	}
	return parseTargetSocket(target)
}

// parseListPanes parses the output of `tmux list-panes -a -F <listPanesFormat>`
// into backend.OSWindow hierarchy.
func parseListPanes(raw string, procTable map[int]procInfo) []backend.OSWindow {
	type tabBuilder struct {
		tab backend.Tab
	}
	type sessBuilder struct {
		osw      backend.OSWindow
		tabOrder []int
		tabs     map[int]*tabBuilder
	}

	var sessOrder []int
	sessions := make(map[int]*sessBuilder)

	for line := range strings.SplitSeq(raw, "\n") {
		if line == "" {
			continue
		}
		parts := strings.Split(line, fieldSep)
		if len(parts) < 18 {
			continue
		}
		sessID, err := ParseSessionID(parts[0])
		if err != nil {
			continue
		}
		sessName := parts[1]
		sessAttached := parts[2] != "" && parts[2] != "0"

		winID, err := ParseWindowID(parts[3])
		if err != nil {
			continue
		}
		winName := parts[4]
		winActive := parts[5] == "1"
		winLayout := parts[6]

		paneID, err := ParsePaneID(parts[7])
		if err != nil {
			continue
		}
		paneTitle := strings.TrimSpace(parts[8])
		paneCwd := parts[9]
		paneWidth, _ := strconv.Atoi(parts[10])
		paneHeight, _ := strconv.Atoi(parts[11])
		panePID, _ := strconv.Atoi(parts[12])
		paneCmd := strings.TrimSpace(parts[13])
		paneActive := parts[14] == "1"
		altOn := parts[15] == "1"
		bellFlag := parts[16] == "1"
		activityFlag := parts[17] == "1"

		if paneTitle == "" {
			if winName != "" {
				paneTitle = winName
			} else {
				paneTitle = paneCmd
			}
		}

		sb, ok := sessions[sessID]
		if !ok {
			sb = &sessBuilder{
				osw: backend.OSWindow{
					ID:        sessID,
					IsActive:  sessAttached,
					IsFocused: sessAttached,
				},
				tabs: make(map[int]*tabBuilder),
			}
			sessions[sessID] = sb
			sessOrder = append(sessOrder, sessID)
		}

		tb, ok := sb.tabs[winID]
		if !ok {
			tb = &tabBuilder{
				tab: backend.Tab{
					ID:        winID,
					Title:     winName,
					IsActive:  winActive,
					IsFocused: sessAttached && winActive,
					Layout:    winLayout,
				},
			}
			sb.tabs[winID] = tb
			sb.tabOrder = append(sb.tabOrder, winID)
		}

		cmdline, fg := paneProcesses(procTable, panePID, paneCwd, paneCmd)
		tb.tab.Windows = append(tb.tab.Windows, backend.Window{
			ID:                    paneID,
			Title:                 paneTitle,
			Cwd:                   paneCwd,
			Columns:               paneWidth,
			Lines:                 paneHeight,
			PID:                   panePID,
			Cmdline:               cmdline,
			ForegroundProcesses:   fg,
			IsActive:              paneActive,
			IsFocused:             sessAttached && winActive && paneActive,
			InAlternateScreen:     altOn,
			NeedsAttention:        bellFlag,
			HasActivitySinceFocus: activityFlag,
			SessionName:           sessName,
		})
	}

	osWindows := make([]backend.OSWindow, 0, len(sessOrder))
	for _, sid := range sessOrder {
		sb := sessions[sid]
		tabs := make([]backend.Tab, 0, len(sb.tabOrder))
		for _, tid := range sb.tabOrder {
			tabs = append(tabs, sb.tabs[tid].tab)
		}
		sb.osw.Tabs = tabs
		osWindows = append(osWindows, sb.osw)
	}
	return osWindows
}

func (b *Backend) listOSWindowsForSocket(ctx context.Context, sockPath string, procTable map[int]procInfo) ([]backend.OSWindow, error) {
	out, err := b.run(ctx, b.tmuxBin, "-S", sockPath, "list-panes", "-a", "-F", listPanesFormat)
	if err != nil {
		return nil, err
	}
	return parseListPanes(string(out), procTable), nil
}

// ListInstances discovers live tmux servers and returns their session/window/pane hierarchy.
func (b *Backend) ListInstances(ctx context.Context) ([]backend.Instance, error) {
	if !b.hasTmux() {
		return nil, nil
	}
	sockets := b.candidateSockets(ctx)
	if len(sockets) == 0 {
		return nil, nil
	}
	procTable := b.snapshotProcesses(ctx)

	instances := make([]backend.Instance, 0, len(sockets))
	for _, sock := range sockets {
		osWins, err := b.listOSWindowsForSocket(ctx, sock, procTable)
		if err != nil || len(osWins) == 0 {
			continue
		}
		caps := backend.TmuxCapabilities()
		name := filepath.Base(sock)
		if name == "" || name == "." || name == "/" {
			name = "default"
		}
		instances = append(instances, backend.Instance{
			Socket:       SocketPrefix + sock,
			Name:         "tmux-" + name,
			Backend:      "tmux",
			Capabilities: &caps,
			OSWindows:    osWins,
		})
	}
	return instances, nil
}

// GetWindowMeta fetches metadata for a specific pane ID on a tmux server.
func (b *Backend) GetWindowMeta(ctx context.Context, socket string, id int) (*backend.Window, error) {
	sockPath, err := b.validateAndExtractSocket(socket)
	if err != nil {
		return nil, err
	}
	if _, err := FormatPaneID(id); err != nil {
		return nil, err
	}
	procTable := b.snapshotProcesses(ctx)
	osWins, err := b.listOSWindowsForSocket(ctx, sockPath, procTable)
	if err != nil {
		return nil, err
	}
	for _, osw := range osWins {
		for _, tab := range osw.Tabs {
			for i := range tab.Windows {
				if tab.Windows[i].ID == id {
					w := tab.Windows[i]
					return &w, nil
				}
			}
		}
	}
	return nil, fmt.Errorf("window id %d not found on %s", id, socket)
}

// synthesizeCursorEscapes parses "#{cursor_x}\x1f#{cursor_y}\x1f#{cursor_flag}"
// and builds the ANSI CUP + DECTCEM sequence needed by xterm.js and clickable links.
func synthesizeCursorEscapes(raw string) (string, bool) {
	parts := strings.Split(strings.TrimSpace(raw), fieldSep)
	if len(parts) < 3 {
		return "", false
	}
	cx, err1 := strconv.Atoi(parts[0])
	cy, err2 := strconv.Atoi(parts[1])
	if err1 != nil || err2 != nil || cx < 0 || cy < 0 {
		return "", false
	}
	vis := "\x1b[?25h"
	if parts[2] == "0" {
		vis = "\x1b[?25l"
	}
	return fmt.Sprintf("\x1b[%d;%dH%s", cy+1, cx+1, vis), true
}

// GetText captures screen or scrollback text for a tmux pane, synthesizing
// cursor position and visibility escapes for live ANSI snapshots.
func (b *Backend) GetText(ctx context.Context, socket string, id int, extent string, ansi, cursor bool) (string, error) {
	sockPath, err := b.validateAndExtractSocket(socket)
	if err != nil {
		return "", err
	}
	paneID, err := FormatPaneID(id)
	if err != nil {
		return "", err
	}
	if extent == "" {
		extent = "screen"
	}

	args := []string{"-S", sockPath, "capture-pane", "-p"}
	if ansi {
		args = append(args, "-e")
	}
	if extent == "all" {
		args = append(args, "-S", "-")
	}
	args = append(args, "-t", paneID)

	out, err := b.run(ctx, b.tmuxBin, args...)
	if err != nil {
		return "", fmt.Errorf("tmux capture-pane %s: %w", paneID, err)
	}
	text := string(out)

	if ansi && cursor && extent == "screen" {
		cursorOut, cErr := b.run(ctx, b.tmuxBin, "-S", sockPath, "display-message", "-p", "-t", paneID, cursorFormat)
		if cErr == nil {
			if seq, ok := synthesizeCursorEscapes(string(cursorOut)); ok {
				text = strings.TrimSuffix(text, "\n") + seq
			}
		}
	}
	return text, nil
}

// SendText delivers UTF-8 text to a tmux pane safely, handling leading dashes
// and multi-line bracketed paste without clobbering the default paste buffer.
func (b *Backend) SendText(ctx context.Context, socket string, id int, text string, bracketedPaste string) error {
	if text == "" {
		return nil
	}
	sockPath, err := b.validateAndExtractSocket(socket)
	if err != nil {
		return err
	}
	paneID, err := FormatPaneID(id)
	if err != nil {
		return err
	}

	usePasteBuffer := strings.Contains(text, "\n") && (bracketedPaste == "auto" || bracketedPaste == "yes")
	if usePasteBuffer {
		var rnd [6]byte
		_, _ = rand.Read(rnd[:])
		bufName := "km-" + hex.EncodeToString(rnd[:])
		if _, err := b.run(ctx, b.tmuxBin, "-S", sockPath, "set-buffer", "-b", bufName, "--", text); err == nil {
			_, pasteErr := b.run(ctx, b.tmuxBin, "-S", sockPath, "paste-buffer", "-p", "-d", "-b", bufName, "-t", paneID)
			if pasteErr == nil {
				return nil
			}
			_, _ = b.run(ctx, b.tmuxBin, "-S", sockPath, "delete-buffer", "-b", bufName)
		}
	}

	// A standalone ";" argv token is parsed by tmux as a command separator even
	// after "--" with -l. Send its hex byte directly via -H 3b instead.
	if text == ";" {
		if _, err := b.run(ctx, b.tmuxBin, "-S", sockPath, "send-keys", "-t", paneID, "-H", "3b"); err != nil {
			return fmt.Errorf("tmux send-keys hex semicolon %s: %w", paneID, err)
		}
		return nil
	}

	_, err = b.run(ctx, b.tmuxBin, "-S", sockPath, "send-keys", "-t", paneID, "-l", "--", text)
	if err != nil {
		return fmt.Errorf("tmux send-keys literal %s: %w", paneID, err)
	}
	return nil
}

// SendKey translates Kitty key specifications and sends them to a tmux pane.
func (b *Backend) SendKey(ctx context.Context, socket string, id int, keys []string) error {
	sockPath, err := b.validateAndExtractSocket(socket)
	if err != nil {
		return err
	}
	paneID, err := FormatPaneID(id)
	if err != nil {
		return err
	}
	translated, err := TranslateKittyKeys(keys)
	if err != nil {
		return err
	}
	if len(translated) == 0 {
		return nil
	}
	args := append([]string{"-S", sockPath, "send-keys", "-t", paneID, "--"}, translated...)
	if _, err := b.run(ctx, b.tmuxBin, args...); err != nil {
		return fmt.Errorf("tmux send-keys %s: %w", paneID, err)
	}
	return nil
}

// FocusWindow selects the tmux window and pane, and best-effort focuses a
// matching Ghostty terminal on macOS if running.
func (b *Backend) FocusWindow(ctx context.Context, socket string, id int) error {
	sockPath, err := b.validateAndExtractSocket(socket)
	if err != nil {
		return err
	}
	paneID, err := FormatPaneID(id)
	if err != nil {
		return err
	}
	if _, err := b.run(ctx, b.tmuxBin, "-S", sockPath, "select-window", "-t", paneID); err != nil {
		return fmt.Errorf("tmux select-window %s: %w", paneID, err)
	}
	if _, err := b.run(ctx, b.tmuxBin, "-S", sockPath, "select-pane", "-t", paneID); err != nil {
		return fmt.Errorf("tmux select-pane %s: %w", paneID, err)
	}
	b.focusGhosttyBestEffort(sockPath, paneID)
	return nil
}

// CloseWindow kills a tmux pane by integer ID.
func (b *Backend) CloseWindow(ctx context.Context, socket string, id int) error {
	sockPath, err := b.validateAndExtractSocket(socket)
	if err != nil {
		return err
	}
	paneID, err := FormatPaneID(id)
	if err != nil {
		return err
	}
	if _, err := b.run(ctx, b.tmuxBin, "-S", sockPath, "kill-pane", "-t", paneID); err != nil {
		return fmt.Errorf("tmux kill-pane %s: %w", paneID, err)
	}
	return nil
}

func (b *Backend) resolveLaunchCwd(ctx context.Context, sockPath, targetPane, cwd string, hasTargetFlag bool) string {
	cwd = strings.TrimSpace(cwd)
	if cwd == "" {
		return ""
	}
	if cwd != "current" {
		return cwd
	}
	// Translate Kitty's special cwd="current" keyword to tmux's pane path.
	if targetPane == "" {
		return ""
	}
	if hasTargetFlag {
		return "#{pane_current_path}"
	}
	out, err := b.run(ctx, b.tmuxBin, "-S", sockPath, "display-message", "-p", "-t", targetPane, "#{pane_current_path}")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// LaunchWindow creates a new tmux pane (split), window (tab), or session (os-window)
// and returns the new pane's positive integer ID.
func (b *Backend) LaunchWindow(ctx context.Context, socket string, opts backend.LaunchOptions) (int, error) {
	sockPath, err := b.validateAndExtractSocket(socket)
	if err != nil {
		return 0, err
	}

	var targetPane string
	if opts.SourceWindowID > 0 {
		targetPane, err = FormatPaneID(opts.SourceWindowID)
		if err != nil {
			return 0, err
		}
	}

	launchType := opts.Type
	if launchType == "" {
		launchType = "window"
	}

	var args []string
	setPaneTitleAfter := false
	switch launchType {
	case "tab":
		args = []string{"-S", sockPath, "new-window", "-P", "-F", "#{pane_id}"}
		if targetPane != "" {
			args = append(args, "-t", targetPane)
		}
		if cwd := b.resolveLaunchCwd(ctx, sockPath, targetPane, opts.Cwd, targetPane != ""); cwd != "" {
			args = append(args, "-c", cwd)
		}
		if opts.Title != "" {
			args = append(args, "-n", opts.Title)
		}
	case "os-window":
		args = []string{"-S", sockPath, "new-session", "-d", "-P", "-F", "#{pane_id}"}
		if cwd := b.resolveLaunchCwd(ctx, sockPath, targetPane, opts.Cwd, false); cwd != "" {
			args = append(args, "-c", cwd)
		}
		if opts.Title != "" {
			args = append(args, "-n", opts.Title)
		}
	case "window":
		if targetPane == "" && opts.Location == "" {
			args = []string{"-S", sockPath, "new-window", "-P", "-F", "#{pane_id}"}
			if cwd := b.resolveLaunchCwd(ctx, sockPath, "", opts.Cwd, false); cwd != "" {
				args = append(args, "-c", cwd)
			}
			if opts.Title != "" {
				args = append(args, "-n", opts.Title)
			}
		} else {
			args = []string{"-S", sockPath, "split-window", "-P", "-F", "#{pane_id}"}
			switch opts.Location {
			case "vsplit":
				args = append(args, "-h")
			default: // "hsplit" or ""
				args = append(args, "-v")
			}
			if targetPane != "" {
				args = append(args, "-t", targetPane)
			}
			if cwd := b.resolveLaunchCwd(ctx, sockPath, targetPane, opts.Cwd, targetPane != ""); cwd != "" {
				args = append(args, "-c", cwd)
			}
			if opts.Title != "" {
				setPaneTitleAfter = true
			}
		}
	default:
		return 0, fmt.Errorf("unsupported launch type %q", launchType)
	}

	out, err := b.run(ctx, b.tmuxBin, args...)
	if err != nil {
		return 0, fmt.Errorf("tmux launch %s: %w", launchType, err)
	}
	rawPaneID := strings.TrimSpace(string(out))
	newID, err := ParsePaneID(rawPaneID)
	if err != nil {
		return 0, fmt.Errorf("decode tmux launched pane id %q: %w", rawPaneID, err)
	}
	if setPaneTitleAfter && opts.Title != "" {
		_, _ = b.run(ctx, b.tmuxBin, "-S", sockPath, "select-pane", "-t", rawPaneID, "-T", opts.Title)
	}
	return newID, nil
}

// FocusTab selects a tmux window by its mapped positive integer ID.
func (b *Backend) FocusTab(ctx context.Context, socket string, id int) error {
	sockPath, err := b.validateAndExtractSocket(socket)
	if err != nil {
		return err
	}
	winID, err := FormatWindowID(id)
	if err != nil {
		return err
	}
	if _, err := b.run(ctx, b.tmuxBin, "-S", sockPath, "select-window", "-t", winID); err != nil {
		return fmt.Errorf("tmux select-window %s: %w", winID, err)
	}
	return nil
}

// CloseTab kills a tmux window by its mapped positive integer ID.
func (b *Backend) CloseTab(ctx context.Context, socket string, id int) error {
	sockPath, err := b.validateAndExtractSocket(socket)
	if err != nil {
		return err
	}
	winID, err := FormatWindowID(id)
	if err != nil {
		return err
	}
	if _, err := b.run(ctx, b.tmuxBin, "-S", sockPath, "kill-window", "-t", winID); err != nil {
		return fmt.Errorf("tmux kill-window %s: %w", winID, err)
	}
	return nil
}

// SetWindowTitle sets the tmux pane title.
func (b *Backend) SetWindowTitle(ctx context.Context, socket string, id int, title string) error {
	sockPath, err := b.validateAndExtractSocket(socket)
	if err != nil {
		return err
	}
	paneID, err := FormatPaneID(id)
	if err != nil {
		return err
	}
	if _, err := b.run(ctx, b.tmuxBin, "-S", sockPath, "select-pane", "-t", paneID, "-T", title); err != nil {
		return fmt.Errorf("tmux select-pane -T %s: %w", paneID, err)
	}
	return nil
}

func (b *Backend) inCopyMode(ctx context.Context, sockPath, paneID string) bool {
	out, err := b.run(ctx, b.tmuxBin, "-S", sockPath, "display-message", "-p", "-t", paneID, "#{pane_in_mode}")
	if err != nil {
		return false
	}
	return strings.TrimSpace(string(out)) == "1"
}

// ScrollWindow scrolls a tmux pane via copy-mode commands.
func (b *Backend) ScrollWindow(ctx context.Context, socket string, id int, amount any) error {
	sockPath, err := b.validateAndExtractSocket(socket)
	if err != nil {
		return err
	}
	paneID, err := FormatPaneID(id)
	if err != nil {
		return err
	}
	if _, err := backend.NormalizeScrollAmount(amount); err != nil {
		return err
	}

	switch v := amount.(type) {
	case string:
		switch strings.ToLower(strings.TrimSpace(v)) {
		case "page_up":
			if _, err := b.run(ctx, b.tmuxBin, "-S", sockPath, "copy-mode", "-t", paneID); err != nil {
				return fmt.Errorf("tmux copy-mode %s: %w", paneID, err)
			}
			_, err = b.run(ctx, b.tmuxBin, "-S", sockPath, "send-keys", "-t", paneID, "-X", "page-up")
			return err
		case "page_down":
			if !b.inCopyMode(ctx, sockPath, paneID) {
				return nil
			}
			_, err = b.run(ctx, b.tmuxBin, "-S", sockPath, "send-keys", "-t", paneID, "-X", "page-down")
			return err
		case "home", "start":
			if _, err := b.run(ctx, b.tmuxBin, "-S", sockPath, "copy-mode", "-t", paneID); err != nil {
				return fmt.Errorf("tmux copy-mode %s: %w", paneID, err)
			}
			_, err = b.run(ctx, b.tmuxBin, "-S", sockPath, "send-keys", "-t", paneID, "-X", "history-top")
			return err
		case "end":
			if !b.inCopyMode(ctx, sockPath, paneID) {
				return nil
			}
			_, err = b.run(ctx, b.tmuxBin, "-S", sockPath, "send-keys", "-t", paneID, "-X", "cancel")
			return err
		}
	default:
		delta, err := scrollIntDelta(amount)
		if err != nil {
			return err
		}
		if delta == 0 {
			return nil
		}
		if delta < 0 {
			if _, err := b.run(ctx, b.tmuxBin, "-S", sockPath, "copy-mode", "-t", paneID); err != nil {
				return fmt.Errorf("tmux copy-mode %s: %w", paneID, err)
			}
			_, err = b.run(ctx, b.tmuxBin, "-S", sockPath, "send-keys", "-t", paneID, "-X", "-N", strconv.Itoa(-delta), "scroll-up")
			return err
		}
		if !b.inCopyMode(ctx, sockPath, paneID) {
			return nil
		}
		_, err = b.run(ctx, b.tmuxBin, "-S", sockPath, "send-keys", "-t", paneID, "-X", "-N", strconv.Itoa(delta), "scroll-down")
		return err
	}
	return fmt.Errorf("unsupported scroll amount %v", amount)
}

func scrollIntDelta(amount any) (int, error) {
	switch v := amount.(type) {
	case int:
		return v, nil
	case int8:
		return int(v), nil
	case int16:
		return int(v), nil
	case int32:
		return int(v), nil
	case int64:
		return int(v), nil
	case uint:
		return int(v), nil
	case uint8:
		return int(v), nil
	case uint16:
		return int(v), nil
	case uint32:
		return int(v), nil
	case uint64:
		return int(v), nil
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) || math.Trunc(v) != v {
			return 0, errors.New("invalid scroll amount: must be an integer")
		}
		return int(v), nil
	case json.Number:
		n, err := v.Int64()
		if err != nil {
			return 0, errors.New("invalid scroll amount: must be an integer")
		}
		return int(n), nil
	default:
		return 0, fmt.Errorf("invalid scroll amount type %T", amount)
	}
}

// GetColors is not supported by tmux.
func (b *Backend) GetColors(_ context.Context, _ string, _ int) (*backend.ThemeColors, error) {
	return nil, backend.ErrUnsupported
}

// WatchGraphics is a no-op for tmux (inline graphics capture is Kitty-only).
func (b *Backend) WatchGraphics(_ context.Context, _ string, _ int, _ func(*backend.Graphics) error) {
}
