package ghostty

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/backend"
)

const (
	envLaunchID = "KITTY_BRIDGE_LAUNCH_ID"

	rpcMeta        = "meta"
	rpcGetText     = "get_text"
	rpcGetColors   = "get_colors"
	rpcGetGraphics = "get_graphics"
	rpcSendText    = "send_text"
	rpcSendKey     = "send_key"
	rpcSetTitle    = "set_title"
	rpcClear       = "clear"
	rpcClose       = "close"
)

type rpcRequest struct {
	Op             string   `json:"op"`
	Extent         string   `json:"extent,omitempty"`
	ANSI           bool     `json:"ansi,omitempty"`
	Cursor         bool     `json:"cursor,omitempty"`
	Text           string   `json:"text,omitempty"`
	BracketedPaste string   `json:"bracketed_paste,omitempty"`
	Keys           []string `json:"keys,omitempty"`
	Title          string   `json:"title,omitempty"`
	KnownRevision  uint64   `json:"known_revision,omitempty"`
	HasKnownRev    bool     `json:"has_known_rev,omitempty"`
}

type wrapperMeta struct {
	ID            string   `json:"id"`
	LaunchID      string   `json:"launch_id,omitempty"`
	OuterTTY      string   `json:"outer_tty"`
	WrapperPID    int      `json:"wrapper_pid"`
	ChildPID      int      `json:"child_pid"`
	Cols          int      `json:"cols"`
	Rows          int      `json:"rows"`
	Title         string   `json:"title"`
	TitleOverride string   `json:"title_override,omitempty"`
	Cwd           string   `json:"cwd"`
	AltScreen     bool     `json:"alt_screen"`
	Bell          bool     `json:"bell"`
	Activity      bool     `json:"activity"`
	Cmdline       []string `json:"cmdline,omitempty"`
	StartedAt     int64    `json:"started_at"`
}

type rpcResponse struct {
	OK        bool                 `json:"ok"`
	Error     string               `json:"error,omitempty"`
	Meta      *wrapperMeta         `json:"meta,omitempty"`
	Text      string               `json:"text,omitempty"`
	Colors    *backend.ThemeColors `json:"colors,omitempty"`
	Graphics  *backend.Graphics    `json:"graphics,omitempty"`
	Revision  uint64               `json:"revision,omitempty"`
	Unchanged bool                 `json:"unchanged,omitempty"`
}

// DefaultSocketDir returns the per-user private directory for kitty-bridge
// wrap Unix sockets (~/.cache/kitty-mobile/ghostty).
func DefaultSocketDir() (string, error) {
	if env := os.Getenv("KITTY_BRIDGE_GHOSTTY_SOCK_DIR"); env != "" {
		return filepath.Clean(env), nil
	}
	if xdgCache := os.Getenv("XDG_CACHE_HOME"); xdgCache != "" {
		return filepath.Join(xdgCache, "kitty-mobile", "ghostty"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return filepath.Join(os.TempDir(), fmt.Sprintf("kitty-mobile-ghostty-%d", os.Getuid())), nil
	}
	return filepath.Join(home, ".cache", "kitty-mobile", "ghostty"), nil
}

func callWrapper(ctx context.Context, sockPath string, req rpcRequest) (*rpcResponse, error) {
	var d net.Dialer
	conn, err := d.DialContext(ctx, "unix", sockPath)
	if err != nil {
		return nil, err
	}
	defer conn.Close()

	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	} else {
		_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
	}

	payload, err := json.Marshal(req)
	if err != nil {
		return nil, err
	}
	payload = append(payload, '\n')
	if _, err := conn.Write(payload); err != nil {
		return nil, err
	}

	reader := bufio.NewReaderSize(conn, 64*1024)
	line, err := reader.ReadBytes('\n')
	if err != nil {
		return nil, err
	}
	var resp rpcResponse
	if err := json.Unmarshal(line, &resp); err != nil {
		return nil, fmt.Errorf("decode wrapper response: %w", err)
	}
	if !resp.OK {
		if resp.Error == "" {
			return nil, errors.New("wrapper operation failed")
		}
		return nil, errors.New(resp.Error)
	}
	return &resp, nil
}
