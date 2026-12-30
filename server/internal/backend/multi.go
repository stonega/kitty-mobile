package backend

import (
	"context"
	"errors"
	"strings"
)

const (
	TmuxPrefix    = "tmux:"
	GhosttyPrefix = "ghostty:"
)

var errUnknownTarget = errors.New("socket not found or not allowed")

// MultiBackend multiplexes multiple terminal backends (e.g. Kitty and tmux)
// behind a single Backend interface, dispatching by socket prefix.
type MultiBackend struct {
	backends []Backend
	byName   map[string]Backend
}

// NewMulti creates a MultiBackend from the supplied non-nil backends in priority order.
func NewMulti(backends ...Backend) *MultiBackend {
	m := &MultiBackend{
		byName: make(map[string]Backend, len(backends)),
	}
	for _, b := range backends {
		if b == nil {
			continue
		}
		name := b.Name()
		if _, dup := m.byName[name]; dup {
			continue
		}
		m.backends = append(m.backends, b)
		m.byName[name] = b
	}
	return m
}

func (m *MultiBackend) Name() string {
	if len(m.backends) == 1 {
		return m.backends[0].Name()
	}
	return "multi"
}

// EnabledNames returns the names of all registered backends in registration order.
func (m *MultiBackend) EnabledNames() []string {
	names := make([]string, 0, len(m.backends))
	for _, b := range m.backends {
		names = append(names, b.Name())
	}
	return names
}

// Capabilities returns the union of capabilities across all enabled backends.
func (m *MultiBackend) Capabilities() Capabilities {
	var union Capabilities
	for _, b := range m.backends {
		c := b.Capabilities()
		union.ANSICapture = union.ANSICapture || c.ANSICapture
		union.Scrollback = union.Scrollback || c.Scrollback
		union.Colors = union.Colors || c.Colors
		union.Graphics = union.Graphics || c.Graphics
		union.Scroll = union.Scroll || c.Scroll
		union.Tabs = union.Tabs || c.Tabs
		union.Splits = union.Splits || c.Splits
		union.WindowTitle = union.WindowTitle || c.WindowTitle
	}
	return union
}

func (m *MultiBackend) resolve(socket string) Backend {
	if strings.HasPrefix(socket, TmuxPrefix) {
		return m.byName["tmux"]
	}
	if strings.HasPrefix(socket, GhosttyPrefix) {
		return m.byName["ghostty"]
	}
	if b := m.byName["kitty"]; b != nil {
		return b
	}
	return nil
}

// CapabilitiesFor returns the capabilities of the backend handling socket.
func (m *MultiBackend) CapabilitiesFor(socket string) Capabilities {
	if b := m.resolve(socket); b != nil {
		return b.Capabilities()
	}
	return Capabilities{}
}

func (m *MultiBackend) Discover(ctx context.Context) ([]string, error) {
	var (
		all      []string
		firstErr error
		anyOK    bool
	)
	for _, b := range m.backends {
		sockets, err := b.Discover(ctx)
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		anyOK = true
		all = append(all, sockets...)
	}
	if !anyOK && firstErr != nil {
		return nil, firstErr
	}
	return all, nil
}

func (m *MultiBackend) ValidateTarget(socket string) bool {
	b := m.resolve(socket)
	if b == nil {
		return false
	}
	return b.ValidateTarget(socket)
}

func (m *MultiBackend) ListInstances(ctx context.Context) ([]Instance, error) {
	var (
		all      []Instance
		firstErr error
		anyOK    bool
	)
	for _, b := range m.backends {
		instances, err := b.ListInstances(ctx)
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		anyOK = true
		caps := b.Capabilities()
		name := b.Name()
		for i := range instances {
			if instances[i].Backend == "" {
				instances[i].Backend = name
			}
			if instances[i].Capabilities == nil {
				c := caps
				instances[i].Capabilities = &c
			}
		}
		all = append(all, instances...)
	}
	if !anyOK && firstErr != nil {
		return nil, firstErr
	}
	if all == nil {
		all = []Instance{}
	}
	return all, nil
}

func (m *MultiBackend) GetWindowMeta(ctx context.Context, socket string, id int) (*Window, error) {
	b := m.resolve(socket)
	if b == nil {
		return nil, errUnknownTarget
	}
	return b.GetWindowMeta(ctx, socket, id)
}

func (m *MultiBackend) GetText(ctx context.Context, socket string, id int, extent string, ansi, cursor bool) (string, error) {
	b := m.resolve(socket)
	if b == nil {
		return "", errUnknownTarget
	}
	return b.GetText(ctx, socket, id, extent, ansi, cursor)
}

func (m *MultiBackend) SendText(ctx context.Context, socket string, id int, text string, bracketedPaste string) error {
	b := m.resolve(socket)
	if b == nil {
		return errUnknownTarget
	}
	return b.SendText(ctx, socket, id, text, bracketedPaste)
}

func (m *MultiBackend) SendKey(ctx context.Context, socket string, id int, keys []string) error {
	b := m.resolve(socket)
	if b == nil {
		return errUnknownTarget
	}
	return b.SendKey(ctx, socket, id, keys)
}

func (m *MultiBackend) FocusWindow(ctx context.Context, socket string, id int) error {
	b := m.resolve(socket)
	if b == nil {
		return errUnknownTarget
	}
	return b.FocusWindow(ctx, socket, id)
}

func (m *MultiBackend) CloseWindow(ctx context.Context, socket string, id int) error {
	b := m.resolve(socket)
	if b == nil {
		return errUnknownTarget
	}
	return b.CloseWindow(ctx, socket, id)
}

func (m *MultiBackend) LaunchWindow(ctx context.Context, socket string, opts LaunchOptions) (int, error) {
	b := m.resolve(socket)
	if b == nil {
		return 0, errUnknownTarget
	}
	return b.LaunchWindow(ctx, socket, opts)
}

func (m *MultiBackend) FocusTab(ctx context.Context, socket string, id int) error {
	b := m.resolve(socket)
	if b == nil {
		return errUnknownTarget
	}
	return b.FocusTab(ctx, socket, id)
}

func (m *MultiBackend) CloseTab(ctx context.Context, socket string, id int) error {
	b := m.resolve(socket)
	if b == nil {
		return errUnknownTarget
	}
	return b.CloseTab(ctx, socket, id)
}

func (m *MultiBackend) SetWindowTitle(ctx context.Context, socket string, id int, title string) error {
	b := m.resolve(socket)
	if b == nil {
		return errUnknownTarget
	}
	return b.SetWindowTitle(ctx, socket, id, title)
}

func (m *MultiBackend) ScrollWindow(ctx context.Context, socket string, id int, amount any) error {
	b := m.resolve(socket)
	if b == nil {
		return errUnknownTarget
	}
	return b.ScrollWindow(ctx, socket, id, amount)
}

func (m *MultiBackend) GetColors(ctx context.Context, socket string, id int) (*ThemeColors, error) {
	b := m.resolve(socket)
	if b == nil {
		return nil, errUnknownTarget
	}
	return b.GetColors(ctx, socket, id)
}

func (m *MultiBackend) WatchGraphics(ctx context.Context, socket string, id int, emit func(*Graphics) error) {
	b := m.resolve(socket)
	if b == nil {
		return
	}
	b.WatchGraphics(ctx, socket, id, emit)
}
