package backend

import (
	"context"
	"errors"
	"runtime"
)

// ErrUnsupported is returned when a backend does not support an optional capability.
var ErrUnsupported = errors.New("operation not supported by backend")

// Capabilities describes what optional and core features a terminal backend supports.
type Capabilities struct {
	ANSICapture bool `json:"ansi_capture"`
	Scrollback  bool `json:"scrollback"`
	Colors      bool `json:"colors"`
	Graphics    bool `json:"graphics"`
	Scroll      bool `json:"scroll"`
	Tabs        bool `json:"tabs"`
	Splits      bool `json:"splits"`
	WindowTitle bool `json:"window_title"`
}

// KittyCapabilities returns the full capability set for the Kitty backend.
func KittyCapabilities() Capabilities {
	return Capabilities{
		ANSICapture: true,
		Scrollback:  true,
		Colors:      true,
		Graphics:    true,
		Scroll:      true,
		Tabs:        true,
		Splits:      true,
		WindowTitle: true,
	}
}

// TmuxCapabilities returns the capability set for the tmux backend.
func TmuxCapabilities() Capabilities {
	return Capabilities{
		ANSICapture: true,
		Scrollback:  true,
		Colors:      false,
		Graphics:    false,
		Scroll:      true,
		Tabs:        true,
		Splits:      true,
		WindowTitle: true,
	}
}

// GhosttyCapabilitiesForOS returns the platform-accurate capability set for
// the native Ghostty backend. macOS exposes Ghostty's AppleScript API (tabs,
// splits, desktop scroll); Linux operates via `kitty-bridge wrap` + CLI launch.
func GhosttyCapabilitiesForOS(goos string) Capabilities {
	hasAppleScript := goos == "darwin"
	return Capabilities{
		ANSICapture: true,
		Scrollback:  true,
		Colors:      false,
		Graphics:    false,
		Scroll:      hasAppleScript,
		Tabs:        hasAppleScript,
		Splits:      hasAppleScript,
		WindowTitle: true,
	}
}

// GhosttyCapabilities returns the capability set for the native Ghostty backend
// on the current OS.
func GhosttyCapabilities() Capabilities {
	return GhosttyCapabilitiesForOS(runtime.GOOS)
}

type ForegroundProcess struct {
	Cmdline []string `json:"cmdline"`
	Cwd     string   `json:"cwd"`
	PID     int      `json:"pid"`
}

type ProgramStatus struct {
	App      string `json:"app"`
	ID       string `json:"id"`
	Kind     any    `json:"kind"`
	Msg      string `json:"msg"`
	Progress any    `json:"progress"`
	State    string `json:"state"`
	Title    string `json:"title"`
}

type Window struct {
	ID                    int                 `json:"id"`
	Title                 string              `json:"title"`
	Cwd                   string              `json:"cwd"`
	Columns               int                 `json:"columns"`
	Lines                 int                 `json:"lines"`
	PID                   int                 `json:"pid"`
	Cmdline               []string            `json:"cmdline"`
	ForegroundProcesses   []ForegroundProcess `json:"foreground_processes"`
	ProgramStatus         []ProgramStatus     `json:"program_status"`
	IsActive              bool                `json:"is_active"`
	IsFocused             bool                `json:"is_focused"`
	IsSelf                bool                `json:"is_self"`
	AtPrompt              bool                `json:"at_prompt"`
	InAlternateScreen     bool                `json:"in_alternate_screen"`
	NeedsAttention        bool                `json:"needs_attention"`
	HasActivitySinceFocus bool                `json:"has_activity_since_last_focus"`
	LastReportedCmdline   string              `json:"last_reported_cmdline"`
	SessionName           string              `json:"session_name"`
	PreviewLine           string              `json:"preview_line,omitempty"`
	Status                string              `json:"status,omitempty"`
}

type Tab struct {
	ID        int      `json:"id"`
	Title     string   `json:"title"`
	IsActive  bool     `json:"is_active"`
	IsFocused bool     `json:"is_focused"`
	Layout    string   `json:"layout"`
	Windows   []Window `json:"windows"`
}

type OSWindow struct {
	ID        int   `json:"id"`
	IsActive  bool  `json:"is_active"`
	IsFocused bool  `json:"is_focused"`
	Tabs      []Tab `json:"tabs"`
}

