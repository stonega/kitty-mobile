package main

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

// A running bridge holds a lock for each available pairing route in the user's
// private config directory. The listener and named tunnel have distinct locks.
// No bearer token is sent to a process just because it owns the expected port.
func sessionLockPath(kind, route, port, token string) string {
	path, err := tokenFilePath()
	if err != nil || token == "" {
		return ""
	}
	id := sha256.Sum256([]byte(route + "\x00" + port + "\x00" + token))
	return filepath.Join(filepath.Dir(path), fmt.Sprintf(".%s-%x.lock", kind, id[:16]))
}

func namedLockPath(name, remote, port, token string) string {
	if name == "" || remote == "" {
		return ""
	}
	return sessionLockPath("named", name+"\x00"+remote, port, token)
}

func listenerLockPath(host, port, token string) string {
	switch host {
	case "", "0.0.0.0", "::":
		host = "*"
	}
	return sessionLockPath("listener", host, port, token)
}

func holdSessionLock(path string) func() {
	// Discovery is optional. A read-only config directory must not prevent startup.
	if path == "" || os.MkdirAll(filepath.Dir(path), 0700) != nil {
		return func() {}
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return func() {}
	}
	if unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB) != nil {
		f.Close()
		return func() {}
	}
	return func() {
		os.Remove(path)
		f.Close()
	}
}

func sessionLockHeld(path string) bool {
	if path == "" {
		return false
	}
	f, err := os.OpenFile(path, os.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	if err != nil {
		return false
	}
	defer f.Close()
	// An unlocked file left by a crash is not a live bridge.
	return errors.Is(unix.Flock(int(f.Fd()), unix.LOCK_SH|unix.LOCK_NB), unix.EWOULDBLOCK)
}
