package ghostty

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/backend"
)

const (
	SocketPrefix  = backend.GhosttyPrefix // "ghostty:"
	DefaultTarget = SocketPrefix + "local"

	asDialectAuto = iota
	asDialectV14
	asDialectV13
)

type launchBinding struct {
	termID    string
	createdAt time.Time
}

// Runner executes an external command without a shell and returns stdout.
type Runner func(ctx context.Context, name string, args ...string) ([]byte, error)

type liveWrapper struct {
	SockPath string
	Meta     wrapperMeta
}

type termEntry struct {
	ID       int
	WrapID   string
	SockPath string
	OuterTTY string
	ASTermID string
	ASTabID  string
	ASWinID  string
	ChildPID int
	Cwd      string
}

// Backend implements backend.Backend for native, tmux-free Ghostty sessions
// managed by `kitty-bridge wrap` + macOS Ghostty AppleScript (and Linux CLI launch).
type Backend struct {
	sockDir            string
	run                Runner
	bridgeBin          string // optional override for tests; defaults to os.Executable()
	wrapCommand        string // optional override for tests; defaults to FormatWrapCommandValue(bridgeBin, "")
	lookPath           func(string) (string, error)
	startDetached      func(name string, args []string, env []string) error
	disableAppleScript bool
	launchPollTimeout    time.Duration
	closeWaitTimeout     time.Duration
	graphicsPollInterval time.Duration

	mu             sync.Mutex
	asDialect      int
	winIDByKey     map[string]int
	winKeyByID     map[int]string
	nextWinID      int
	tabIDByKey     map[string]int
	tabKeyByID     map[int]string
	nextTabID      int
	oswIDByKey     map[string]int
	oswKeyByID     map[int]string
	nextOSWID      int
	entries        map[int]termEntry
	tabASTarget    map[int]string
	launchTermByID map[string]launchBinding // launchID -> ASTermID
	wrapTermByID   map[string]launchBinding // wrapID -> ASTermID
}

// NewBackend creates a GhosttyBackend using the default per-user socket dir
// and system osascript/ps/lsof binaries.
func NewBackend() *Backend {
	dir, _ := DefaultSocketDir()
	return &Backend{
		sockDir:           dir,
		run:               defaultRunner,
		launchPollTimeout: 3 * time.Second,
		closeWaitTimeout:  400 * time.Millisecond,
		winIDByKey:        make(map[string]int),
		winKeyByID:        make(map[int]string),
		nextWinID:         1,
		tabIDByKey:        make(map[string]int),
		tabKeyByID:        make(map[int]string),
		nextTabID:         1,
		oswIDByKey:        make(map[string]int),
		oswKeyByID:        make(map[int]string),
		nextOSWID:         1,
		entries:           make(map[int]termEntry),
		tabASTarget:       make(map[int]string),
		launchTermByID:    make(map[string]launchBinding),
		wrapTermByID:      make(map[string]launchBinding),
	}
}

var _ backend.Backend = (*Backend)(nil)

func defaultRunner(ctx context.Context, name string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	return cmd.Output()
}

func defaultStartDetached(name string, args []string, env []string) error {
	cmd := exec.Command(name, args...)
	cmd.Env = env
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() {
		_ = cmd.Wait()
	}()
	return nil
}

func buildLinuxGhosttyArgs(bridgeBin, cwd string) []string {
	var args []string
	if strings.TrimSpace(cwd) != "" {
		args = append(args, "--working-directory="+cwd)
	}
	args = append(args, "-e", bridgeBin, "wrap")
	return args
}

func (b *Backend) launchLinuxGhostty(cwd, launchID string) error {
	lookPathFn := b.lookPath
	if lookPathFn == nil {
		lookPathFn = exec.LookPath
	}
	ghosttyBin, err := lookPathFn("ghostty")
	if err != nil {
		return fmt.Errorf("ghostty binary not found in PATH: %w", err)
	}
	bridgeBin := b.resolveBridgeBin()
	args := buildLinuxGhosttyArgs(bridgeBin, cwd)
	env := os.Environ()
	if launchID != "" {
		env = setEnvValue(env, envLaunchID, launchID)
	}
	startFn := b.startDetached
	if startFn == nil {
		startFn = defaultStartDetached
	}
	if err := startFn(ghosttyBin, args, env); err != nil {
		return fmt.Errorf("launch ghostty: %w", err)
	}
	return nil
}

func (b *Backend) getASDialect() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.asDialect
}

func (b *Backend) setASDialect(d int) {
	b.mu.Lock()
	b.asDialect = d
	b.mu.Unlock()
}

func (b *Backend) resolveBridgeBin() string {
	if strings.TrimSpace(b.bridgeBin) != "" {
		return strings.TrimSpace(b.bridgeBin)
	}
	if exe, err := os.Executable(); err == nil && strings.TrimSpace(exe) != "" {
		return exe
	}
	return "kitty-bridge"
}

