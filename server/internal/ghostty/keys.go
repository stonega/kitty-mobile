package ghostty

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode"
)

var trailingPlusRe = regexp.MustCompile(`\+\s*\+$`)

type csiTildeKey struct {
	code int
}

var tildeKeys = map[string]csiTildeKey{
	"insert":    {2},
	"ins":       {2},
	"delete":    {3},
	"del":       {3},
	"page_up":   {5},
	"pgup":      {5},
	"page_down": {6},
	"pgdn":      {6},
	"f5":        {15},
	"f6":        {17},
	"f7":        {18},
	"f8":        {19},
	"f9":        {20},
	"f10":       {21},
	"f11":       {23},
	"f12":       {24},
}

var csiLetterKeys = map[string]byte{
	"up":    'A',
	"down":  'B',
	"right": 'C',
	"left":  'D',
	"home":  'H',
	"end":   'F',
}

var ss3FunctionKeys = map[string]byte{
	"f1": 'P',
	"f2": 'Q',
	"f3": 'R',
	"f4": 'S',
}

// EncodeKittyKey converts a Kitty send-key specification (e.g. "ctrl+c",
// "shift+tab", "alt+up", "page_up", "enter") into raw VT/xterm bytes suitable
// for writing directly to a PTY master.
func EncodeKittyKey(spec string) ([]byte, error) {
	trimmed := strings.TrimSpace(spec)
	if trimmed == "" {
		return nil, errors.New("empty key specification")
	}
	for _, r := range trimmed {
		if unicode.IsControl(r) {
			return nil, fmt.Errorf("invalid control character in key %q", spec)
		}
	}

	if trimmed == "+" {
		return []byte("+"), nil
	}

	hasTrailingPlus := trailingPlusRe.MatchString(trimmed)
	body := trimmed
	if hasTrailingPlus {
		body = trailingPlusRe.ReplaceAllString(trimmed, "")
	}

	rawParts := strings.Split(body, "+")
	var (
		hasCtrl  bool
		hasAlt   bool
		hasShift bool
		hasSuper bool
		rest     []string
	)
	for _, p := range rawParts {
		tok := strings.ToLower(strings.TrimSpace(p))
		if tok == "" {
			continue
		}
		switch tok {
		case "ctrl", "control":
			hasCtrl = true
		case "alt", "meta", "opt", "option":
			hasAlt = true
		case "shift":
			hasShift = true
		case "super", "cmd", "command":
			hasSuper = true
		default:
			rest = append(rest, tok)
		}
	}
	if hasTrailingPlus {
		rest = append(rest, "+")
	}
	if len(rest) == 0 {
		return nil, fmt.Errorf("missing base key in %q", spec)
	}
	base := strings.Join(rest, "+")

	modParam := xtermModParam(hasShift, hasAlt, hasCtrl, hasSuper)

	switch base {
	case "enter", "return", "kp_enter":
		if hasAlt {
			return []byte("\x1b\r"), nil
		}
		return []byte("\r"), nil
	case "escape", "esc":
		return []byte("\x1b"), nil
	case "tab":
		if hasShift {
			return []byte("\x1b[Z"), nil
		}
		if hasAlt {
			return []byte("\x1b\t"), nil
		}
		return []byte("\t"), nil
	case "btab":
		return []byte("\x1b[Z"), nil
	case "space":
		if hasCtrl {
			if hasAlt {
				return []byte("\x1b\x00"), nil
			}
			return []byte{0x00}, nil
		}
		if hasAlt {
			return []byte("\x1b "), nil
		}
		return []byte(" "), nil
	case "backspace":
		if hasCtrl {
			if hasAlt {
				return []byte("\x1b\x08"), nil
			}
			return []byte{0x08}, nil
		}
		if hasAlt {
			return []byte("\x1b\x7f"), nil
		}
		return []byte{0x7f}, nil
	}

	if letter, ok := csiLetterKeys[base]; ok {
		if modParam > 1 {
			return []byte(fmt.Sprintf("\x1b[1;%d%c", modParam, letter)), nil
		}
		return []byte{'\x1b', '[', letter}, nil
	}
	if fn, ok := ss3FunctionKeys[base]; ok {
		if modParam > 1 {
			return []byte(fmt.Sprintf("\x1b[1;%d%c", modParam, fn)), nil
		}
		return []byte{'\x1b', 'O', fn}, nil
	}
	if tk, ok := tildeKeys[base]; ok {
		if modParam > 1 {
			return []byte(fmt.Sprintf("\x1b[%d;%d~", tk.code, modParam)), nil
		}
		return []byte(fmt.Sprintf("\x1b[%d~", tk.code)), nil
	}

	runes := []rune(base)
	if len(runes) != 1 || !unicode.IsPrint(runes[0]) {
		return nil, fmt.Errorf("unsupported key %q", spec)
	}
	r := runes[0]

	if hasCtrl {
		ctrlByte, ok := ctrlCodeForRune(r)
		if !ok {
			return nil, fmt.Errorf("unsupported ctrl key %q", spec)
		}
		if hasAlt {
			return []byte{'\x1b', ctrlByte}, nil
		}
		return []byte{ctrlByte}, nil
	}

	if hasShift && unicode.IsLetter(r) {
		r = unicode.ToUpper(r)
	}
	out := []byte(string(r))
	if hasAlt {
		return append([]byte{'\x1b'}, out...), nil
	}
	return out, nil
}

// EncodeKittyKeys encodes a slice of Kitty key specs into concatenated raw bytes.
func EncodeKittyKeys(keys []string) ([]byte, error) {
	var out []byte
	for _, k := range keys {
		if strings.TrimSpace(k) == "" {
			continue
		}
		seq, err := EncodeKittyKey(k)
		if err != nil {
			return nil, err
		}
		out = append(out, seq...)
	}
	return out, nil
}

func xtermModParam(shift, alt, ctrl, super bool) int {
	bits := 0
	if shift {
		bits |= 1
	}
	if alt {
		bits |= 2
	}
	if ctrl {
		bits |= 4
	}
	if super {
		bits |= 8
	}
	if bits == 0 {
		return 1
	}
	return bits + 1
}

func ctrlCodeForRune(r rune) (byte, bool) {
	r = unicode.ToLower(r)
	if r >= 'a' && r <= 'z' {
		return byte(r-'a') + 1, true
	}
	switch r {
	case '@', '2', ' ':
		return 0x00, true
	case '[', '3':
		return 0x1b, true
	case '\\', '4':
		return 0x1c, true
	case ']', '5':
		return 0x1d, true
	case '^', '6':
		return 0x1e, true
	case '_', '/', '7':
		return 0x1f, true
	case '?', '8':
		return 0x7f, true
	default:
		return 0, false
	}
}
