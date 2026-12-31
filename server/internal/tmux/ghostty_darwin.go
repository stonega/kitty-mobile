//go:build darwin

package tmux

import (
	"context"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

var validDarwinTTY = regexp.MustCompile(`^/dev/ttys[0-9]+$`)

// ghosttyFocusScript focuses the Ghostty terminal whose tty matches argv[1],
// only when Ghostty is already running. Never launches Ghostty and never
// interpolates user data into AppleScript source.
const ghosttyFocusScript = `on run argv
	set targetTTY to item 1 of argv
	if application "Ghostty" is not running then
		return
	end if
	tell application "Ghostty"
		repeat with w in windows
			repeat with t in tabs of w
				repeat with term in terminals of t
					try
						if tty of term is targetTTY then
							select tab t
							focus term
							activate window w
							return
						end if
					end try
				end repeat
			end repeat
		end repeat
	end tell
end run`

func (b *Backend) focusGhosttyBestEffort(sockPath, paneID string) {
	if b.disableGhosttyFocus {
		return
	}
	// Run asynchronously with a tight timeout so FocusWindow is never blocked
	// or failed by AppleScript / TCC Automation prompts.
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 750*time.Millisecond)
		defer cancel()

		out, err := b.run(ctx, b.tmuxBin, "-S", sockPath, "display-message", "-p", "-t", paneID, "#{session_id}")
		if err != nil {
			return
		}
		sessID := strings.TrimSpace(string(out))
		if sessID == "" {
			return
		}
		clientsOut, err := b.run(ctx, b.tmuxBin, "-S", sockPath, "list-clients", "-t", sessID, "-F", "#{client_tty}")
		if err != nil {
			return
		}
		var tty string
		for line := range strings.SplitSeq(string(clientsOut), "\n") {
			candidate := strings.TrimSpace(line)
			if validDarwinTTY.MatchString(candidate) {
				tty = candidate
				break
			}
		}
		if tty == "" {
			return
		}
		cmd := exec.CommandContext(ctx, "osascript", "-e", ghosttyFocusScript, "--", tty)
		_ = cmd.Run()
	}()
}
