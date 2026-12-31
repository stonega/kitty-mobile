//go:build darwin || linux

package ghostty

import (
	"bytes"
	"fmt"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
	"golang.org/x/term"
)

func TestParseX11Color(t *testing.T) {
	cases := []struct {
		in   string
		want string
		ok   bool
	}{
		{"rgb:1e1e/1e1e/2e2e", "#1e1e2e", true},
		{"rgb:ffff/0000/8080", "#ff0080", true},
		{"RGB:CD/D6/F4", "#cdd6f4", true},
		{"rgb:f/0/8", "#ff0088", true},
		{"rgb:fff/800/000", "#ff8000", true},
		{"#A1B2C3", "#a1b2c3", true},
		{"rgb:12345/00/00", "", false},
		{"rgb:zz/00/00", "", false},
		{"rgb:11/22", "", false},
		{"", "", false},
		{"#123", "", false},
	}
	for _, tc := range cases {
		got, ok := parseX11Color(tc.in)
		if ok != tc.ok || got != tc.want {
			t.Errorf("parseX11Color(%q) = (%q, %v), want (%q, %v)", tc.in, got, ok, tc.want, tc.ok)
		}
	}
}

func TestParseColorProbeOutput(t *testing.T) {
	var b bytes.Buffer
	// Stray keystroke before OSC.
	b.WriteString("pre")
	b.WriteString("\x1b]10;rgb:cdd6/d6d6/f4f4\x1b\\")
	// Arrow key between OSCs.
	b.WriteString("\x1b[A")
	b.WriteString("\x1b]11;rgb:1e/1e/2e\x07")
	b.WriteString("\x1b]12;rgb:f5e0/e0e0/dcdc\x1b\\")
	// Multi-pair OSC 4 + individual OSC 4.
	b.WriteString("\x1b]4;0;rgb:4545/4747/5a5a;1;rgb:f3f3/8b8b/a8a8\x1b\\")
	for i := 2; i < 16; i++ {
		fmt.Fprintf(&b, "\x1b]4;%d;rgb:%02x%02x/1010/2020\x1b\\", i, i*16, i*16)
	}
	b.WriteString("mid")
	b.WriteString("\x1b[?62;22c")
	b.WriteString("post\r")

	colors, leftover := parseColorProbeOutput(b.Bytes())
	if colors == nil {
		t.Fatal("expected parsed ThemeColors, got nil")
	}
	if colors.Foreground != "#cdd6f4" {
		t.Errorf("Foreground = %q, want #cdd6f4", colors.Foreground)
	}
	if colors.Background != "#1e1e2e" {
		t.Errorf("Background = %q, want #1e1e2e", colors.Background)
	}
	if colors.Cursor != "#f5e0dc" {
		t.Errorf("Cursor = %q, want #f5e0dc", colors.Cursor)
	}
	if colors.Black != "#45475a" || colors.Red != "#f38ba8" || colors.Green != "#201020" || colors.BrightWhite != "#f01020" {
		t.Errorf("unexpected ANSI colors: %+v", colors)
	}
	wantLeftover := "pre\x1b[Amidpost\r"
	if string(leftover) != wantLeftover {
		t.Errorf("leftover = %q, want %q", string(leftover), wantLeftover)
	}

	// Incomplete trailing OSC / DA1 on timeout must be stripped without dropping prior user keys.
	c2, l2 := parseColorProbeOutput([]byte("typed\x1b]10;rgb:1111/22"))
	if c2 != nil || string(l2) != "typed" {
		t.Errorf("truncated OSC: got (%+v, %q), want (nil, \"typed\")", c2, string(l2))
	}
	c3, l3 := parseColorProbeOutput([]byte("ok\x1b[?62;"))
	if c3 != nil || string(l3) != "ok" {
		t.Errorf("truncated DA1: got (%+v, %q), want (nil, \"ok\")", c3, string(l3))
	}
}

