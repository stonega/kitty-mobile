//go:build !linux && !darwin

package main

func peerIsChild(fd, parent int) bool { return false }
