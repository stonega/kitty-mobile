//go:build !darwin && !linux

package ghostty

import (
	"os"

	"github.com/stonega/kitty-mobile/server/internal/backend"
)

type winsizeStub struct {
	Row uint16
	Col uint16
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

func syncInitialWinSize(_, _ *os.File, _, _ int) {}