func (b *Backend) resolveWrapCommand() string {
	if strings.TrimSpace(b.wrapCommand) != "" {
		return strings.TrimSpace(b.wrapCommand)
	}
	return FormatLaunchCommand(b.resolveBridgeBin())
}

func newLaunchID() string {
	var rnd [12]byte
	_, _ = rand.Read(rnd[:])
	return fmt.Sprintf("%d-%s", os.Getpid(), hex.EncodeToString(rnd[:]))
}

func (b *Backend) recordLaunchBinding(launchID, termID string) {
	if launchID == "" || termID == "" {
		return
	}
	b.mu.Lock()
	if b.launchTermByID == nil {
		b.launchTermByID = make(map[string]launchBinding)
	}
	b.launchTermByID[launchID] = launchBinding{termID: termID, createdAt: time.Now()}
	b.mu.Unlock()
}

func (b *Backend) recordWrapTermBinding(wrapID, termID string) {
	if wrapID == "" || termID == "" {
		return
	}
	b.mu.Lock()
	if b.wrapTermByID == nil {
		b.wrapTermByID = make(map[string]launchBinding)
	}
	b.wrapTermByID[wrapID] = launchBinding{termID: termID, createdAt: time.Now()}
	b.mu.Unlock()
}

func (b *Backend) lookupBoundTermID(launchID, wrapID string) string {
	b.mu.Lock()
	defer b.mu.Unlock()
	if launchID != "" {
		if lb, ok := b.launchTermByID[launchID]; ok && lb.termID != "" {
			return lb.termID
		}
	}
	if wrapID != "" {
		if wb, ok := b.wrapTermByID[wrapID]; ok && wb.termID != "" {
			return wb.termID
		}
	}
	return ""
}

func (b *Backend) pruneBindings(liveLaunchIDs, liveWrapIDs map[string]bool) {
	cutoff := time.Now().Add(-30 * time.Second)
	b.mu.Lock()
	for id, lb := range b.launchTermByID {
		if !liveLaunchIDs[id] && lb.createdAt.Before(cutoff) {
			delete(b.launchTermByID, id)
		}
	}
	for id, wb := range b.wrapTermByID {
		if !liveWrapIDs[id] && wb.createdAt.Before(cutoff) {
			delete(b.wrapTermByID, id)
		}
	}
	b.mu.Unlock()
}

func (b *Backend) Name() string {
	return "ghostty"
}

func (b *Backend) Capabilities() backend.Capabilities {
	return backend.GhosttyCapabilities()
}

func (b *Backend) getOrAssignWinID(key string) int {
	b.mu.Lock()
	defer b.mu.Unlock()
	if id, ok := b.winIDByKey[key]; ok {
		return id
	}
	id := b.nextWinID
	b.nextWinID++
	b.winIDByKey[key] = id
	b.winKeyByID[id] = key
	return id
}

func (b *Backend) getOrAssignTabID(key string) int {
	b.mu.Lock()
	defer b.mu.Unlock()
	if id, ok := b.tabIDByKey[key]; ok {
		return id
	}
	id := b.nextTabID
	b.nextTabID++
	b.tabIDByKey[key] = id
	b.tabKeyByID[id] = key
	return id
}

func (b *Backend) getOrAssignOSWID(key string) int {
	b.mu.Lock()
	defer b.mu.Unlock()
	if id, ok := b.oswIDByKey[key]; ok {
		return id
	}
	id := b.nextOSWID
	b.nextOSWID++
	b.oswIDByKey[key] = id
	b.oswKeyByID[id] = key
	return id
}

func (b *Backend) socketDir() string {
	if b.sockDir != "" {
		return b.sockDir
	}
	dir, _ := DefaultSocketDir()
	return dir
}

func isStaleSocketErr(err error) bool {
	if err == nil {
		return false
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) {
		var sysErr *os.SyscallError
		if errors.As(opErr.Err, &sysErr) {
			return errors.Is(sysErr.Err, syscall.ECONNREFUSED) || errors.Is(sysErr.Err, syscall.ENOENT)
		}
		return errors.Is(opErr.Err, syscall.ECONNREFUSED) || errors.Is(opErr.Err, syscall.ENOENT)
	}
	return errors.Is(err, syscall.ECONNREFUSED) || errors.Is(err, syscall.ENOENT)
}

