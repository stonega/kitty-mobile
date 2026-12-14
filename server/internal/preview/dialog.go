package preview

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// A different pairing token must not inherit permissions from an earlier one.
func GrantFile(configDir, token string) string {
	sum := sha256.Sum256([]byte(token))
	return filepath.Join(configDir, fmt.Sprintf("preview-grants-%x.json", sum[:16]))
}

func UsesChinese() bool {
	for _, key := range []string{"LC_ALL", "LC_MESSAGES", "LANG"} {
		if v := os.Getenv(key); v != "" {
			return strings.HasPrefix(strings.ToLower(v), "zh")
		}
	}
	return false
}

func dialogMessage(r Request) string {
	what, duration := "this file", "for one hour or until the bridge stops"
	if r.Kind == "directory" {
		what = "this folder and its subfolders"
	}
	if r.Persistent {
		duration = "until revoked, even after restarting the bridge"
	}
	if UsesChinese() {
		what, duration = "这个文件", "1 小时，重启服务后失效"
		if r.Kind == "directory" {
			what = "这个目录及其所有子目录"
		}
		if r.Persistent {
			duration = "长期有效，直到撤销"
		}
		return fmt.Sprintf("允许所有使用同一配对令牌的设备只读预览%s？\n\n%s\n\n%s\n请仅在你刚刚发起申请时允许。", what, r.Path, duration)
	}
	return fmt.Sprintf("Allow all devices using this pairing token to preview %s read-only %s?\n\n%s\n\nOnly allow requests you initiated.", what, duration, r.Path)
}

// ConfirmDesktop is the native fallback if an isolated Kitty cannot start.
// Never prompt on the bridge's own terminal, which can be driven remotely.
func ConfirmDesktop(ctx context.Context, r Request) (bool, error) {
	msg := dialogMessage(r)
	yes, no := "Allow", "Deny"
	if UsesChinese() {
		yes, no = "允许", "拒绝"
	}
	switch runtime.GOOS {
	case "darwin":
		const script = `on run argv
			try
				set resultDialog to display dialog (item 1 of argv) with title "Kitty Mobile" buttons {(item 2 of argv), (item 3 of argv)} default button 1 cancel button 1 with icon caution giving up after 120
				if not (gave up of resultDialog) and (button returned of resultDialog) is (item 3 of argv) then return "Allow"
				return "Deny"
			on error number -128
				return "Deny"
			end try
		end run`
		out, err := exec.CommandContext(ctx, "/usr/bin/osascript", "-e", script, msg, no, yes).Output()
		return err == nil && strings.TrimSpace(string(out)) == "Allow", err
	case "linux":
		if os.Getenv("DISPLAY") == "" && os.Getenv("WAYLAND_DISPLAY") == "" {
			return false, errors.New("no desktop session")
		}
		_, err := exec.CommandContext(ctx, "zenity", "--question", "--title=Kitty Mobile",
			"--no-markup", "--default-cancel", "--width=500", "--text="+msg,
			"--ok-label="+yes, "--cancel-label="+no).Output()
		var exit *exec.ExitError
		if errors.As(err, &exit) && exit.ExitCode() == 1 {
			// GTK may emit unrelated session warnings even on a normal Deny.
			if !strings.Contains(strings.ToLower(string(exit.Stderr)), "open display") {
				return false, nil
			}
		}
		return err == nil, err
	default:
		return false, errors.New("no desktop approval dialog")
	}
}
