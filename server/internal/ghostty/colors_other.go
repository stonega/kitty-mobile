//go:build !darwin && !linux

package ghostty

import (
	"io"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/backend"
)

func probeTerminalColors(_ int, _ io.Writer, _ time.Duration) (*backend.ThemeColors, []byte) {
	return nil, nil
}
