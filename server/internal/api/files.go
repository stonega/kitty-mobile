package api

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/kitty"
	"github.com/stonega/kitty-mobile/server/internal/preview"
)

func (s *Server) openPreviewFile(w http.ResponseWriter, r *http.Request) {
	fail := func(status int, code string) { writeJSON(w, status, map[string]string{"error": code}) }
	if !s.files.Enabled() {
		fail(403, "disabled")
		return
	}
	var req struct {
		Socket            string
		ID, PID           int
		Path, Cwd, Parent string
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384)).Decode(&req) != nil || req.PID <= 0 || req.Path == "" || s.validateSocketAndID(req.Socket, req.ID) != nil {
		fail(400, "invalid")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	meta, err := kitty.GetWindowMeta(ctx, req.Socket, req.ID)
	if err != nil || meta.PID != req.PID {
		fail(409, "window")
		return
	}
	if req.Parent == "" && !filepath.IsAbs(req.Path) && !strings.HasPrefix(req.Path, "~/") && (req.Cwd == "" || meta.Cwd != req.Cwd) {
		fail(409, "directory")
		return
	}
	session := preview.Session{Socket: req.Socket, Window: req.ID, PID: req.PID}
	info, err := s.files.Open(session, meta.Cwd, req.Path, req.Parent)
	if err != nil {
		fail(404, "unavailable")
		return
	}
	writeJSON(w, 200, info)
}

func (s *Server) previewSessionCurrent(ctx context.Context, session preview.Session, cwd string) bool {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	meta, err := kitty.GetWindowMeta(ctx, session.Socket, session.Window)
	return err == nil && meta.PID == session.PID && filepath.Clean(meta.Cwd) == cwd
}
