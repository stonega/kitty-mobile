//go:build !darwin

package ghostty

import (
	"context"

	"github.com/stonega/kitty-mobile/server/internal/backend"
)

type asTerminalRow struct {
	WindowID    string
	WindowName  string
	WindowFront bool
	TabID       string
	TabName     string
	TabIndex    int
	TabSelected bool
	TermID      string
	TermName    string
	TermFocused bool
	WorkingDir  string
	TTY         string
	PID         int
}

func (b *Backend) appleScriptAvailable() bool { return false }

func (b *Backend) listGhosttyAppleScript(_ context.Context) ([]asTerminalRow, error) {
	return nil, backend.ErrUnsupported
}

func (b *Backend) focusTerminalAS(_ context.Context, _ string) error {
	return nil
}

func (b *Backend) selectTabAS(_ context.Context, _ string) error {
	return backend.ErrUnsupported
}

func (b *Backend) closeTerminalAS(_ context.Context, _ string) error {
	return backend.ErrUnsupported
}

func (b *Backend) closeTabAS(_ context.Context, _ string) error {
	return backend.ErrUnsupported
}

func (b *Backend) setTitleAS(_ context.Context, _, _ string) error {
	return backend.ErrUnsupported
}

func (b *Backend) performActionAS(_ context.Context, _, _ string) error {
	return backend.ErrUnsupported
}

func (b *Backend) launchNative(_ context.Context, _, _, _, cwd, _, _, launchID string) (string, string, error) {
	if err := b.launchLinuxGhostty(cwd, launchID); err != nil {
		return "", "", err
	}
	return "", "", nil
}
