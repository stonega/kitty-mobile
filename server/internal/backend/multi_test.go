package backend

import (
	"context"
	"errors"
	"runtime"
	"testing"
)

type stubBackend struct {
	name      string
	caps      Capabilities
	sockets   []string
	instances []Instance
	discErr   error
	listErr   error
	calls     []string
}

func (s *stubBackend) Name() string               { return s.name }
func (s *stubBackend) Capabilities() Capabilities { return s.caps }
func (s *stubBackend) Discover(_ context.Context) ([]string, error) {
	if s.discErr != nil {
		return nil, s.discErr
	}
	return s.sockets, nil
}
func (s *stubBackend) ValidateTarget(socket string) bool {
	for _, cand := range s.sockets {
		if cand == socket {
			return true
		}
	}
	return false
}
func (s *stubBackend) ListInstances(_ context.Context) ([]Instance, error) {
	if s.listErr != nil {
		return nil, s.listErr
	}
	out := make([]Instance, len(s.instances))
	copy(out, s.instances)
	return out, nil
}
func (s *stubBackend) GetWindowMeta(_ context.Context, socket string, id int) (*Window, error) {
	s.calls = append(s.calls, "meta:"+socket)
	return &Window{ID: id, Title: s.name}, nil
}
func (s *stubBackend) GetText(_ context.Context, socket string, id int, extent string, ansi, cursor bool) (string, error) {
	s.calls = append(s.calls, "text:"+socket)
	return s.name + "-screen", nil
}
func (s *stubBackend) SendText(_ context.Context, socket string, _ int, _ string, _ string) error {
	s.calls = append(s.calls, "send-text:"+socket)
	return nil
}
func (s *stubBackend) SendKey(_ context.Context, socket string, _ int, _ []string) error {
	s.calls = append(s.calls, "send-key:"+socket)
	return nil
}
func (s *stubBackend) FocusWindow(_ context.Context, socket string, _ int) error {
	s.calls = append(s.calls, "focus-win:"+socket)
	return nil
}
func (s *stubBackend) CloseWindow(_ context.Context, socket string, _ int) error {
	s.calls = append(s.calls, "close-win:"+socket)
	return nil
}
func (s *stubBackend) LaunchWindow(_ context.Context, socket string, _ LaunchOptions) (int, error) {
	s.calls = append(s.calls, "launch:"+socket)
	return 7, nil
}
func (s *stubBackend) FocusTab(_ context.Context, socket string, _ int) error {
	s.calls = append(s.calls, "focus-tab:"+socket)
	return nil
}
func (s *stubBackend) CloseTab(_ context.Context, socket string, _ int) error {
	s.calls = append(s.calls, "close-tab:"+socket)
	return nil
}
func (s *stubBackend) SetWindowTitle(_ context.Context, socket string, _ int, _ string) error {
	s.calls = append(s.calls, "title:"+socket)
	return nil
}
func (s *stubBackend) ScrollWindow(_ context.Context, socket string, _ int, _ any) error {
	s.calls = append(s.calls, "scroll:"+socket)
	return nil
}
func (s *stubBackend) GetColors(_ context.Context, socket string, _ int) (*ThemeColors, error) {
	s.calls = append(s.calls, "colors:"+socket)
	if !s.caps.Colors {
		return nil, ErrUnsupported
	}
	return &ThemeColors{Background: "#000000"}, nil
}
func (s *stubBackend) WatchGraphics(_ context.Context, socket string, _ int, _ func(*Graphics) error) {
	s.calls = append(s.calls, "graphics:"+socket)
}