func (b *Backend) discoverWrappers(ctx context.Context) []*liveWrapper {
	dir := b.socketDir()
	if dir == "" {
		return nil
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var live []*liveWrapper
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".sock") {
			continue
		}
		sockPath := filepath.Join(dir, e.Name())
		fi, statErr := os.Lstat(sockPath)
		if statErr != nil || fi.Mode()&os.ModeSocket == 0 {
			continue
		}
		probeCtx, cancel := context.WithTimeout(ctx, 400*time.Millisecond)
		resp, callErr := callWrapper(probeCtx, sockPath, rpcRequest{Op: rpcMeta})
		cancel()
		if callErr != nil {
			if isStaleSocketErr(callErr) {
				_ = os.Remove(sockPath)
			}
			continue
		}
		if resp.Meta == nil {
			continue
		}
		meta := *resp.Meta
		if meta.ID == "" {
			meta.ID = sockPath
		}
		live = append(live, &liveWrapper{
			SockPath: sockPath,
			Meta:     meta,
		})
	}
	sort.Slice(live, func(i, j int) bool {
		if live[i].Meta.StartedAt != live[j].Meta.StartedAt {
			return live[i].Meta.StartedAt < live[j].Meta.StartedAt
		}
		return live[i].SockPath < live[j].SockPath
	})
	return live
}

// Discover returns ["ghostty:local"] when at least one live wrapped Ghostty
// session is active.
func (b *Backend) Discover(ctx context.Context) ([]string, error) {
	wrappers := b.discoverWrappers(ctx)
	if len(wrappers) == 0 {
		return nil, nil
	}
	return []string{DefaultTarget}, nil
}

// ValidateTarget checks that target is the allowed Ghostty routing key and at
// least one wrapped session (or active Ghostty instance) is available.
func (b *Backend) ValidateTarget(target string) bool {
	if target != DefaultTarget {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 1200*time.Millisecond)
	defer cancel()
	if len(b.discoverWrappers(ctx)) > 0 {
		return true
	}
	if b.appleScriptAvailable() {
		asCtx, asCancel := context.WithTimeout(ctx, 600*time.Millisecond)
		rows, err := b.listGhosttyAppleScript(asCtx)
		asCancel()
		if err == nil && len(rows) > 0 {
			return true
		}
	}
	return false
}

func (b *Backend) resolveEntry(ctx context.Context, socket string, id int) (termEntry, error) {
	if socket != DefaultTarget {
		return termEntry{}, errors.New("socket not found or not allowed")
	}
	if id <= 0 {
		return termEntry{}, fmt.Errorf("invalid window id %d", id)
	}
	b.mu.Lock()
	entry, ok := b.entries[id]
	b.mu.Unlock()
	if ok {
		return entry, nil
	}
	// Refresh snapshot once on cache miss.
	_, _ = b.ListInstances(ctx)
	b.mu.Lock()
	entry, ok = b.entries[id]
	b.mu.Unlock()
	if !ok {
		return termEntry{}, fmt.Errorf("ghostty window id %d not found", id)
	}
	return entry, nil
}

func (b *Backend) resolveTabASTarget(ctx context.Context, socket string, id int) (string, error) {
	if socket != DefaultTarget {
		return "", errors.New("socket not found or not allowed")
	}
	if id <= 0 {
		return "", fmt.Errorf("invalid tab id %d", id)
	}
	b.mu.Lock()
	asID := b.tabASTarget[id]
	b.mu.Unlock()
	if asID != "" {
		return asID, nil
	}
	_, _ = b.ListInstances(ctx)
	b.mu.Lock()
	asID = b.tabASTarget[id]
	b.mu.Unlock()
	if asID == "" {
		return "", fmt.Errorf("ghostty tab id %d not found", id)
	}
	return asID, nil
}

