package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/preview"
)

const approvalFlag = "--preview-confirm"

var errNoKitty = errors.New("could not start approval window")

// Only display data crosses the one-shot connection. The helper never receives
// the bridge token, a grant ID, or an endpoint it can use to approve a request.
type approvalPrompt struct {
	Path                           string
	Directory, Persistent, Chinese bool
	Deadline                       int64
}

func findApprovalKitty() string {
	if bin, err := exec.LookPath("kitty"); err == nil {
		if abs, err := filepath.Abs(bin); err == nil {
			return abs
		}
	}
	// launchd and systemd often have a smaller PATH than the login shell.
	home, _ := os.UserHomeDir()
	candidates := []string{filepath.Join(home, ".local/bin/kitty"), filepath.Join(home, ".local/kitty.app/bin/kitty")}
	if runtime.GOOS == "darwin" {
		candidates = append(candidates, "/Applications/kitty.app/Contents/MacOS/kitty", filepath.Join(home, "Applications/kitty.app/Contents/MacOS/kitty"), "/opt/homebrew/bin/kitty")
	}
	for _, path := range candidates {
		if filepath.IsAbs(path) {
			if bin, err := exec.LookPath(path); err == nil {
				return bin
			}
		}
	}
	return ""
}

func confirmPreview(ctx context.Context, req preview.Request) (bool, error) {
	if ctx.Err() != nil {
		return false, ctx.Err()
	}
	if runtime.GOOS == "linux" && os.Getenv("DISPLAY") == "" && os.Getenv("WAYLAND_DISPLAY") == "" {
		return false, errors.New("no desktop session")
	}
	exe, err := os.Executable()
	if bin := findApprovalKitty(); err == nil && bin != "" {
		prompt := approvalPrompt{Path: req.Path, Directory: req.Kind == "directory", Persistent: req.Persistent, Chinese: preview.UsesChinese(), Deadline: req.Deadline}
		allowed, err := askInKitty(ctx, bin, exe, prompt)
		if !errors.Is(err, errNoKitty) {
			return allowed, err
		}
	}
	// Fallback is strictly for launch failures. A closed or rejected Kitty
	// dialog must never be followed by a second chance to approve.
	if ctx.Err() != nil || time.Now().UnixMilli() >= req.Deadline {
		return false, ctx.Err()
	}
	return preview.ConfirmDesktop(ctx, req)
}

func approvalCommand(ctx context.Context, bin, exe, socket string, prompt approvalPrompt) *exec.Cmd {
	cmd := exec.CommandContext(ctx, bin, "--config", "NONE", "--session", "none", "--single-instance=no",
		"--title", prompt.title(),
		"-o", "allow_remote_control=no", "-o", "listen_on=none",
		"-o", "clear_all_shortcuts=yes", "-o", "shell_integration=disabled",
		"-o", "confirm_os_window_close=0", "-o", "macos_quit_when_last_window_closed=yes",
		"-o", "background=#0F171F", "-o", "foreground=#ECF1F5",
		"-o", "remember_window_size=no", "-o", "initial_window_width=78c",
		"-o", "initial_window_height="+strconv.Itoa(prompt.initialHeight())+"c",
		exe, approvalFlag, socket)
	cmd.Env = []string{}
	for _, item := range os.Environ() {
		if !strings.HasPrefix(item, "KITTY_") {
			cmd.Env = append(cmd.Env, item)
		}
	}
	return cmd
}

// This socket is never a Kitty remote-control socket. It lives outside the
// default discovery glob in a private directory and is unlinked on accept.
func askInKitty(ctx context.Context, bin, exe string, prompt approvalPrompt) (bool, error) {
	// A long TMPDIR (common on macOS) can exceed the Unix socket path limit.
	dir, err := os.MkdirTemp("/tmp", "km-prompt-")
	if err != nil {
		return false, errNoKitty
	}
	defer os.Remove(dir)
	socket := filepath.Join(dir, "reply")
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		return false, errNoKitty
	}
	defer listener.Close()
	window, stop := context.WithCancel(ctx)
	defer stop()
	cmd := approvalCommand(window, bin, exe, socket, prompt)
	if err := cmd.Start(); err != nil {
		return false, errNoKitty
	}
	done := make(chan struct{})
	var exitErr error
	go func() {
		exitErr = cmd.Wait()
		close(done)
		listener.Close()
	}()
	defer func() { stop(); <-done }()
	listener.SetDeadline(time.Now().Add(8 * time.Second))
	conn, err := listener.AcceptUnix()
	if err != nil {
		if ctx.Err() != nil {
			return false, ctx.Err()
		}
		select {
		case <-done:
			if exitErr == nil || cmd.ProcessState.ExitCode() < 0 {
				return false, nil
			}
		default:
		}
		return false, errNoKitty
	}
	listener.Close()
	defer conn.Close()
	if !approvalChild(conn, cmd.Process.Pid) {
		return false, errors.New("unexpected confirmation process")
	}
	closeOnCancel := context.AfterFunc(window, func() { conn.Close() })
	defer closeOnCancel()
	conn.SetDeadline(time.UnixMilli(prompt.Deadline))
	if err := json.NewEncoder(conn).Encode(prompt); err != nil {
		return false, nil
	}
	var decision [1]byte
	_, err = io.ReadFull(conn, decision[:])
	return err == nil && decision[0] == 'Y' && ctx.Err() == nil && time.Now().UnixMilli() < prompt.Deadline, nil
}

func approvalChild(conn *net.UnixConn, parent int) bool {
	raw, err := conn.SyscallConn()
	if err != nil {
		return false
	}
	ok := false
	err = raw.Control(func(fd uintptr) { ok = peerIsChild(int(fd), parent) })
	return err == nil && ok
}