func TestProbeTerminalColorsLivePTYAndEarlyStop(t *testing.T) {
	master, slave, _, err := openPTY()
	if err != nil {
		t.Fatalf("openPTY: %v", err)
	}
	defer master.Close()
	defer slave.Close()

	st, err := term.MakeRaw(int(slave.Fd()))
	if err != nil {
		t.Fatalf("MakeRaw: %v", err)
	}
	defer func() { _ = term.Restore(int(slave.Fd()), st) }()

	gotQuery := make(chan string, 1)
	go func() {
		var acc bytes.Buffer
		buf := make([]byte, 1024)
		for {
			n, rerr := master.Read(buf)
			if n > 0 {
				acc.Write(buf[:n])
				if strings.Contains(acc.String(), "\x1b[c") {
					gotQuery <- acc.String()
					// Reply with OSC colors + interleaved user keystrokes + DA1 sentinel.
					reply := "ls" +
						"\x1b]10;rgb:ecec/efef/f4f4\x1b\\" +
						"\x1b]11;rgb:2e2e/3434/4040\x1b\\" +
						"\x1b]12;rgb:8888/c0c0/d0d0\x1b\\" +
						"\x1b]4;0;rgb:3b3b/4242/5252\x1b\\" +
						"\x1b]4;15;rgb:ecec/efef/f4f4\x1b\\" +
						"\x1b[?62;22c"
					_, _ = master.Write([]byte(reply))
					return
				}
			}
			if rerr != nil {
				return
			}
		}
	}()

	start := time.Now()
	colors, leftover := probeTerminalColors(int(slave.Fd()), slave, 500*time.Millisecond)
	elapsed := time.Since(start)

	if elapsed >= 250*time.Millisecond {
		t.Fatalf("expected early stop on DA1 well before 500ms timeout, took %v", elapsed)
	}
	select {
	case q := <-gotQuery:
		if !strings.Contains(q, "\x1b]10;?\x1b\\") || !strings.Contains(q, "\x1b]4;15;?\x1b\\") || !strings.HasSuffix(q, "\x1b[c") {
			t.Fatalf("unexpected query bytes: %q", q)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for OSC probe query")
	}

	if colors == nil {
		t.Fatal("expected non-nil probed colors")
	}
	if colors.Foreground != "#eceff4" || colors.Background != "#2e3440" || colors.Cursor != "#88c0d0" ||
		colors.Black != "#3b4252" || colors.BrightWhite != "#eceff4" {
		t.Fatalf("unexpected probed colors: %+v", colors)
	}
	if string(leftover) != "ls" {
		t.Fatalf("leftover = %q, want \"ls\"", string(leftover))
	}

	// Verify no background goroutine was leaked to steal subsequent input.
	if _, err := master.Write([]byte("X")); err != nil {
		t.Fatalf("master.Write post-probe: %v", err)
	}
	fds := []unix.PollFd{{Fd: int32(slave.Fd()), Events: unix.POLLIN}}
	n, err := unix.Poll(fds, 200)
	if err != nil || n != 1 {
		t.Fatalf("expected post-probe byte available on slave fd, poll=(%d, %v)", n, err)
	}
	var b [1]byte
	if rn, rerr := unix.Read(int(slave.Fd()), b[:]); rerr != nil || rn != 1 || b[0] != 'X' {
		t.Fatalf("post-probe read = (%q, %d, %v), want 'X'", string(b[:rn]), rn, rerr)
	}
}

func TestProbeTerminalColorsTimeoutNoLeak(t *testing.T) {
	master, slave, _, err := openPTY()
	if err != nil {
		t.Fatalf("openPTY: %v", err)
	}
	defer master.Close()
	defer slave.Close()

	st, err := term.MakeRaw(int(slave.Fd()))
	if err != nil {
		t.Fatalf("MakeRaw: %v", err)
	}
	defer func() { _ = term.Restore(int(slave.Fd()), st) }()

	// Drain outer master so slave writes never block, but never reply.
	go func() {
		buf := make([]byte, 1024)
		for {
			if _, rerr := master.Read(buf); rerr != nil {
				return
			}
		}
	}()

	start := time.Now()
	colors, leftover := probeTerminalColors(int(slave.Fd()), slave, 40*time.Millisecond)
	elapsed := time.Since(start)
	if colors != nil || len(leftover) != 0 {
		t.Fatalf("expected (nil, empty) on timeout, got (%+v, %q)", colors, string(leftover))
	}
	if elapsed > 300*time.Millisecond {
		t.Fatalf("probe took too long on timeout: %v", elapsed)
	}

	// Ensure no reader goroutine steals input written after timeout.
	_, _ = master.Write([]byte("Z"))
	fds := []unix.PollFd{{Fd: int32(slave.Fd()), Events: unix.POLLIN}}
	if n, err := unix.Poll(fds, 200); err != nil || n != 1 {
		t.Fatalf("expected post-timeout byte available, poll=(%d, %v)", n, err)
	}
	var b [1]byte
	if rn, rerr := unix.Read(int(slave.Fd()), b[:]); rerr != nil || rn != 1 || b[0] != 'Z' {
		t.Fatalf("post-timeout read = (%q, %d, %v), want 'Z'", string(b[:rn]), rn, rerr)
	}
}