// ListInstances joins live `kitty-bridge wrap` sessions with Ghostty's native
// AppleScript window/tab/terminal hierarchy (1.4.0+ TTY match, with graceful
// 1.3.x / TCC-unavailable fallback).
func (b *Backend) ListInstances(ctx context.Context) ([]backend.Instance, error) {
	wrappers := b.discoverWrappers(ctx)
	if len(wrappers) == 0 {
		b.mu.Lock()
		b.entries = make(map[int]termEntry)
		b.tabASTarget = make(map[int]string)
		b.mu.Unlock()
		return nil, nil
	}

	procTable := b.snapshotProcesses(ctx)

	var asRows []asTerminalRow
	if b.appleScriptAvailable() {
		asCtx, cancel := context.WithTimeout(ctx, 1200*time.Millisecond)
		rows, err := b.listGhosttyAppleScript(asCtx)
		cancel()
		if err == nil {
			asRows = rows
		}
	}

	// Build wrapper lookup maps.
	byTTY := make(map[string]*liveWrapper, len(wrappers))
	byASTermID := make(map[string]*liveWrapper, len(wrappers))
	liveLaunchIDs := make(map[string]bool, len(wrappers))
	liveWrapIDs := make(map[string]bool, len(wrappers))
	for _, w := range wrappers {
		if w.Meta.OuterTTY != "" {
			byTTY[w.Meta.OuterTTY] = w
		}
		if w.Meta.LaunchID != "" {
			liveLaunchIDs[w.Meta.LaunchID] = true
		}
		if w.Meta.ID != "" {
			liveWrapIDs[w.Meta.ID] = true
		}
		if boundTermID := b.lookupBoundTermID(w.Meta.LaunchID, w.Meta.ID); boundTermID != "" {
			byASTermID[boundTermID] = w
		}
	}
	b.pruneBindings(liveLaunchIDs, liveWrapIDs)

	matchedByRow := make([]*liveWrapper, len(asRows))
	usedWrapper := make(map[string]bool, len(wrappers))

	// Pass 1: exact 1-to-1 TTY match (Ghostty 1.4.0+).
	for i, row := range asRows {
		if row.TTY == "" {
			continue
		}
		if w, ok := byTTY[row.TTY]; ok && !usedWrapper[w.SockPath] {
			matchedByRow[i] = w
			usedWrapper[w.SockPath] = true
		}
	}

	// Pass 1b: deterministic LaunchID/WrapID -> ASTermID binding (works on Ghostty 1.3.1!).
	for i, row := range asRows {
		if matchedByRow[i] != nil || row.TermID == "" {
			continue
		}
		if w, ok := byASTermID[row.TermID]; ok && !usedWrapper[w.SockPath] {
			matchedByRow[i] = w
			usedWrapper[w.SockPath] = true
		}
	}

	// Pass 2: Ghostty 1.3.x fallback (no TTY in sdef) — match by working directory + title.
	for i, row := range asRows {
		if matchedByRow[i] != nil || row.TTY != "" {
			continue
		}
		for _, w := range wrappers {
			if usedWrapper[w.SockPath] {
				continue
			}
			wCwd := strings.TrimRight(w.Meta.Cwd, "/")
			rCwd := strings.TrimRight(row.WorkingDir, "/")
			if rCwd != "" && wCwd == rCwd && row.TermName != "" && (w.Meta.Title == row.TermName || w.Meta.TitleOverride == row.TermName) {
				matchedByRow[i] = w
				usedWrapper[w.SockPath] = true
				break
			}
		}
	}
	for i, row := range asRows {
		if matchedByRow[i] != nil || row.TTY != "" {
			continue
		}
		for _, w := range wrappers {
			if usedWrapper[w.SockPath] {
				continue
			}
			wCwd := strings.TrimRight(w.Meta.Cwd, "/")
			rCwd := strings.TrimRight(row.WorkingDir, "/")
			if rCwd != "" && wCwd == rCwd {
				matchedByRow[i] = w
				usedWrapper[w.SockPath] = true
				break
			}
		}
	}

	newEntries := make(map[int]termEntry, len(wrappers))
	newTabTargets := make(map[int]string)

	type tabBuilder struct {
		tab backend.Tab
	}
	type winBuilder struct {
		osw      backend.OSWindow
		tabOrder []string
		tabs     map[string]*tabBuilder
	}

	var oswOrder []string
	oswBuilders := make(map[string]*winBuilder)

	buildWindow := func(w *liveWrapper, row *asTerminalRow) backend.Window {
		id := b.getOrAssignWinID(w.Meta.ID)
		cwd := w.Meta.Cwd
		if row != nil && row.WorkingDir != "" && cwd == "" {
			cwd = row.WorkingDir
		}
		if liveCwd := b.resolveProcessCwd(ctx, w.Meta.ChildPID); liveCwd != "" {
			cwd = liveCwd
		}
		if cwd == "" && row != nil {
			cwd = row.WorkingDir
		}

		cmdline, fg := childProcesses(procTable, w.Meta.ChildPID, cwd, w.Meta.Cmdline)

		title := strings.TrimSpace(w.Meta.TitleOverride)
		if title == "" && row != nil {
			title = strings.TrimSpace(row.TermName)
		}
		if title == "" {
			title = strings.TrimSpace(w.Meta.Title)
		}
		if title == "" && len(cmdline) > 0 {
			title = filepath.Base(cmdline[0])
		}
		if title == "" {
			title = "Ghostty"
		}

		cols := w.Meta.Cols
		if cols <= 0 {
			cols = 80
		}
		rows := w.Meta.Rows
		if rows <= 0 {
			rows = 24
		}

		isActive := true
		isFocused := false
		entry := termEntry{
			ID:       id,
			WrapID:   w.Meta.ID,
			SockPath: w.SockPath,
			OuterTTY: w.Meta.OuterTTY,
			ChildPID: w.Meta.ChildPID,
			Cwd:      cwd,
		}
		if row != nil {
			isActive = row.TermFocused
			isFocused = row.WindowFront && row.TabSelected && row.TermFocused
			entry.ASTermID = row.TermID
			entry.ASTabID = row.TabID
			entry.ASWinID = row.WindowID
		}
		newEntries[id] = entry

		return backend.Window{
			ID:                    id,
			Title:                 title,
			Cwd:                   cwd,
			Columns:               cols,
			Lines:                 rows,
			PID:                   w.Meta.ChildPID,
			Cmdline:               cmdline,
			ForegroundProcesses:   fg,
			IsActive:              isActive,
			IsFocused:             isFocused,
			InAlternateScreen:     w.Meta.AltScreen,
			NeedsAttention:        w.Meta.Bell,
			HasActivitySinceFocus: w.Meta.Activity,
			SessionName:           "Ghostty",
		}
	}

	// Build AppleScript-backed OSWindows / Tabs / Terminals.
	for i, row := range asRows {
		w := matchedByRow[i]
		if w == nil {
			continue
		}
		winKey := row.WindowID
		if winKey == "" {
			winKey = "ghostty-win-default"
		}
		wb, ok := oswBuilders[winKey]
		if !ok {
			wb = &winBuilder{
				osw: backend.OSWindow{
					ID:        b.getOrAssignOSWID(winKey),
					IsActive:  row.WindowFront,
					IsFocused: row.WindowFront,
				},
				tabs: make(map[string]*tabBuilder),
			}
			oswBuilders[winKey] = wb
			oswOrder = append(oswOrder, winKey)
		}

		tabKey := row.TabID
		if tabKey == "" {
			tabKey = winKey + ":tab:" + strconv.Itoa(row.TabIndex)
		}
		tb, ok := wb.tabs[tabKey]
		if !ok {
			tabID := b.getOrAssignTabID(tabKey)
			if row.TabID != "" {
				newTabTargets[tabID] = row.TabID
			}
			tabTitle := strings.TrimSpace(row.TabName)
			if tabTitle == "" {
				tabTitle = strings.TrimSpace(row.TermName)
			}
			if tabTitle == "" {
				tabTitle = "Ghostty"
			}
			tb = &tabBuilder{
				tab: backend.Tab{
					ID:        tabID,
					Title:     tabTitle,
					IsActive:  row.TabSelected,
					IsFocused: row.WindowFront && row.TabSelected,
					Layout:    "splits",
				},
			}
			wb.tabs[tabKey] = tb
			wb.tabOrder = append(wb.tabOrder, tabKey)
		}

		tb.tab.Windows = append(tb.tab.Windows, buildWindow(w, &row))
	}

	// Add any remaining live wrappers not matched via AppleScript (e.g. Ghostty
	// 1.3.x without TTY, TCC denied, or Linux) into a synthetic fallback group.
	var fallbackWindows []backend.Window
	for _, w := range wrappers {
		if usedWrapper[w.SockPath] {
			continue
		}
		fallbackWindows = append(fallbackWindows, buildWindow(w, nil))
	}

	osWindows := make([]backend.OSWindow, 0, len(oswOrder)+1)
	for _, wk := range oswOrder {
		wb := oswBuilders[wk]
		tabs := make([]backend.Tab, 0, len(wb.tabOrder))
		for _, tk := range wb.tabOrder {
			tabs = append(tabs, wb.tabs[tk].tab)
		}
		wb.osw.Tabs = tabs
		osWindows = append(osWindows, wb.osw)
	}

	if len(fallbackWindows) > 0 {
		fbOSWID := b.getOrAssignOSWID("ghostty-fallback-osw")
		fbTabID := b.getOrAssignTabID("ghostty-fallback-tab")
		if len(osWindows) == 0 {
			fallbackWindows[0].IsFocused = true
		}
		osWindows = append(osWindows, backend.OSWindow{
			ID:        fbOSWID,
			IsActive:  len(osWindows) == 0,
			IsFocused: len(osWindows) == 0,
			Tabs: []backend.Tab{
				{
					ID:        fbTabID,
					Title:     "Ghostty",
					IsActive:  true,
					IsFocused: len(osWindows) == 0,
					Layout:    "splits",
					Windows:   fallbackWindows,
				},
			},
		})
	}

	b.mu.Lock()
	b.entries = newEntries
	b.tabASTarget = newTabTargets
	b.mu.Unlock()

	if len(osWindows) == 0 {
		return nil, nil
	}

	caps := backend.GhosttyCapabilities()
	return []backend.Instance{
		{
			Socket:       DefaultTarget,
			Name:         "Ghostty",
			Backend:      "ghostty",
			Capabilities: &caps,
			OSWindows:    osWindows,
		},
	}, nil
}