type Instance struct {
	Socket       string        `json:"socket"`
	Name         string        `json:"name"`
	Backend      string        `json:"backend,omitempty"`
	Capabilities *Capabilities `json:"capabilities,omitempty"`
	Error        string        `json:"error,omitempty"`
	OSWindows    []OSWindow    `json:"os_windows"`
}

type LaunchOptions struct {
	SourceWindowID int    `json:"source_window_id,omitempty"`
	Cwd            string `json:"cwd,omitempty"`
	Title          string `json:"title,omitempty"`
	Type           string `json:"type,omitempty"`
	Location       string `json:"location,omitempty"`
}

// ThemeColors maps a terminal's live color table to xterm.js ITheme JSON keys.
type ThemeColors struct {
	Background          string `json:"background,omitempty"`
	Foreground          string `json:"foreground,omitempty"`
	Cursor              string `json:"cursor,omitempty"`
	SelectionBackground string `json:"selectionBackground,omitempty"`
	SelectionForeground string `json:"selectionForeground,omitempty"`
	ActiveTabBackground string `json:"activeTabBackground,omitempty"`
	ActiveTabForeground string `json:"activeTabForeground,omitempty"`
	ActiveBorderColor   string `json:"activeBorderColor,omitempty"`
	Black               string `json:"black,omitempty"`
	Red                 string `json:"red,omitempty"`
	Green               string `json:"green,omitempty"`
	Yellow              string `json:"yellow,omitempty"`
	Blue                string `json:"blue,omitempty"`
	Magenta             string `json:"magenta,omitempty"`
	Cyan                string `json:"cyan,omitempty"`
	White               string `json:"white,omitempty"`
	BrightBlack         string `json:"brightBlack,omitempty"`
	BrightRed           string `json:"brightRed,omitempty"`
	BrightGreen         string `json:"brightGreen,omitempty"`
	BrightYellow        string `json:"brightYellow,omitempty"`
	BrightBlue          string `json:"brightBlue,omitempty"`
	BrightMagenta       string `json:"brightMagenta,omitempty"`
	BrightCyan          string `json:"brightCyan,omitempty"`
	BrightWhite         string `json:"brightWhite,omitempty"`
}

// Graphics is a transparent overlay positioned in fractional terminal cells.
type Graphics struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
	PNG    []byte  `json:"png"`
}

// Backend is the terminal provider interface implemented by Kitty, tmux, and MultiBackend.
type Backend interface {
	Name() string
	Capabilities() Capabilities
	Discover(ctx context.Context) ([]string, error)
	ValidateTarget(socket string) bool
	ListInstances(ctx context.Context) ([]Instance, error)
	GetWindowMeta(ctx context.Context, socket string, id int) (*Window, error)
	GetText(ctx context.Context, socket string, id int, extent string, ansi, cursor bool) (string, error)
	SendText(ctx context.Context, socket string, id int, text string, bracketedPaste string) error
	SendKey(ctx context.Context, socket string, id int, keys []string) error
	FocusWindow(ctx context.Context, socket string, id int) error
	CloseWindow(ctx context.Context, socket string, id int) error
	LaunchWindow(ctx context.Context, socket string, opts LaunchOptions) (int, error)
	FocusTab(ctx context.Context, socket string, id int) error
	CloseTab(ctx context.Context, socket string, id int) error
	SetWindowTitle(ctx context.Context, socket string, id int, title string) error
	ScrollWindow(ctx context.Context, socket string, id int, amount any) error
	GetColors(ctx context.Context, socket string, id int) (*ThemeColors, error)
	WatchGraphics(ctx context.Context, socket string, id int, emit func(*Graphics) error)
}

// TargetCapabilitiesProvider is optionally implemented by multiplexing backends
// (such as MultiBackend) to report per-target capabilities.
type TargetCapabilitiesProvider interface {
	CapabilitiesFor(socket string) Capabilities
}

// EnabledBackendsProvider is optionally implemented by backends that report
// the list of active backend names (e.g. ["kitty", "tmux"]).
type EnabledBackendsProvider interface {
	EnabledNames() []string
}
