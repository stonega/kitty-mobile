//go:build !darwin && !linux

package ghostty

import (
	"os"

	"github.com/stonega/kitty-mobile/server/internal/backend"
)

type winsizeStub struct {
	Row    uint16
	Col    uint16
	Xpixel uint16
	Ypixel uint16
}

func openPTY() (*os.File, *os.File, string, error) {
	return nil, nil, "", backend.ErrUnsupported
}

func getTTYPath(_ int) string {
	return ""
}

func getWinSize(_ int) (int, int, *winsizeStub, error) {
	return 80, 24, nil, backend.ErrUnsupported
}

func setWinSize(_ int, _ *winsizeStub) error {
	return backend.ErrUnsupported
}

func cellSizeFromWinsize(ws *winsizeStub) (float64, float64) {
	if ws != nil && ws.Col > 0 && ws.Row > 0 && ws.Xpixel > 0 && ws.Ypixel > 0 {
		return float64(ws.Xpixel) / float64(ws.Col), float64(ws.Ypixel) / float64(ws.Row)
	}
	return defaultCellWidthPx, defaultCellHeightPx
}

func syncInitialWinSize(_, _ *os.File, _, _ int) (float64, float64) {
	return defaultCellWidthPx, defaultCellHeightPx
}