// GetWindowMeta fetches live metadata for a single wrapped Ghostty terminal.
func (b *Backend) GetWindowMeta(ctx context.Context, socket string, id int) (*backend.Window, error) {
	if socket != DefaultTarget {
		return nil, errors.New("socket not found or not allowed")
	}
	instances, err := b.ListInstances(ctx)
	if err != nil {
		return nil, err
	}
	for _, inst := range instances {
		for _, osw := range inst.OSWindows {
			for _, tab := range osw.Tabs {
				for i := range tab.Windows {
					if tab.Windows[i].ID == id {
						w := tab.Windows[i]
						return &w, nil
					}
				}
			}
		}
	}
	return nil, fmt.Errorf("ghostty window id %d not found", id)
}

// GetText captures screen or scrollback text directly from the wrapper's VT buffer.
func (b *Backend) GetText(ctx context.Context, socket string, id int, extent string, ansi, cursor bool) (string, error) {
	entry, err := b.resolveEntry(ctx, socket, id)
	if err != nil {
		return "", err
	}
	if extent == "" {
		extent = "screen"
	}
	resp, err := callWrapper(ctx, entry.SockPath, rpcRequest{
		Op:     rpcGetText,
		Extent: extent,
		ANSI:   ansi,
		Cursor: cursor,
	})
	if err != nil {
		return "", fmt.Errorf("ghostty get_text %d: %w", id, err)
	}
	return resp.Text, nil
}

