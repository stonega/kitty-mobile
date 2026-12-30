package ghostty

import (
	"bytes"
	"testing"
)

func TestEncodeKittyKey(t *testing.T) {
	tests := []struct {
		spec string
		want []byte
	}{
		{"enter", []byte("\r")},
		{"return", []byte("\r")},
		{"alt+enter", []byte("\x1b\r")},
		{"escape", []byte("\x1b")},
		{"esc", []byte("\x1b")},
		{"tab", []byte("\t")},
		{"shift+tab", []byte("\x1b[Z")},
		{"space", []byte(" ")},
		{"ctrl+space", []byte{0x00}},
		{"backspace", []byte{0x7f}},
		{"ctrl+backspace", []byte{0x08}},
		{"alt+backspace", []byte("\x1b\x7f")},
		{"delete", []byte("\x1b[3~")},
		{"insert", []byte("\x1b[2~")},
		{"up", []byte("\x1b[A")},
		{"down", []byte("\x1b[B")},
		{"right", []byte("\x1b[C")},
		{"left", []byte("\x1b[D")},
		{"ctrl+up", []byte("\x1b[1;5A")},
		{"alt+right", []byte("\x1b[1;3C")},
		{"shift+left", []byte("\x1b[1;2D")},
		{"home", []byte("\x1b[H")},
		{"end", []byte("\x1b[F")},
		{"page_up", []byte("\x1b[5~")},
		{"page_down", []byte("\x1b[6~")},
		{"f1", []byte("\x1bOP")},
		{"f4", []byte("\x1bOS")},
		{"f5", []byte("\x1b[15~")},
		{"f12", []byte("\x1b[24~")},
		{"ctrl+c", []byte{0x03}},
		{"ctrl+d", []byte{0x04}},
		{"ctrl+l", []byte{0x0c}},
		{"ctrl+z", []byte{0x1a}},
		{"ctrl+alt+a", []byte{0x1b, 0x01}},
		{"alt+x", []byte("\x1bx")},
		{"shift+a", []byte("A")},
		{"+", []byte("+")},
		{";", []byte(";")},
		{"a", []byte("a")},
	}

	for _, tc := range tests {
		got, err := EncodeKittyKey(tc.spec)
		if err != nil {
			t.Fatalf("EncodeKittyKey(%q) unexpected error: %v", tc.spec, err)
		}
		if !bytes.Equal(got, tc.want) {
			t.Fatalf("EncodeKittyKey(%q) = %q (%x), want %q (%x)", tc.spec, got, got, tc.want, tc.want)
		}
	}

	for _, bad := range []string{"", "   ", "ctrl+", "ctrl+\n", "unknown_key"} {
		if _, err := EncodeKittyKey(bad); err == nil {
			t.Fatalf("EncodeKittyKey(%q) expected error, got nil", bad)
		}
	}
}

func TestEncodeKittyKeys(t *testing.T) {
	got, err := EncodeKittyKeys([]string{"ctrl+a", " ", "k", "enter"})
	if err != nil {
		t.Fatalf("EncodeKittyKeys: %v", err)
	}
	want := []byte{0x01, 'k', '\r'}
	if !bytes.Equal(got, want) {
		t.Fatalf("EncodeKittyKeys = %x, want %x", got, want)
	}
}
