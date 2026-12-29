package kitty

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/backend"
)

const (
	dcsPrefix = "\x1bP@kitty-cmd"
	dcsSuffix = "\x1b\\"
)

var rcVersion = []int{0, 51, 0}

type ForegroundProcess = backend.ForegroundProcess
type ProgramStatus = backend.ProgramStatus
type Window = backend.Window
type Tab = backend.Tab
type OSWindow = backend.OSWindow
type Instance = backend.Instance

type rcRequest struct {
	Cmd        string         `json:"cmd"`
	Async      string         `json:"async,omitempty"`
	Version    []int          `json:"version"`
	NoResponse bool           `json:"no_response,omitempty"`
	Payload    map[string]any `json:"payload,omitempty"`
}

type rcResponse struct {
	OK    bool            `json:"ok"`
	Data  json.RawMessage `json:"data"`
	Error string          `json:"error"`
}

// DiscoverSockets finds active Unix domain sockets matching globPattern.
func DiscoverSockets(globPattern string) ([]string, error) {
	if globPattern == "" {
		globPattern = "/tmp/kitty-*"
	}
	matches, err := filepath.Glob(globPattern)
	if err != nil {
		return nil, err
	}
	sort.Strings(matches)
	var sockets []string
	for _, p := range matches {
		fi, err := os.Stat(p)
		if err != nil {
			continue
		}
		if fi.Mode()&os.ModeSocket == 0 {
			continue
		}
		sockets = append(sockets, p)
	}
	return sockets, nil
}

// IsAllowedSocket checks that socketPath matches the configured glob and is a Unix socket.
func IsAllowedSocket(globPattern, socketPath string) bool {
	if socketPath == "" {
		return false
	}
	sockets, err := DiscoverSockets(globPattern)
	if err != nil {
		return false
	}
	for _, s := range sockets {
		if s == socketPath {
			return true
		}
	}
	return false
}

func encodeCommandFrame(cmd string, payload map[string]any) ([]byte, error) {
	req := rcRequest{
		Cmd:     cmd,
		Version: rcVersion,
		Payload: payload,
	}
	if cmd == "screenshot" {
		// Kitty sends asynchronous replies only for requests with a unique ID.
		req.Async = rand.Text()
	}
	rawReq, err := json.Marshal(req)
	if err != nil {
		return nil, err
	}

	var frame bytes.Buffer
	frame.Grow(len(dcsPrefix) + len(rawReq) + len(dcsSuffix))
	frame.WriteString(dcsPrefix)
	frame.Write(rawReq)
	frame.WriteString(dcsSuffix)
	return frame.Bytes(), nil
}

func decodeResponseFrame(cmd string, raw []byte) (json.RawMessage, error) {
	start := bytes.Index(raw, []byte(dcsPrefix))
	end := bytes.LastIndex(raw, []byte(dcsSuffix))
	if start == -1 || end == -1 || end <= start+len(dcsPrefix) {
		return nil, fmt.Errorf("invalid kitty response frame for %s", cmd)
	}
	body := raw[start+len(dcsPrefix) : end]

	var resp rcResponse
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("decode kitty response %s: %w", cmd, err)
	}
	if !resp.OK {
		if resp.Error == "" {
			resp.Error = "unknown kitty remote control error"
		}
		return nil, errors.New(resp.Error)
	}
	return resp.Data, nil
}

