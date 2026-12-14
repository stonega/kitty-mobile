package main

import (
	"encoding/json"
	"strings"

	"rsc.io/qr/coding"
)

func pairingText(pair pairingPayload) (coding.String, coding.String) {
	if pair.LocalURL == pair.URL {
		pair.LocalURL = ""
	}
	data, _ := json.Marshal(pair)
	full, compact := coding.String(data), coding.String(compactPairing(pair))
	if compact == "" {
		compact = full
	}
	return full, compact
}

// Prefer the full device payload. Use the compact, signed-route bootstrap
// on short terminals, with the strongest correction that fits the space.
func pairingQR(pair pairingPayload, width, height int) string {
	limit := min(width, height*2)
	if limit <= 0 {
		limit = 96
	}
	full, compact := pairingText(pair)
	for _, option := range []struct {
		text  coding.String
		level coding.Level
	}{
		{full, coding.Q}, {full, coding.M},
		{compact, coding.Q}, {compact, coding.M}, {compact, coding.L},
	} {
		for v := coding.Version(coding.MinVersion); v <= coding.MaxVersion; v++ {
			// Even if the smallest code won't fit, return it for the resize hint.
			if 17+4*int(v)+4 > limit && option.level != coding.L {
				break
			}
			if option.text.Bits(v) > v.DataBytes(option.level)*8 {
				continue
			}
			plan, err := coding.NewPlan(v, option.level, 0)
			if err != nil {
				return ""
			}
			code, err := plan.Encode(option.text)
			if err != nil {
				return ""
			}
			border := 4
			if code.Size+8 > limit {
				border = 2
			}
			return renderQR(plan, code, border)
		}
	}
	return ""
}

// Each terminal cell holds two vertical modules. Keep the cat centered unless
// an alignment square is there, then use the nearest unobstructed row.
var kittyBadge = [...]string{
	"█ ▀███▀ █",
	"█ =^.^= █",
	"██▄▄▄▄▄██",
}

func kittyRow(plan *coding.Plan) int {
	size := len(plan.Pixel)
	if size < 33 {
		return -1
	}
	for offset := 0; offset <= 8; offset += 2 {
		for _, y := range []int{size/2 - 2 - offset, size/2 - 2 + offset} {
			clear := true
			for _, row := range plan.Pixel[y : y+6] {
				for _, pixel := range row[size/2-4 : size/2+5] {
					if role := pixel.Role(); role != coding.Data && role != coding.Check {
						clear = false
					}
				}
			}
			if clear {
				return y
			}
		}
	}
	return -1
}

func renderQR(plan *coding.Plan, code *coding.Code, border int) string {
	var buf strings.Builder
	top := kittyRow(plan)
	for y := -border; y < code.Size+border; y += 2 {
		if y != -border {
			buf.WriteByte('\n')
		}
		for x := -border; x < code.Size+border; x++ {
			upper, lower := code.Black(x, y), code.Black(x, y+1)
			if top >= 0 && y >= top && y < top+6 && x >= code.Size/2-4 && x <= code.Size/2+4 {
				// On low-redundancy symbols keep the outer modules of the
				// badge intact and leave just one white module above and below.
				switch {
				case plan.Level != coding.L || y == top+2:
					buf.WriteString(kittyBadge[(y-top)/2])
					x += 8
					continue
				case y == top:
					lower = false
				default:
					upper = false
				}
			}
			switch {
			case upper && lower:
				buf.WriteByte(' ')
			case upper:
				buf.WriteRune('▄')
			case lower:
				buf.WriteRune('▀')
			default:
				buf.WriteRune('█')
			}
		}
	}
	return buf.String()
}
