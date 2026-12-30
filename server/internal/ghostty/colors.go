package ghostty

import (
	"bytes"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/backend"
)

const (
	defaultColorProbeTimeout = 200 * time.Millisecond
	maxColorProbeBytes       = 64 * 1024
)

// buildColorProbeSequence constructs the OSC 10/11/12/4(0..15) color queries
// followed by a DA1 (\x1b[c) sentinel so terminals answer in order and we can
// terminate the read loop immediately when DA1 arrives.
func buildColorProbeSequence() []byte {
	var b bytes.Buffer
	b.Grow(320)
	b.WriteString("\x1b]10;?\x1b\\")
	b.WriteString("\x1b]11;?\x1b\\")
	b.WriteString("\x1b]12;?\x1b\\")
	for i := 0; i < 16; i++ {
		fmt.Fprintf(&b, "\x1b]4;%d;?\x1b\\", i)
	}
	b.WriteString("\x1b[c")
	return b.Bytes()
}

// parseX11Color converts an X11/OSC color specification such as
// "rgb:rrrr/gggg/bbbb", "rgb:rr/gg/bb", or "#RRGGBB" into lowercase "#rrggbb".
func parseX11Color(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", false
	}
	if strings.HasPrefix(s, "#") {
		hexPart := s[1:]
		if len(hexPart) == 6 {
			v, err := strconv.ParseUint(hexPart, 16, 32)
			if err == nil {
				return fmt.Sprintf("#%06x", v), true
			}
		}
		return "", false
	}
	lower := strings.ToLower(s)
	if !strings.HasPrefix(lower, "rgb:") {
		return "", false
	}
	parts := strings.Split(lower[4:], "/")
	if len(parts) != 3 {
		return "", false
	}
	var rgb [3]uint8
	for i, part := range parts {
		ch, ok := parseX11Channel(part)
		if !ok {
			return "", false
		}
		rgb[i] = ch
	}
	return fmt.Sprintf("#%02x%02x%02x", rgb[0], rgb[1], rgb[2]), true
}

func parseX11Channel(hexStr string) (uint8, bool) {
	if len(hexStr) < 1 || len(hexStr) > 4 {
		return 0, false
	}
	v, err := strconv.ParseUint(hexStr, 16, 16)
	if err != nil {
		return 0, false
	}
	switch len(hexStr) {
	case 1:
		return uint8(v * 0x11), true
	case 2:
		return uint8(v), true
	case 3:
		return uint8(v >> 4), true
	case 4:
		return uint8(v >> 8), true
	default:
		return 0, false
	}
}

// hasDA1Response reports whether buf contains a complete primary Device
// Attributes response (\x1b[?...c) outside of any OSC sequence.
func hasDA1Response(buf []byte) bool {
	for i := 0; i < len(buf); {
		if buf[i] == 0x1b && i+1 < len(buf) {
			if buf[i+1] == ']' {
				// Skip over OSC sequence so payloads cannot falsely match DA1.
				end := findOSCEnd(buf, i+2)
				if end < 0 {
					return false
				}
				i = end
				continue
			}
			if end := matchDA1At(buf, i); end > i {
				return true
			}
		}
		i++
	}
	return false
}

// findOSCEnd returns the index immediately past the OSC terminator (BEL, ST, or
// 8-bit ST) starting at start, or -1 if the OSC sequence is not yet terminated.
func findOSCEnd(buf []byte, start int) int {
	for j := start; j < len(buf); j++ {
		switch buf[j] {
		case 0x07, 0x9c:
			return j + 1
		case 0x1b:
			if j+1 < len(buf) && buf[j+1] == '\\' {
				return j + 2
			}
		}
	}
	return -1
}

// matchDA1At checks whether buf[i:] starts with a complete DA1 response
// (\x1b[?<digits/semicolons>c) and returns the index immediately after 'c',
// or -1 if not matched.
func matchDA1At(buf []byte, i int) int {
	if i+3 >= len(buf) || buf[i] != 0x1b || buf[i+1] != '[' || buf[i+2] != '?' {
		return -1
	}
	j := i + 3
	for j < len(buf) && ((buf[j] >= '0' && buf[j] <= '9') || buf[j] == ';') {
		j++
	}
	if j < len(buf) && buf[j] == 'c' {
		return j + 1
	}
	return -1
}