// SendCommand executes a Kitty Remote Control command directly over a Unix domain socket.
func SendCommand(ctx context.Context, socketPath, cmd string, payload map[string]any) (json.RawMessage, error) {
	var d net.Dialer
	if _, ok := ctx.Deadline(); !ok {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
	}

	conn, err := d.DialContext(ctx, "unix", socketPath)
	if err != nil {
		return nil, fmt.Errorf("dial kitty socket %s: %w", socketPath, err)
	}
	defer conn.Close()

	if dl, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(dl)
	} else {
		_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
	}

	frameBytes, err := encodeCommandFrame(cmd, payload)
	if err != nil {
		return nil, err
	}

	if _, err := conn.Write(frameBytes); err != nil {
		return nil, fmt.Errorf("write kitty command %s: %w", cmd, err)
	}

	var buf bytes.Buffer
	tmp := make([]byte, 32*1024)
	suffixBytes := []byte(dcsSuffix)
	for {
		n, readErr := conn.Read(tmp)
		if n > 0 {
			if cmd == "screenshot" && buf.Len()+n > 24<<20 {
				return nil, errors.New("kitty screenshot response too large")
			}
			// Include a possible partial terminator from the previous read.
			start := max(0, buf.Len()-len(suffixBytes)+1)
			buf.Write(tmp[:n])
			if bytes.Contains(buf.Bytes()[start:], suffixBytes) {
				break
			}
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				break
			}
			return nil, fmt.Errorf("read kitty response %s: %w", cmd, readErr)
		}
	}

	return decodeResponseFrame(cmd, buf.Bytes())
}

// ListOSWindows runs `ls` on a single Kitty Unix socket.
func ListOSWindows(ctx context.Context, socketPath string) ([]OSWindow, error) {
	data, err := SendCommand(ctx, socketPath, "ls", nil)
	if err != nil {
		return nil, err
	}
	// Kitty returns `data` as a JSON-encoded string containing the JSON array.
	var jsonStr string
	if err := json.Unmarshal(data, &jsonStr); err == nil {
		var wins []OSWindow
		if err := json.Unmarshal([]byte(jsonStr), &wins); err != nil {
			return nil, fmt.Errorf("decode ls payload: %w", err)
		}
		return wins, nil
	}
	var wins []OSWindow
	if err := json.Unmarshal(data, &wins); err != nil {
		return nil, fmt.Errorf("decode ls array: %w", err)
	}
	return wins, nil
}

// ListInstances discovers all live Kitty sockets and aggregates their OS windows/tabs/windows.
func ListInstances(ctx context.Context, globPattern string) ([]Instance, error) {
	sockets, err := DiscoverSockets(globPattern)
	if err != nil {
		return nil, err
	}
	instances := make([]Instance, 0, len(sockets))
	for _, sock := range sockets {
		osWins, err := ListOSWindows(ctx, sock)
		if err != nil {
			// Skip stale/unresponsive sockets
			continue
		}
		caps := backend.KittyCapabilities()
		instances = append(instances, Instance{
			Socket:       sock,
			Name:         filepath.Base(sock),
			Backend:      "kitty",
			Capabilities: &caps,
			OSWindows:    osWins,
		})
	}
	return instances, nil
}

// GetWindowMeta fetches metadata for a specific window ID on a socket.
func GetWindowMeta(ctx context.Context, socketPath string, windowID int) (*Window, error) {
	osWins, err := ListOSWindows(ctx, socketPath)
	if err != nil {
		return nil, err
	}
	for _, osw := range osWins {
		for _, tab := range osw.Tabs {
			for i := range tab.Windows {
				if tab.Windows[i].ID == windowID {
					w := tab.Windows[i]
					return &w, nil
				}
			}
		}
	}
	return nil, fmt.Errorf("window id %d not found on %s", windowID, socketPath)
}

// GetText captures the screen or scrollback text (with optional ANSI & cursor codes) of a window.
func GetText(ctx context.Context, socketPath string, windowID int, extent string, ansi, cursor bool) (string, error) {
	if extent == "" {
		extent = "screen"
	}
	payload := map[string]any{
		"match":  fmt.Sprintf("id:%d", windowID),
		"extent": extent,
		"ansi":   ansi,
		"cursor": cursor,
	}
	data, err := SendCommand(ctx, socketPath, "get-text", payload)
	if err != nil {
		return "", err
	}
	var text string
	if err := json.Unmarshal(data, &text); err != nil {
		return "", fmt.Errorf("decode get-text: %w", err)
	}
	return text, nil
}

