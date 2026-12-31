//go:build darwin

package ghostty

import (
	"bytes"
	"fmt"
	"os"
	"unsafe"

	"golang.org/x/sys/unix"
)

const darwinMaxPathLen = 1024

func openPTY() (master *os.File, slave *os.File, slaveName string, err error) {
	mfd, err := unix.Open("/dev/ptmx", unix.O_RDWR|unix.O_CLOEXEC|unix.O_NOCTTY, 0)
	if err != nil {
		return nil, nil, "", fmt.Errorf("open /dev/ptmx: %w", err)
	}
	cleanupMaster := true
	defer func() {
		if cleanupMaster {
			_ = unix.Close(mfd)
		}
	}()

	if _, _, errno := unix.Syscall(unix.SYS_IOCTL, uintptr(mfd), unix.TIOCPTYGRANT, 0); errno != 0 {
		return nil, nil, "", fmt.Errorf("TIOCPTYGRANT: %w", errno)
	}
	if _, _, errno := unix.Syscall(unix.SYS_IOCTL, uintptr(mfd), unix.TIOCPTYUNLK, 0); errno != 0 {
		return nil, nil, "", fmt.Errorf("TIOCPTYUNLK: %w", errno)
	}
	var nameBuf [128]byte
	if _, _, errno := unix.Syscall(unix.SYS_IOCTL, uintptr(mfd), unix.TIOCPTYGNAME, uintptr(unsafe.Pointer(&nameBuf[0]))); errno != 0 {
		return nil, nil, "", fmt.Errorf("TIOCPTYGNAME: %w", errno)
	}
	n := bytes.IndexByte(nameBuf[:], 0)
	if n < 0 {
		n = len(nameBuf)
	}
	slaveName = string(nameBuf[:n])
	if slaveName == "" {
		return nil, nil, "", fmt.Errorf("empty slave pty name")
	}

	sfd, err := unix.Open(slaveName, unix.O_RDWR|unix.O_CLOEXEC|unix.O_NOCTTY, 0)
	if err != nil {
		return nil, nil, "", fmt.Errorf("open slave pty %s: %w", slaveName, err)
	}
	cleanupMaster = false
	return os.NewFile(uintptr(mfd), "/dev/ptmx"), os.NewFile(uintptr(sfd), slaveName), slaveName, nil
}

func getTTYPath(fd int) string {
	var buf [darwinMaxPathLen]byte
	if _, _, errno := unix.Syscall(unix.SYS_FCNTL, uintptr(fd), unix.F_GETPATH, uintptr(unsafe.Pointer(&buf[0]))); errno != 0 {
		return ""
	}
	n := bytes.IndexByte(buf[:], 0)
	if n <= 0 {
		return ""
	}
	return string(buf[:n])
}

func getWinSize(fd int) (cols, rows int, ws *unix.Winsize, err error) {
	ws, err = unix.IoctlGetWinsize(fd, unix.TIOCGWINSZ)
	if err != nil {
		return 0, 0, nil, err
	}
	return int(ws.Col), int(ws.Row), ws, nil
}

func setWinSize(fd int, ws *unix.Winsize) error {
	if ws == nil {
		return nil
	}
	return unix.IoctlSetWinsize(fd, unix.TIOCSWINSZ, ws)
}

func cellSizeFromWinsize(ws *unix.Winsize) (float64, float64) {
	if ws != nil && ws.Col > 0 && ws.Row > 0 && ws.Xpixel > 0 && ws.Ypixel > 0 {
		return float64(ws.Xpixel) / float64(ws.Col), float64(ws.Ypixel) / float64(ws.Row)
	}
	return defaultCellWidthPx, defaultCellHeightPx
}

func syncInitialWinSize(master, stdin *os.File, cols, rows int) (float64, float64) {
	if stdin != nil {
		if _, _, ws, err := getWinSize(int(stdin.Fd())); err == nil && ws != nil && ws.Col > 0 && ws.Row > 0 {
			_ = setWinSize(int(master.Fd()), ws)
			return cellSizeFromWinsize(ws)
		}
	}
	_ = setWinSize(int(master.Fd()), &unix.Winsize{
		Col: uint16(cols),
		Row: uint16(rows),
	})
	return defaultCellWidthPx, defaultCellHeightPx
}
