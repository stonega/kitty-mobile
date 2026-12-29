// Package dev discovers local HTTP services belonging to Kitty windows.
// No network-wide port scan, shell command interpolation or client-supplied dial targets.
package dev

import (
	"bufio"
	"context"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"github.com/stonega/kitty-mobile/server/internal/backend"
)

type owner struct {
	socket string
	window int
	cwd    string
}
type process struct {
	parent int
	name   string
}
type listener struct {
	pid, port      int
	host, identity string
	fdPath         string
	owner          owner
	name           string
}

// A matching open descriptor pins the same listening socket. This costs
// one readlink instead of walking the entire TCP table for each asset.
func (l listener) stillOpen() bool {
	target, err := os.Readlink(l.fdPath)
	return err == nil && target == "socket:["+l.identity+"]"
}

func tree(ctx context.Context) (map[int]process, error) {
	b, err := exec.CommandContext(ctx, "ps", "-axo", "pid=,ppid=,uid=,comm=").Output()
	if err != nil {
		return nil, err
	}
	uid := strconv.Itoa(os.Getuid())
	ps := make(map[int]process)
	for line := range strings.SplitSeq(string(b), "\n") {
		f := strings.Fields(line)
		if len(f) < 4 || f[2] != uid {
			continue
		}
		pid, _ := strconv.Atoi(f[0])
		ppid, _ := strconv.Atoi(f[1])
		if pid > 1 {
			ps[pid] = process{ppid, strings.ToLower(filepath.Base(f[3]))}
		}
	}
	return ps, nil
}

func windowRoots(instances []backend.Instance) map[int]owner {
	roots := map[int]owner{}
	for _, inst := range instances {
		for _, osw := range inst.OSWindows {
			for _, tab := range osw.Tabs {
				for _, win := range tab.Windows {
					o := owner{inst.Socket, win.ID, win.Cwd}
					if win.PID > 1 {
						roots[win.PID] = o
					}
					for _, fg := range win.ForegroundProcesses {
						if fg.PID > 1 {
							roots[fg.PID] = o
						}
					}
				}
			}
		}
	}
	return roots
}

// Walk towards the nearest window. A nested terminal can start its own child panes.
func windowProcesses(ps map[int]process, roots map[int]owner) map[int]owner {
	result := map[int]owner{}
	for pid := range ps {
		for p, d := pid, 0; p > 1 && d < 64; d++ {
			if p == os.Getpid() {
				break
			}
			if o, ok := roots[p]; ok {
				result[pid] = o
				break
			}
			p = ps[p].parent
		}
	}
	return result
}

func listeners(ctx context.Context, owners map[int]owner) ([]listener, error) {
	if len(owners) == 0 {
		return nil, nil
	}
	if runtime.GOOS == "linux" {
		return procListeners(ctx, owners)
	}
	ids := make([]string, 0, len(owners))
	for p := range owners {
		ids = append(ids, strconv.Itoa(p))
	}
	b, err := exec.CommandContext(ctx, "lsof", "-nP", "-a", "-p", strings.Join(ids, ","), "-iTCP", "-sTCP:LISTEN", "-Fpfnt").Output()
	if e, ok := err.(*exec.ExitError); err != nil && (!ok || e.ExitCode() != 1) {
		return nil, err
	}
	return parseLsof(string(b), owners), nil
}

func parseLsof(data string, owners map[int]owner) []listener {
	var out []listener
	var pid int
	var family, fd string
	for line := range strings.SplitSeq(data, "\n") {
		if len(line) < 2 {
			continue
		}
		switch line[0] {
		case 'p':
			pid, _ = strconv.Atoi(line[1:])
		case 'f':
			fd = line[1:]
		case 't':
			family = line[1:]
		case 'n':
			o, ok := owners[pid]
			if !ok {
				continue
			}
			host, raw, err := net.SplitHostPort(line[1:])
			if err != nil {
				continue
			}
			port, _ := strconv.Atoi(raw)
			if host == "*" && family == "IPv6" {
				host = "::"
			}
			if host == "*" || host == "0.0.0.0" {
				host = "127.0.0.1"
			}
			if host == "::" {
				host = "::1"
			}
			if (host == "127.0.0.1" || host == "::1") && port >= 1024 && port <= 65535 {
				out = append(out, listener{pid: pid, port: port, host: host, identity: fd, owner: o})
			}
		}
	}
	return out
}

// On Linux match the listening socket inode to the actual file descriptor in the
// Kitty process tree. /proc/net/tcp includes unrelated users and connections.
func procListeners(ctx context.Context, owners map[int]owner) ([]listener, error) {
	open := map[string]listener{}
	for _, file := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
		b, err := os.ReadFile(file)
		if err != nil {
			if file == "/proc/net/tcp6" {
				continue
			}
			return nil, err
		}
		s := bufio.NewScanner(strings.NewReader(string(b)))
		for s.Scan() {
			f := strings.Fields(s.Text())
			if len(f) < 10 || f[3] != "0A" {
				continue
			}
			ip, raw, _ := strings.Cut(f[1], ":")
			port, _ := strconv.ParseUint(raw, 16, 16)
			if port < 1024 {
				continue
			}
			var host string
			switch ip {
			case "0100007F", "00000000", "0000000000000000FFFF00000100007F":
				host = "127.0.0.1"
			case "00000000000000000000000001000000", "00000000000000000000000000000000":
				host = "::1"
			default:
				continue
			}
			open["socket:["+f[9]+"]"] = listener{port: int(port), host: host, identity: f[9]}
		}
	}
	var out []listener
	for pid, o := range owners {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		dir := fmt.Sprintf("/proc/%d/fd/", pid)
		entries, _ := os.ReadDir(dir)
		for _, e := range entries {
			target, err := os.Readlink(dir + e.Name())
			if err != nil {
				continue
			}
			if l, ok := open[target]; ok {
				l.pid = pid
				l.owner = o
				l.fdPath = dir + e.Name()
				out = append(out, l)
				delete(open, target)
			}
		}
	}
	return out, nil
}