func TestMultiBackendDispatchAndCapabilities(t *testing.T) {
	k := &stubBackend{
		name:    "kitty",
		caps:    KittyCapabilities(),
		sockets: []string{"/tmp/kitty-1"},
		instances: []Instance{
			{Socket: "/tmp/kitty-1", Name: "kitty-1"},
		},
	}
	tm := &stubBackend{
		name:    "tmux",
		caps:    TmuxCapabilities(),
		sockets: []string{"tmux:/tmp/tmux-501/default"},
		instances: []Instance{
			{Socket: "tmux:/tmp/tmux-501/default", Name: "tmux-default"},
		},
	}
	gh := &stubBackend{
		name:    "ghostty",
		caps:    GhosttyCapabilities(),
		sockets: []string{"ghostty:local"},
		instances: []Instance{
			{Socket: "ghostty:local", Name: "Ghostty"},
		},
	}
	mb := NewMulti(k, gh, tm)

	if mb.Name() != "multi" {
		t.Fatalf("Name() = %q, want multi", mb.Name())
	}
	names := mb.EnabledNames()
	if len(names) != 3 || names[0] != "kitty" || names[1] != "ghostty" || names[2] != "tmux" {
		t.Fatalf("EnabledNames() = %v", names)
	}

	sockets, err := mb.Discover(t.Context())
	if err != nil || len(sockets) != 3 {
		t.Fatalf("Discover() = %v, %v", sockets, err)
	}

	if !mb.ValidateTarget("/tmp/kitty-1") || !mb.ValidateTarget("ghostty:local") || !mb.ValidateTarget("tmux:/tmp/tmux-501/default") {
		t.Fatal("expected all valid targets to pass ValidateTarget")
	}
	if mb.ValidateTarget("/tmp/kitty-nope") || mb.ValidateTarget("ghostty:nope") || mb.ValidateTarget("tmux:/tmp/nope") {
		t.Fatal("expected unknown targets to fail ValidateTarget")
	}

	if !mb.CapabilitiesFor("/tmp/kitty-1").Colors || !mb.CapabilitiesFor("/tmp/kitty-1").Graphics {
		t.Fatal("expected Kitty target to have colors and graphics")
	}
	ghCaps := mb.CapabilitiesFor("ghostty:local")
	if !ghCaps.ANSICapture || !ghCaps.Scrollback || !ghCaps.Colors || !ghCaps.Graphics {
		t.Fatalf("unexpected ghostty capabilities: %+v", ghCaps)
	}
	if want := runtime.GOOS == "darwin"; ghCaps.Splits != want || ghCaps.Tabs != want || ghCaps.Scroll != want {
		t.Fatalf("Ghostty on %s: want splits, tabs and scroll = %t, got %+v", runtime.GOOS, want, ghCaps)
	}
	tmuxCaps := mb.CapabilitiesFor("tmux:/tmp/tmux-501/default")
	if !tmuxCaps.ANSICapture || !tmuxCaps.Scrollback || tmuxCaps.Colors || tmuxCaps.Graphics {
		t.Fatalf("unexpected tmux capabilities: %+v", tmuxCaps)
	}

	instances, err := mb.ListInstances(t.Context())
	if err != nil || len(instances) != 3 {
		t.Fatalf("ListInstances() = %v, %v", instances, err)
	}
	if instances[0].Backend != "kitty" || instances[0].Capabilities == nil || !instances[0].Capabilities.Graphics {
		t.Fatalf("unexpected kitty instance metadata: %+v", instances[0])
	}
	if instances[1].Backend != "ghostty" || instances[1].Capabilities == nil || !instances[1].Capabilities.Graphics || !instances[1].Capabilities.Colors || !instances[1].Capabilities.ANSICapture {
		t.Fatalf("unexpected ghostty instance metadata: %+v", instances[1])
	}
	if instances[2].Backend != "tmux" || instances[2].Capabilities == nil || instances[2].Capabilities.Graphics || !instances[2].Capabilities.ANSICapture {
		t.Fatalf("unexpected tmux instance metadata: %+v", instances[2])
	}

	// Verify prefix dispatch for operations.
	txt, err := mb.GetText(t.Context(), "ghostty:local", 1, "screen", true, true)
	if err != nil || txt != "ghostty-screen" {
		t.Fatalf("GetText ghostty = %q, %v", txt, err)
	}
	txt, err = mb.GetText(t.Context(), "tmux:/tmp/tmux-501/default", 1, "screen", true, true)
	if err != nil || txt != "tmux-screen" {
		t.Fatalf("GetText tmux = %q, %v", txt, err)
	}
	txt, err = mb.GetText(t.Context(), "/tmp/kitty-1", 1, "screen", true, true)
	if err != nil || txt != "kitty-screen" {
		t.Fatalf("GetText kitty = %q, %v", txt, err)
	}
	if cols, err := mb.GetColors(t.Context(), "ghostty:local", 1); err != nil || cols == nil || cols.Background != "#000000" {
		t.Fatalf("GetColors ghostty = %+v, %v", cols, err)
	}
	if _, err := mb.GetColors(t.Context(), "tmux:/tmp/tmux-501/default", 1); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("expected ErrUnsupported for tmux GetColors, got %v", err)
	}
	if cols, err := mb.GetColors(t.Context(), "/tmp/kitty-1", 1); err != nil || cols == nil || cols.Background != "#000000" {
		t.Fatalf("GetColors kitty = %+v, %v", cols, err)
	}
}

func TestMultiBackendSingleIsolationAndPartialFailure(t *testing.T) {
	tm := &stubBackend{
		name:    "tmux",
		caps:    TmuxCapabilities(),
		sockets: []string{"tmux:/tmp/tmux-501/default"},
	}
	onlyTmux := NewMulti(tm)
	if onlyTmux.Name() != "tmux" {
		t.Fatalf("Name() = %q, want tmux", onlyTmux.Name())
	}
	if onlyTmux.ValidateTarget("/tmp/kitty-1") {
		t.Fatal("tmux-only MultiBackend must reject kitty sockets")
	}
	if _, err := onlyTmux.GetText(t.Context(), "/tmp/kitty-1", 1, "screen", true, true); err == nil {
		t.Fatal("expected error routing kitty socket on tmux-only backend")
	}

	// One failing backend must not break discovery/listing when another succeeds.
	failingKitty := &stubBackend{
		name:    "kitty",
		caps:    KittyCapabilities(),
		discErr: errors.New("glob error"),
		listErr: errors.New("list error"),
	}
	mb := NewMulti(failingKitty, tm)
	socks, err := mb.Discover(t.Context())
	if err != nil || len(socks) != 1 || socks[0] != "tmux:/tmp/tmux-501/default" {
		t.Fatalf("Discover with partial error = %v, %v", socks, err)
	}
	insts, err := mb.ListInstances(t.Context())
	if err != nil || len(insts) != 0 {
		t.Fatalf("ListInstances with partial error = %v, %v", insts, err)
	}
}
