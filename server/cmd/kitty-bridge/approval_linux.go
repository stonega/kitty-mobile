package main

import (
	"os"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

// The peer PID comes from the kernel, never from a field supplied by the caller.
func peerIsChild(fd, parent int) bool {
	cred, err := unix.GetsockoptUcred(fd, unix.SOL_SOCKET, unix.SO_PEERCRED)
	if err != nil || cred.Uid != uint32(os.Geteuid()) {
		return false
	}
	data, err := os.ReadFile("/proc/" + strconv.Itoa(int(cred.Pid)) + "/status")
	if err != nil {
		return false
	}
	for line := range strings.SplitSeq(string(data), "\n") {
		if value, ok := strings.CutPrefix(line, "PPid:"); ok {
			return strings.TrimSpace(value) == strconv.Itoa(parent)
		}
	}
	return false
}
