//go:build linux

package ghostty

import (
	"fmt"
	"os"
	"unsafe"

	"golang.org/x/sys/unix"
)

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

	var ptn uint32
	if _, _, errno := unix.Syscall(unix.SYS_IOCTL, uintptr(mfd), unix.TIOCGPTN, uintptr(unsafe.Pointer(&ptn))); errno != 0 {
		return nil, nil, "", fmt.Errorf("TIOCGPTN: %w", errno)
	}
	var unlock int32
	if _, _, errno := unix.Syscall(unix.SYS_IOCTL, uintptr(mfd), unix.TIOCSPTLCK, uintptr(unsafe.Pointer(&unlock))); errno != 0 {
		return nil, nil, "", fmt.Errorf("TIOCSPTLCK: %w", errno)
	}

	slaveName = fmt.Sprintf("/dev/pts/%d", ptn)
	sfd, err := unix.Open(slaveName, unix.O_RDWR|unix.O_CLOEXEC|unix.O_NOCTTY, 0)
	if err != nil {
		return nil, nil, "", fmt.Errorf("open slave pty %s: %w", slaveName, err)
	}
	cleanupMaster = false
	return os.NewFile(uintptr(mfd), "/dev/ptmx"), os.NewFile(uintptr(sfd), slaveName), slaveName, nil
}

func getTTYPath(fd int) string {
	target, err := os.Readlink(fmt.Sprintf("/proc/self/fd/%d", fd))
	if err != nil {
		return ""
	}
	return target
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
