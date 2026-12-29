package backend

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
)

// NormalizeScrollAmount validates and normalizes a scroll shortcut ("page_up",
// "page_down", "home", "start", "end") or integer line delta into Kitty's RC
// amount format (also reusable for validation by other backends).
func NormalizeScrollAmount(amount any) ([]any, error) {
	if amount == nil {
		return nil, errors.New("scroll amount is required")
	}
	switch v := amount.(type) {
	case string:
		switch strings.ToLower(strings.TrimSpace(v)) {
		case "page_up":
			return []any{"page_up"}, nil
		case "page_down":
			return []any{"page_down"}, nil
		case "home", "start":
			return []any{"start"}, nil
		case "end":
			return []any{"end"}, nil
		default:
			return nil, fmt.Errorf("invalid scroll amount %q", v)
		}
	case int:
		return []any{v, "v"}, nil
	case int8:
		return []any{int(v), "v"}, nil
	case int16:
		return []any{int(v), "v"}, nil
	case int32:
		return []any{int(v), "v"}, nil
	case int64:
		return []any{int(v), "v"}, nil
	case uint:
		return []any{int(v), "v"}, nil
	case uint8:
		return []any{int(v), "v"}, nil
	case uint16:
		return []any{int(v), "v"}, nil
	case uint32:
		return []any{int(v), "v"}, nil
	case uint64:
		return []any{int(v), "v"}, nil
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) || math.Trunc(v) != v {
			return nil, errors.New("invalid scroll amount: must be an integer")
		}
		return []any{int(v), "v"}, nil
	case json.Number:
		n, err := v.Int64()
		if err != nil {
			return nil, errors.New("invalid scroll amount: must be an integer")
		}
		return []any{int(n), "v"}, nil
	case []any:
		if len(v) == 0 {
			return nil, errors.New("invalid scroll amount: empty slice")
		}
		return v, nil
	case []string:
		if len(v) == 0 {
			return nil, errors.New("invalid scroll amount: empty slice")
		}
		out := make([]any, len(v))
		for i, s := range v {
			out[i] = s
		}
		return out, nil
	default:
		return nil, fmt.Errorf("invalid scroll amount type %T", amount)
	}
}
