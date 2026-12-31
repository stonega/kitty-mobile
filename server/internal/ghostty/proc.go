package ghostty

import (
	"context"
	"os"
	"runtime"
	"sort"
	"strconv"
	"strings"

	"github.com/stonega/kitty-mobile/server/internal/backend"
)

type procInfo struct {
	pid     int
	ppid    int
	fg      bool
	cmdline []string
}

// parseProcessTable parses output of `ps -axo pid=,ppid=,stat=,args=`.
func parseProcessTable(raw string) map[int]procInfo {
	table := make(map[int]procInfo)
	for line := range strings.SplitSeq(raw, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		f1, rest, ok := cutField(trimmed)
		if !ok {
			continue
		}
		f2, rest, ok := cutField(rest)
		if !ok {
			continue
		}
		f3, rest, ok := cutField(rest)
		if !ok {
			continue
		}
		pid, err1 := strconv.Atoi(f1)
		ppid, err2 := strconv.Atoi(f2)
		if err1 != nil || err2 != nil || pid <= 0 {
			continue
		}
		args := strings.Fields(rest)
		if len(args) == 0 {
			continue
		}
		table[pid] = procInfo{
			pid:     pid,
			ppid:    ppid,
			fg:      strings.ContainsRune(f3, '+'),
			cmdline: args,
		}
	}
	return table
}

func cutField(s string) (field, rest string, ok bool) {
	s = strings.TrimLeft(s, " \t")
	if s == "" {
		return "", "", false
	}
	i := strings.IndexAny(s, " \t")
	if i == -1 {
		return s, "", true
	}
	return s[:i], strings.TrimLeft(s[i+1:], " \t"), true
}

func (b *Backend) snapshotProcesses(ctx context.Context) map[int]procInfo {
	out, err := b.run(ctx, "ps", "-axo", "pid=,ppid=,stat=,args=")
	if err != nil {
		return nil
	}
	return parseProcessTable(string(out))
}

// resolveProcessCwd looks up the live working directory for pid using OS tools
// (lsof on macOS, /proc/<pid>/cwd on Linux).
func (b *Backend) resolveProcessCwd(ctx context.Context, pid int) string {
	if pid <= 0 {
		return ""
	}
	if runtime.GOOS == "linux" {
		if target, err := os.Readlink("/proc/" + strconv.Itoa(pid) + "/cwd"); err == nil && target != "" {
			return target
		}
	}
	out, err := b.run(ctx, "lsof", "-a", "-d", "cwd", "-Fn", "-p", strconv.Itoa(pid))
	if err != nil {
		return ""
	}
	for line := range strings.SplitSeq(string(out), "\n") {
		if strings.HasPrefix(line, "n/") {
			return strings.TrimSpace(line[1:])
		}
	}
	return ""
}

// childProcesses extracts the shell cmdline and active foreground processes
// rooted at rootPID from a `ps` table snapshot.
func childProcesses(table map[int]procInfo, rootPID int, cwd string, fallbackCmd []string) (cmdline []string, fg []backend.ForegroundProcess) {
	if rootPID <= 0 {
		return fallbackCmd, nil
	}
	if root, ok := table[rootPID]; ok {
		cmdline = root.cmdline
	} else {
		cmdline = fallbackCmd
	}

	if len(table) == 0 {
		if len(cmdline) > 0 {
			fg = []backend.ForegroundProcess{{PID: rootPID, Cmdline: cmdline, Cwd: cwd}}
		}
		return cmdline, fg
	}

	children := make(map[int][]int)
	for pid, info := range table {
		if info.ppid > 0 && info.ppid != pid {
			children[info.ppid] = append(children[info.ppid], pid)
		}
	}

	var (
		descendants []procInfo
		fgDesc      []procInfo
		visited     = map[int]bool{rootPID: true}
		queue       = append([]int(nil), children[rootPID]...)
	)
	for len(queue) > 0 && len(descendants) < 64 {
		pid := queue[0]
		queue = queue[1:]
		if visited[pid] {
			continue
		}
		visited[pid] = true
		info, ok := table[pid]
		if !ok {
			continue
		}
		descendants = append(descendants, info)
		if info.fg {
			fgDesc = append(fgDesc, info)
		}
		queue = append(queue, children[pid]...)
	}

	chosen := fgDesc
	if len(chosen) == 0 {
		chosen = descendants
	}
	sort.Slice(chosen, func(i, j int) bool { return chosen[i].pid < chosen[j].pid })

	if len(chosen) > 0 {
		fg = make([]backend.ForegroundProcess, 0, len(chosen))
		for _, p := range chosen {
			fg = append(fg, backend.ForegroundProcess{
				PID:     p.pid,
				Cmdline: p.cmdline,
				Cwd:     cwd,
			})
		}
		return cmdline, fg
	}

	if len(cmdline) > 0 {
		fg = []backend.ForegroundProcess{{
			PID:     rootPID,
			Cmdline: cmdline,
			Cwd:     cwd,
		}}
	}
	return cmdline, fg
}
