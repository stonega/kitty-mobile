package api

import (
	"context"
	"encoding/json"
	"errors"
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

func (s *Server) listPreviewDir(w http.ResponseWriter, r *http.Request) {
	fail := func(status int, code string) { writeJSON(w, status, map[string]string{"error": code}) }
	if !s.files.Enabled() {
		fail(403, "disabled")
		return
	}
	var req struct {
		Socket    string
		ID, PID   int
		Path, Cwd string
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384)).Decode(&req) != nil || req.PID <= 0 || s.validateSocketAndID(req.Socket, req.ID) != nil {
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
	if req.Path != "" && !filepath.IsAbs(req.Path) && req.Path != "~" && !strings.HasPrefix(req.Path, "~/") && (req.Cwd == "" || meta.Cwd != req.Cwd) {
		fail(409, "directory")
		return
	}
	listing, err := s.files.List(meta.Cwd, req.Path)
	if err != nil {
		fail(404, "unavailable")
		return
	}
	writeJSON(w, 200, listing)
}

func (s *Server) savePreviewFile(w http.ResponseWriter, r *http.Request) {
	fail := func(status int, code string) { writeJSON(w, status, map[string]string{"error": code}) }
	if !s.files.Enabled() {
		fail(403, "disabled")
		return
	}
	var req struct {
		Socket                     string
		ID, PID                    int
		Path, Cwd, Version, Content string
	}
	err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&req)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			fail(413, "limit")
			return
		}
		fail(400, "invalid")
		return
	}
	if req.PID <= 0 || req.Path == "" || s.validateSocketAndID(req.Socket, req.ID) != nil {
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
	if !filepath.IsAbs(req.Path) && !strings.HasPrefix(req.Path, "~/") && (req.Cwd == "" || meta.Cwd != req.Cwd) {
		fail(409, "directory")
		return
	}
	session := preview.Session{Socket: req.Socket, Window: req.ID, PID: req.PID}
	info, err := s.files.Save(session, meta.Cwd, req.Path, req.Version, req.Content)
	if err != nil {
		switch {
		case errors.Is(err, preview.ErrChanged):
			fail(409, "changed")
		case errors.Is(err, preview.ErrLimit):
			fail(413, "limit")
		case errors.Is(err, preview.ErrUnsupported):
			fail(422, "unsupported")
		default:
			fail(404, "unavailable")
		}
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
