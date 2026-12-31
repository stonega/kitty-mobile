package kitty

import (
	"context"

	"github.com/stonega/kitty-mobile/server/internal/backend"
)

// Backend implements backend.Backend over Kitty's Unix socket remote control protocol.
type Backend struct {
	SocketGlob string
}

// NewBackend creates a Kitty backend watching sockets matching socketGlob (default "/tmp/kitty-*").
func NewBackend(socketGlob string) *Backend {
	if socketGlob == "" {
		socketGlob = "/tmp/kitty-*"
	}
	return &Backend{SocketGlob: socketGlob}
}

var _ backend.Backend = (*Backend)(nil)

func (b *Backend) Name() string {
	return "kitty"
}

func (b *Backend) Capabilities() backend.Capabilities {
	return backend.KittyCapabilities()
}

func (b *Backend) Discover(_ context.Context) ([]string, error) {
	return DiscoverSockets(b.SocketGlob)
}

func (b *Backend) ValidateTarget(socket string) bool {
	return IsAllowedSocket(b.SocketGlob, socket)
}

func (b *Backend) ListInstances(ctx context.Context) ([]backend.Instance, error) {
	return ListInstances(ctx, b.SocketGlob)
}

func (b *Backend) GetWindowMeta(ctx context.Context, socket string, id int) (*backend.Window, error) {
	return GetWindowMeta(ctx, socket, id)
}

func (b *Backend) GetText(ctx context.Context, socket string, id int, extent string, ansi, cursor bool) (string, error) {
	return GetText(ctx, socket, id, extent, ansi, cursor)
}

func (b *Backend) SendText(ctx context.Context, socket string, id int, text string, bracketedPaste string) error {
	return SendText(ctx, socket, id, text, bracketedPaste)
}

func (b *Backend) SendKey(ctx context.Context, socket string, id int, keys []string) error {
	return SendKey(ctx, socket, id, keys)
}

func (b *Backend) FocusWindow(ctx context.Context, socket string, id int) error {
	return FocusWindow(ctx, socket, id)
}

func (b *Backend) CloseWindow(ctx context.Context, socket string, id int) error {
	return CloseWindow(ctx, socket, id)
}

func (b *Backend) LaunchWindow(ctx context.Context, socket string, opts backend.LaunchOptions) (int, error) {
	return LaunchWindow(ctx, socket, opts)
}

func (b *Backend) FocusTab(ctx context.Context, socket string, id int) error {
	return FocusTab(ctx, socket, id)
}

func (b *Backend) CloseTab(ctx context.Context, socket string, id int) error {
	return CloseTab(ctx, socket, id)
}

func (b *Backend) SetWindowTitle(ctx context.Context, socket string, id int, title string) error {
	return SetWindowTitle(ctx, socket, id, title)
}

func (b *Backend) ScrollWindow(ctx context.Context, socket string, id int, amount any) error {
	return ScrollWindow(ctx, socket, id, amount)
}

func (b *Backend) GetColors(ctx context.Context, socket string, id int) (*backend.ThemeColors, error) {
	return GetColors(ctx, socket, id)
}

func (b *Backend) WatchGraphics(ctx context.Context, socket string, id int, emit func(*backend.Graphics) error) {
	WatchGraphics(ctx, socket, id, emit)
}