// SendText writes UTF-8 text directly to the wrapper's inner PTY master.
func (b *Backend) SendText(ctx context.Context, socket string, id int, text string, bracketedPaste string) error {
	if text == "" {
		return nil
	}
	entry, err := b.resolveEntry(ctx, socket, id)
	if err != nil {
		return err
	}
	_, err = callWrapper(ctx, entry.SockPath, rpcRequest{
		Op:             rpcSendText,
		Text:           text,
		BracketedPaste: bracketedPaste,
	})
	if err != nil {
		return fmt.Errorf("ghostty send_text %d: %w", id, err)
	}
	return nil
}

// SendKey translates Kitty key specs and writes raw VT escape sequences to the
// wrapper's inner PTY master.
func (b *Backend) SendKey(ctx context.Context, socket string, id int, keys []string) error {
	entry, err := b.resolveEntry(ctx, socket, id)
	if err != nil {
		return err
	}
	if _, err := EncodeKittyKeys(keys); err != nil {
		return err
	}
	_, err = callWrapper(ctx, entry.SockPath, rpcRequest{
		Op:   rpcSendKey,
		Keys: keys,
	})
	if err != nil {
		return fmt.Errorf("ghostty send_key %d: %w", id, err)
	}
	return nil
}

// FocusWindow focuses the matching Ghostty terminal via AppleScript (no-op on Linux).
func (b *Backend) FocusWindow(ctx context.Context, socket string, id int) error {
	entry, err := b.resolveEntry(ctx, socket, id)
	if err != nil {
		return err
	}
	if !b.appleScriptAvailable() || entry.ASTermID == "" {
		return nil
	}
	return b.focusTerminalAS(ctx, entry.ASTermID)
}

// CloseWindow asks the wrapper to terminate its child cleanly first (so Ghostty
// closes the pane without a confirmation prompt and cleans up the wrapper
// socket), falling back to AppleScript `close term` if rpcClose fails or if the
// Ghostty terminal stays open (e.g. `wait-after-command = true`).
func (b *Backend) CloseWindow(ctx context.Context, socket string, id int) error {
	entry, err := b.resolveEntry(ctx, socket, id)
	if err != nil {
		return err
	}
	_, rpcErr := callWrapper(ctx, entry.SockPath, rpcRequest{Op: rpcClose})
	if rpcErr != nil {
		if entry.ASTermID != "" && b.appleScriptAvailable() {
			return b.closeTerminalAS(ctx, entry.ASTermID)
		}
		return rpcErr
	}
	if entry.ASTermID == "" || !b.appleScriptAvailable() {
		return nil
	}
	if b.waitASTargetGone(ctx, entry.ASTermID, "") {
		return nil
	}
	_ = b.closeTerminalAS(ctx, entry.ASTermID)
	return nil
}

func (b *Backend) waitASTargetGone(ctx context.Context, termID, tabID string) bool {
	timeout := b.closeWaitTimeout
	if timeout <= 0 {
		timeout = 400 * time.Millisecond
	}
	deadline := time.Now().Add(timeout)
	// Give the shell a tiny head start to exit on SIGHUP before the first AppleScript poll.
	initialWait := 50 * time.Millisecond
	if timeout < initialWait {
		initialWait = timeout / 2
	}
	if initialWait > 0 {
		select {
		case <-ctx.Done():
			return false
		case <-time.After(initialWait):
		}
	}
	for {
		asCtx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
		rows, err := b.listGhosttyAppleScript(asCtx)
		cancel()
		if err != nil {
			// If AppleScript is unavailable or Ghostty exited, do not force close again.
			return true
		}
		found := false
		for _, r := range rows {
			if (termID != "" && r.TermID == termID) || (tabID != "" && r.TabID == tabID) {
				found = true
				break
			}
		}
		if !found {
			return true
		}
		if time.Now().After(deadline) || ctx.Err() != nil {
			return false
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(60 * time.Millisecond):
		}
	}
}

