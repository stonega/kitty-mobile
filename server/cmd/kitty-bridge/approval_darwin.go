package main

import "golang.org/x/sys/unix"

func peerIsChild(fd, parent int) bool {
	pid, err := unix.GetsockoptInt(fd, unix.SOL_LOCAL, unix.LOCAL_PEERPID)
	if err != nil || pid <= 0 {
		return false
	}
	proc, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
	return err == nil && proc != nil && int(proc.Eproc.Ppid) == parent
}
