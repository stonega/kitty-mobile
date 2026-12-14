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
	var required *preview.Required
	if errors.As(err, &required) {
		writeJSON(w, 403, map[string]any{"error": required.Error(), "choices": required.Choices})
		return
	}
	if err != nil {
		fail(404, "unavailable")
		return
	}
	writeJSON(w, 200, info)
}

func (s *Server) ClosePreviews() { s.files.Close() }

func (s *Server) previewSessionCurrent(ctx context.Context, session preview.Session, cwd string) bool {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	meta, err := kitty.GetWindowMeta(ctx, session.Socket, session.Window)
	return err == nil && meta.PID == session.PID && filepath.Clean(meta.Cwd) == cwd
}

func (s *Server) previewAccess(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, 200, s.files.Access())
}

func (s *Server) requestPreviewAccess(w http.ResponseWriter, r *http.Request) {
	var req struct {
		preview.Scope
		Persistent bool `json:"persistent"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil {
		writeJSON(w, 400, map[string]string{"error": "invalid"})
		return
	}
	pending, err := s.files.Request(req.Scope, req.Persistent)
	switch {
	case errors.Is(err, preview.ErrBusy):
		writeJSON(w, 429, map[string]string{"error": "busy"})
	case err != nil:
		writeJSON(w, 403, map[string]string{"error": "unavailable"})
	case pending.Status == "approved":
		writeJSON(w, 200, pending)
	default:
		writeJSON(w, 202, pending)
	}
}

func (s *Server) previewRequestStatus(w http.ResponseWriter, r *http.Request) {
	req, ok := s.files.Status(r.PathValue("id"), r.Method == http.MethodDelete)
	if !ok {
		writeJSON(w, 404, map[string]string{"error": "expired"})
		return
	}
	writeJSON(w, 200, req)
}

func (s *Server) revokePreviewAccess(w http.ResponseWriter, r *http.Request) {
	if err := s.files.Revoke(r.PathValue("id")); err != nil {
		writeJSON(w, 500, map[string]string{"error": "storage"})
		return
	}
	w.WriteHeader(204)
}