// LaunchWindow opens a new Ghostty window, tab, or split via AppleScript and
// waits briefly for the newly launched `kitty-bridge wrap` session to register.
func (b *Backend) LaunchWindow(ctx context.Context, socket string, opts backend.LaunchOptions) (int, error) {
	if socket != DefaultTarget {
		return 0, errors.New("socket not found or not allowed")
	}

	var (
		sourceTermID string
		sourceCwd    string
	)
	if opts.SourceWindowID > 0 {
		if entry, err := b.resolveEntry(ctx, socket, opts.SourceWindowID); err == nil {
			sourceTermID = entry.ASTermID
			sourceCwd = entry.Cwd
		}
	}

	cwd := strings.TrimSpace(opts.Cwd)
	if cwd == "current" {
		cwd = sourceCwd
	}

	launchType := strings.TrimSpace(opts.Type)
	if launchType == "" {
		launchType = "window"
	}
	switch launchType {
	case "window", "tab", "os-window":
	default:
		return 0, fmt.Errorf("unsupported launch type %q", launchType)
	}
	splitDir := "down"
	if opts.Location == "vsplit" {
		splitDir = "right"
	}
	if launchType == "window" && opts.SourceWindowID == 0 && opts.Location == "" {
		launchType = "tab"
	}

	beforeWrappers := b.discoverWrappers(ctx)
	beforeSet := make(map[string]bool, len(beforeWrappers))
	for _, w := range beforeWrappers {
		beforeSet[w.SockPath] = true
	}

	wrapCmd := b.resolveWrapCommand()
	launchID := newLaunchID()

	newTermID, newTTY, err := b.launchNative(ctx, launchType, sourceTermID, splitDir, cwd, opts.Title, wrapCmd, launchID)
	if err != nil {
		return 0, err
	}
	if newTermID != "" && launchID != "" {
		b.recordLaunchBinding(launchID, newTermID)
	}

	// Poll briefly for the newly created wrapper socket to come online.
	timeout := b.launchPollTimeout
	if timeout <= 0 {
		timeout = 3 * time.Second
	}
	deadline := time.Now().Add(timeout)
	for {
		after := b.discoverWrappers(ctx)
		var matched *liveWrapper
		if launchID != "" {
			for _, w := range after {
				if w.Meta.LaunchID == launchID {
					matched = w
					break
				}
			}
		}
		if matched == nil && newTTY != "" {
			for _, w := range after {
				if w.Meta.OuterTTY == newTTY && !beforeSet[w.SockPath] {
					matched = w
					break
				}
			}
			if matched == nil {
				for _, w := range after {
					if w.Meta.OuterTTY == newTTY {
						matched = w
						break
					}
				}
			}
		}
		if matched == nil {
			for _, w := range after {
				if !beforeSet[w.SockPath] {
					matched = w
					break
				}
			}
		}
		if matched != nil {
			if newTermID != "" {
				b.recordWrapTermBinding(matched.Meta.ID, newTermID)
			}
			if opts.Title != "" {
				_, _ = callWrapper(ctx, matched.SockPath, rpcRequest{Op: rpcSetTitle, Title: opts.Title})
			}
			_, _ = b.ListInstances(ctx)
			return b.getOrAssignWinID(matched.Meta.ID), nil
		}
		if time.Now().After(deadline) || ctx.Err() != nil {
			break
		}
		select {
		case <-ctx.Done():
			return 0, ctx.Err()
		case <-time.After(50 * time.Millisecond):
		}
	}

	// Launched in Ghostty, but wrapper didn't register within timeout (e.g. Ghostty
	// config doesn't yet use `command = kitty-bridge wrap`).
	return 0, errors.New("launched Ghostty terminal did not register a kitty-bridge wrap session; run `kitty-bridge setup`")
}

// FocusTab selects a Ghostty tab via AppleScript.
func (b *Backend) FocusTab(ctx context.Context, socket string, id int) error {
	asTabID, err := b.resolveTabASTarget(ctx, socket, id)
	if err != nil {
		return err
	}
	return b.selectTabAS(ctx, asTabID)
}

// CloseTab terminates any wrapped sessions belonging to the tab cleanly first
// (avoiding Ghostty close-confirmation prompts and lingering sockets), then
// falls back to AppleScript `close tab` if the tab remains open.
func (b *Backend) CloseTab(ctx context.Context, socket string, id int) error {
	asTabID, err := b.resolveTabASTarget(ctx, socket, id)
	if err != nil {
		return err
	}
	b.mu.Lock()
	var tabEntries []termEntry
	for _, e := range b.entries {
		if e.ASTabID == asTabID && e.SockPath != "" {
			tabEntries = append(tabEntries, e)
		}
	}
	b.mu.Unlock()

	closedAny := false
	for _, e := range tabEntries {
		if _, callErr := callWrapper(ctx, e.SockPath, rpcRequest{Op: rpcClose}); callErr == nil {
			closedAny = true
		}
	}
	if closedAny && b.appleScriptAvailable() {
		if b.waitASTargetGone(ctx, "", asTabID) {
			return nil
		}
	}
	if err := b.closeTabAS(ctx, asTabID); err != nil {
		if closedAny && strings.Contains(strings.ToLower(err.Error()), "tab not found") {
			return nil
		}
		return err
	}
	return nil
}

