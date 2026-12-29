package tmux

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode"
)

var specialKeyMap = map[string]string{
	"enter":     "Enter",
	"return":    "Enter",
	"kp_enter":  "Enter",
	"escape":    "Escape",
	"esc":       "Escape",
	"tab":       "Tab",
	"space":     "Space",
	"backspace": "BSpace",
	"delete":    "DC",
	"del":       "DC",
	"insert":    "IC",
	"ins":       "IC",
	"up":        "Up",
	"down":      "Down",
	"left":      "Left",
	"right":     "Right",
	"home":      "Home",
	"end":       "End",
	"page_up":   "PPage",
	"pgup":      "PPage",
	"page_down": "NPage",
	"pgdn":      "NPage",
	"f1":        "F1",
	"f2":        "F2",
	"f3":        "F3",
	"f4":        "F4",
	"f5":        "F5",
	"f6":        "F6",
	"f7":        "F7",
	"f8":        "F8",
	"f9":        "F9",
	"f10":       "F10",
	"f11":       "F11",
	"f12":       "F12",
}

var trailingPlusRe = regexp.MustCompile(`\+\s*\+$`)

// TranslateKittyKey converts a Kitty send-key specification (e.g. "ctrl+c",
// "shift+tab", "alt+up", "page_up", "enter") into a tmux send-keys key name.
func TranslateKittyKey(spec string) (string, error) {
	trimmed := strings.TrimSpace(spec)
	if trimmed == "" {
		return "", errors.New("empty key specification")
	}
	for _, r := range trimmed {
		if unicode.IsControl(r) {
			return "", fmt.Errorf("invalid control character in key %q", spec)
		}
	}

	if trimmed == "+" {
		return "+", nil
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
		return "", fmt.Errorf("missing base key in %q", spec)
	}
	baseRaw := strings.Join(rest, "+")

	// Special tmux BackTab key for Shift+Tab.
	if baseRaw == "tab" && hasShift {
		hasShift = false
		baseRaw = "btab"
	}

	var base string
	if baseRaw == "btab" {
		base = "BTab"
	} else if mapped, ok := specialKeyMap[baseRaw]; ok {
		base = mapped
	} else if len([]rune(baseRaw)) == 1 {
		r := []rune(baseRaw)[0]
		if !unicode.IsPrint(r) {
			return "", fmt.Errorf("unsupported key %q", spec)
		}
		if r == ';' && !hasCtrl && !hasAlt && !hasShift && !hasSuper {
			// A bare ";" argv token is parsed by tmux as a command separator
			// even after "--"; escaping it as "\;" delivers a literal semicolon.
			return `\;`, nil
		}
		if hasShift && !hasCtrl && !hasAlt && !hasSuper && unicode.IsLetter(r) {
			base = strings.ToUpper(string(r))
			hasShift = false
		} else {
			base = string(r)
		}
	} else {
		return "", fmt.Errorf("unsupported key %q", spec)
	}

	var prefix strings.Builder
	if hasCtrl {
		prefix.WriteString("C-")
	}
	if hasAlt {
		prefix.WriteString("M-")
	}
	if hasShift {
		prefix.WriteString("S-")
	}
	if hasSuper {
		prefix.WriteString("s-")
	}
	return prefix.String() + base, nil
}

// TranslateKittyKeys translates a slice of Kitty key specifications, skipping
// whitespace-only entries.
func TranslateKittyKeys(keys []string) ([]string, error) {
	out := make([]string, 0, len(keys))
	for _, k := range keys {
		if strings.TrimSpace(k) == "" {
			continue
		}
		translated, err := TranslateKittyKey(k)
		if err != nil {
			return nil, err
		}
		out = append(out, translated)
	}
	return out, nil
}
