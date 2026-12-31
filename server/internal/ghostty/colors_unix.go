//go:build darwin || linux

package ghostty

import (
	"errors"
	"io"
	"syscall"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/backend"
	"golang.org/x/sys/unix"
)

// probeTerminalColors queries the outer terminal (already in raw mode) for its
// live foreground/background/cursor and ANSI 0..15 palette using OSC sequences
// terminated by a DA1 sentinel. Uses unix.Poll so the read loop never leaks a
// goroutine or steals subsequent user keystrokes after the deadline expires.
func probeTerminalColors(stdinFd int, stdout io.Writer, timeout time.Duration) (*backend.ThemeColors, []byte) {
	if stdinFd < 0 || stdout == nil {
		return nil, nil
	}
	if timeout <= 0 {
		timeout = defaultColorProbeTimeout
	}

	if _, err := stdout.Write(buildColorProbeSequence()); err != nil {
		return nil, nil
	}

	deadline := time.Now().Add(timeout)
	var raw []byte
	buf := make([]byte, 4096)

	for len(raw) < maxColorProbeBytes {
		rem := time.Until(deadline)
		if rem <= 0 {
			break
		}
		waitMs := int(rem.Milliseconds())
		if waitMs < 1 {
			waitMs = 1
		}
		fds := []unix.PollFd{{Fd: int32(stdinFd), Events: unix.POLLIN}}
		n, err := unix.Poll(fds, waitMs)
		if err != nil {
			if errors.Is(err, syscall.EINTR) {
				continue
			}
			break
		}
		if n == 0 {
			break
		}
		revents := fds[0].Revents
		if revents&unix.POLLIN != 0 {
			rn, rerr := unix.Read(stdinFd, buf)
			if rn > 0 {
				remain := maxColorProbeBytes - len(raw)
				if rn > remain {
					rn = remain
				}
				raw = append(raw, buf[:rn]...)
				if hasDA1Response(raw) {
					break
				}
			}
			if rerr != nil {
				if errors.Is(rerr, syscall.EINTR) || errors.Is(rerr, syscall.EAGAIN) {
					continue
				}
				break
			}
			if rn == 0 {
				break
			}
			continue
		}
		if revents&(unix.POLLERR|unix.POLLHUP|unix.POLLNVAL) != 0 {
			break
		}
	}

	return parseColorProbeOutput(raw)
}