// SetWindowTitle updates the wrapper title override and applies Ghostty's
// AppleScript name override / set_surface_title action when available.
func (b *Backend) SetWindowTitle(ctx context.Context, socket string, id int, title string) error {
	entry, err := b.resolveEntry(ctx, socket, id)
	if err != nil {
		return err
	}
	if _, err := callWrapper(ctx, entry.SockPath, rpcRequest{Op: rpcSetTitle, Title: title}); err != nil {
		return err
	}
	if entry.ASTermID != "" {
		_ = b.setTitleAS(ctx, entry.ASTermID, title)
	}
	return nil
}

// ghosttyScrollAction translates a Kitty/backend scroll amount into a Ghostty
// `perform action` string. Positive integer deltas scroll down and negative
// deltas scroll up, matching Ghostty's `scroll_page_lines` convention.
func ghosttyScrollAction(amount any) (string, error) {
	if _, err := backend.NormalizeScrollAmount(amount); err != nil {
		return "", err
	}
	switch v := amount.(type) {
	case string:
		switch strings.ToLower(strings.TrimSpace(v)) {
		case "page_up":
			return "scroll_page_up", nil
		case "page_down":
			return "scroll_page_down", nil
		case "home", "start":
			return "scroll_to_top", nil
		case "end":
			return "scroll_to_bottom", nil
		}
	default:
		delta, err := scrollIntDelta(amount)
		if err != nil {
			return "", err
		}
		if delta == 0 {
			return "", nil
		}
		return fmt.Sprintf("scroll_page_lines:%d", delta), nil
	}
	return "", fmt.Errorf("unsupported scroll amount %v", amount)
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

// ScrollWindow scrolls a Ghostty terminal surface via AppleScript `perform action`.
func (b *Backend) ScrollWindow(ctx context.Context, socket string, id int, amount any) error {
	entry, err := b.resolveEntry(ctx, socket, id)
	if err != nil {
		return err
	}
	action, err := ghosttyScrollAction(amount)
	if err != nil {
		return err
	}
	if action == "" {
		return nil
	}
	if entry.ASTermID == "" {
		return nil
	}
	return b.performActionAS(ctx, entry.ASTermID, action)
}

const defaultGhosttyGraphicsPollInterval = 300 * time.Millisecond

func isTransientWrapperErr(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, os.ErrDeadlineExceeded) {
		return true
	}
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}

func sameBackendGraphics(a, b *backend.Graphics) bool {
	return a == b || (a != nil && b != nil &&
		a.X == b.X && a.Y == b.Y &&
		a.Width == b.Width && a.Height == b.Height &&
		bytes.Equal(a.PNG, b.PNG))
}

// GetColors fetches the live Ghostty theme colors probed by the wrapper at startup.
func (b *Backend) GetColors(ctx context.Context, socket string, id int) (*backend.ThemeColors, error) {
	entry, err := b.resolveEntry(ctx, socket, id)
	if err != nil {
		return nil, err
	}
	resp, err := callWrapper(ctx, entry.SockPath, rpcRequest{Op: rpcGetColors})
	if err != nil {
		return nil, fmt.Errorf("ghostty get_colors %d: %w", id, err)
	}
	return resp.Colors, nil
}

// WatchGraphics polls the wrapper's Kitty Graphics Protocol compositor every
// ~300ms and emits only when the visible composite changes (emitting nil when
// cleared or when the session closes).
func (b *Backend) WatchGraphics(ctx context.Context, socket string, id int, emit func(*backend.Graphics) error) {
	if emit == nil {
		return
	}
	entry, err := b.resolveEntry(ctx, socket, id)
	if err != nil {
		return
	}

	pollInterval := b.graphicsPollInterval
	if pollInterval <= 0 {
		pollInterval = defaultGhosttyGraphicsPollInterval
	}

	var (
		hasPolled   bool
		lastRev     uint64
		lastEmitted *backend.Graphics
	)

	for ctx.Err() == nil {
		pollCtx, pollCancel := context.WithTimeout(ctx, 2*time.Second)
		resp, callErr := callWrapper(pollCtx, entry.SockPath, rpcRequest{
			Op:            rpcGetGraphics,
			HasKnownRev:   hasPolled,
			KnownRevision: lastRev,
		})
		pollCancel()

		if callErr != nil {
			if ctx.Err() != nil {
				return
			}
			if isTransientWrapperErr(callErr) {
				select {
				case <-ctx.Done():
					return
				case <-time.After(pollInterval):
				}
				continue
			}
			if lastEmitted != nil {
				_ = emit(nil)
			}
			return
		}

		hasPolled = true
		if !resp.Unchanged {
			lastRev = resp.Revision
			next := resp.Graphics
			if !sameBackendGraphics(lastEmitted, next) {
				if ctx.Err() != nil || emit(next) != nil {
					return
				}
				lastEmitted = next
			}
		}

		select {
		case <-ctx.Done():
			return
		case <-time.After(pollInterval):
		}
	}
}