// isPartialDA1At checks whether buf[i:] is an incomplete trailing DA1 response
// (\x1b[? followed exclusively by digits/semicolons to EOF).
func isPartialDA1At(buf []byte, i int) bool {
	if i+2 >= len(buf) || buf[i] != 0x1b || buf[i+1] != '[' || buf[i+2] != '?' {
		return false
	}
	for j := i + 3; j < len(buf); j++ {
		if !((buf[j] >= '0' && buf[j] <= '9') || buf[j] == ';') {
			return false
		}
	}
	return true
}

func isColorOSCBody(body string) bool {
	return strings.HasPrefix(body, "10;") ||
		strings.HasPrefix(body, "11;") ||
		strings.HasPrefix(body, "12;") ||
		strings.HasPrefix(body, "4;")
}

// parseColorProbeOutput extracts queried OSC 4/10/11/12 theme colors and strips
// both those OSC responses and the DA1 sentinel response, returning all other
// bytes (user keystrokes typed during the probe) in leftover.
func parseColorProbeOutput(buf []byte) (*backend.ThemeColors, []byte) {
	if len(buf) == 0 {
		return nil, nil
	}

	colors := &backend.ThemeColors{}
	foundAny := false
	var leftover []byte

	for i := 0; i < len(buf); {
		if buf[i] == 0x1b && i+1 < len(buf) {
			if buf[i+1] == ']' {
				end := findOSCEnd(buf, i+2)
				if end > 0 {
					bodyEnd := end - 1
					if buf[end-1] == '\\' && end-2 >= i+2 && buf[end-2] == 0x1b {
						bodyEnd = end - 2
					}
					body := string(buf[i+2 : bodyEnd])
					if isColorOSCBody(body) {
						if applyColorOSC(colors, body) {
							foundAny = true
						}
						i = end
						continue
					}
				} else {
					// Unterminated OSC at end of buffer (e.g. deadline expired mid-response):
					// discard if it is clearly one of our queried color OSCs so we never
					// leak OSC garbage into the child shell.
					tail := string(buf[i+2:])
					if isColorOSCBody(tail) || tail == "" || tail == "1" || tail == "10" || tail == "11" || tail == "12" || tail == "4" {
						break
					}
				}
			} else if end := matchDA1At(buf, i); end > i {
				i = end
				continue
			} else if isPartialDA1At(buf, i) {
				break
			}
		}
		leftover = append(leftover, buf[i])
		i++
	}

	if !foundAny {
		return nil, leftover
	}
	return colors, leftover
}

func applyColorOSC(c *backend.ThemeColors, body string) bool {
	parts := strings.Split(body, ";")
	if len(parts) < 2 {
		return false
	}
	switch parts[0] {
	case "10":
		if hex, ok := parseX11Color(parts[1]); ok {
			c.Foreground = hex
			return true
		}
	case "11":
		if hex, ok := parseX11Color(parts[1]); ok {
			c.Background = hex
			return true
		}
	case "12":
		if hex, ok := parseX11Color(parts[1]); ok {
			c.Cursor = hex
			return true
		}
	case "4":
		applied := false
		for i := 1; i+1 < len(parts); i += 2 {
			idx, err := strconv.Atoi(strings.TrimSpace(parts[i]))
			if err != nil || idx < 0 || idx > 15 {
				continue
			}
			hex, ok := parseX11Color(parts[i+1])
			if !ok {
				continue
			}
			setANSIColor(c, idx, hex)
			applied = true
		}
		return applied
	}
	return false
}

func setANSIColor(c *backend.ThemeColors, idx int, hex string) {
	switch idx {
	case 0:
		c.Black = hex
	case 1:
		c.Red = hex
	case 2:
		c.Green = hex
	case 3:
		c.Yellow = hex
	case 4:
		c.Blue = hex
	case 5:
		c.Magenta = hex
	case 6:
		c.Cyan = hex
	case 7:
		c.White = hex
	case 8:
		c.BrightBlack = hex
	case 9:
		c.BrightRed = hex
	case 10:
		c.BrightGreen = hex
	case 11:
		c.BrightYellow = hex
	case 12:
		c.BrightBlue = hex
	case 13:
		c.BrightMagenta = hex
	case 14:
		c.BrightCyan = hex
	case 15:
		c.BrightWhite = hex
	}
}

func cloneThemeColors(c *backend.ThemeColors) *backend.ThemeColors {
	if c == nil {
		return nil
	}
	cp := *c
	return &cp
}