// SendText sends UTF-8 text to a window using base64 encoding for full binary/newline safety.
func SendText(ctx context.Context, socketPath string, windowID int, text string, bracketedPaste string) error {
	if text == "" {
		return nil
	}
	encoded := "base64:" + base64.StdEncoding.EncodeToString([]byte(text))
	payload := map[string]any{
		"match": fmt.Sprintf("id:%d", windowID),
		"data":  encoded,
	}
	if bracketedPaste != "" {
		payload["bracketed_paste"] = bracketedPaste
	}
	_, err := SendCommand(ctx, socketPath, "send-text", payload)
	return err
}

// SendKey sends one or more Kitty key specifications (e.g. "enter", "escape", "ctrl+c", "up", "down", "tab").
func SendKey(ctx context.Context, socketPath string, windowID int, keys []string) error {
	cleaned := make([]string, 0, len(keys))
	for _, k := range keys {
		k = strings.TrimSpace(k)
		if k != "" {
			cleaned = append(cleaned, k)
		}
	}
	if len(cleaned) == 0 {
		return nil
	}
	payload := map[string]any{
		"match": fmt.Sprintf("id:%d", windowID),
		"keys":  cleaned,
	}
	_, err := SendCommand(ctx, socketPath, "send-key", payload)
	return err
}

// FocusWindow focuses a Kitty window.
func FocusWindow(ctx context.Context, socketPath string, windowID int) error {
	payload := map[string]any{
		"match": fmt.Sprintf("id:%d", windowID),
	}
	_, err := SendCommand(ctx, socketPath, "focus-window", payload)
	return err
}

type LaunchOptions = backend.LaunchOptions

// LaunchWindow starts a terminal in a pane, tab, or OS window and returns its pane ID.
func LaunchWindow(ctx context.Context, socketPath string, opts LaunchOptions) (int, error) {
	if opts.Type == "" {
		opts.Type = "window"
	}
	payload := map[string]any{
		"type": opts.Type,
	}
	if opts.SourceWindowID > 0 {
		// A socket can host several OS windows. Match the tab containing the selected pane.
		payload["match"] = fmt.Sprintf("window_id:%d", opts.SourceWindowID)
		payload["source_window"] = fmt.Sprintf("id:%d", opts.SourceWindowID)
	}
	if opts.Cwd != "" {
		payload["cwd"] = opts.Cwd
	}
	if opts.Title != "" {
		payload["window_title"] = opts.Title
		if opts.Type == "tab" {
			payload["tab_title"] = opts.Title
		}
	}
	if opts.Location != "" {
		payload["location"] = opts.Location
	}
	data, err := SendCommand(ctx, socketPath, "launch", payload)
	if err != nil {
		return 0, err
	}
	var id int
	if err := json.Unmarshal(data, &id); err == nil {
		return id, nil
	}
	var idStr string
	if err := json.Unmarshal(data, &idStr); err == nil {
		parsed, err := strconv.Atoi(strings.TrimSpace(idStr))
		if err != nil {
			return 0, fmt.Errorf("decode launch window id %q: %w", idStr, err)
		}
		return parsed, nil
	}
	return 0, fmt.Errorf("decode launch response: %s", string(data))
}

// CloseWindow closes a Kitty window by ID.
func CloseWindow(ctx context.Context, socketPath string, windowID int) error {
	payload := map[string]any{
		"match": fmt.Sprintf("id:%d", windowID),
	}
	_, err := SendCommand(ctx, socketPath, "close-window", payload)
	return err
}

// FocusTab focuses a Kitty tab by ID.
func FocusTab(ctx context.Context, socketPath string, tabID int) error {
	payload := map[string]any{
		"match": fmt.Sprintf("id:%d", tabID),
	}
	_, err := SendCommand(ctx, socketPath, "focus-tab", payload)
	return err
}

// CloseTab closes a Kitty tab by ID.
func CloseTab(ctx context.Context, socketPath string, tabID int) error {
	payload := map[string]any{
		"match": fmt.Sprintf("id:%d", tabID),
	}
	_, err := SendCommand(ctx, socketPath, "close-tab", payload)
	return err
}

// SetWindowTitle sets the title of a Kitty window by ID.
func SetWindowTitle(ctx context.Context, socketPath string, windowID int, title string) error {
	payload := map[string]any{
		"match": fmt.Sprintf("id:%d", windowID),
		"title": title,
	}
	_, err := SendCommand(ctx, socketPath, "set-window-title", payload)
	return err
}

// ThemeColors maps Kitty's live color table to xterm.js ITheme JSON keys.
type ThemeColors = backend.ThemeColors

// ParseKittyColors parses key-value color output returned by `kitty @ get-colors`.
func ParseKittyColors(raw string) *ThemeColors {
	c := &ThemeColors{}
	found := false
	for _, line := range strings.Split(raw, "\n") {
		fields := strings.Fields(strings.TrimSpace(line))
		if len(fields) < 2 {
			continue
		}
		key, val := fields[0], fields[1]
		if !strings.HasPrefix(val, "#") {
			continue
		}
		switch key {
		case "background":
			c.Background = val
			found = true
		case "foreground":
			c.Foreground = val
			found = true
		case "cursor":
			c.Cursor = val
			found = true
		case "selection_background":
			c.SelectionBackground = val
		case "selection_foreground":
			c.SelectionForeground = val
		case "active_tab_background":
			c.ActiveTabBackground = val
		case "active_tab_foreground":
			c.ActiveTabForeground = val
		case "active_border_color":
			c.ActiveBorderColor = val
		case "color0":
			c.Black = val
			found = true
		case "color1":
			c.Red = val
		case "color2":
			c.Green = val
		case "color3":
			c.Yellow = val
		case "color4":
			c.Blue = val
		case "color5":
			c.Magenta = val
		case "color6":
			c.Cyan = val
		case "color7":
			c.White = val
		case "color8":
			c.BrightBlack = val
		case "color9":
			c.BrightRed = val
		case "color10":
			c.BrightGreen = val
		case "color11":
			c.BrightYellow = val
		case "color12":
			c.BrightBlue = val
		case "color13":
			c.BrightMagenta = val
		case "color14":
			c.BrightCyan = val
		case "color15":
			c.BrightWhite = val
		}
	}
	if !found {
		return nil
	}
	return c
}

// GetColors fetches the live color palette of a Kitty window via `get-colors`.
func GetColors(ctx context.Context, socketPath string, windowID int) (*ThemeColors, error) {
	payload := map[string]any{
		"match": fmt.Sprintf("id:%d", windowID),
	}
	data, err := SendCommand(ctx, socketPath, "get-colors", payload)
	if err != nil {
		return nil, err
	}
	var raw string
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, fmt.Errorf("decode get-colors: %w", err)
	}
	return ParseKittyColors(raw), nil
}

// NormalizeScrollAmount converts a scroll shortcut or integer line delta into
// Kitty's scroll-window RC `amount` payload format.
func NormalizeScrollAmount(amount any) ([]any, error) {
	return backend.NormalizeScrollAmount(amount)
}

// ScrollWindow scrolls a Kitty window by a shortcut ("page_up", "page_down", "home", "end")
// or an integer line delta.
func ScrollWindow(ctx context.Context, socketPath string, windowID int, amount any) error {
	normalized, err := NormalizeScrollAmount(amount)
	if err != nil {
		return err
	}
	payload := map[string]any{
		"match":  fmt.Sprintf("id:%d", windowID),
		"amount": normalized,
	}
	_, err = SendCommand(ctx, socketPath, "scroll-window", payload)
	return err
}
