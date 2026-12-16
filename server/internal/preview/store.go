// Package preview serves read-only previews of desktop files to paired native clients.
package preview

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
	"unicode"

	"golang.org/x/sys/unix"
)

type Session struct {
	Socket      string
	Window, PID int
}
type Info struct {
	ID       string `json:"id"`
	Path     string `json:"path"`
	Kind     string `json:"kind"`
	Size     int64  `json:"size"`
	Modified int64  `json:"modified"`
	Version  string `json:"version"`
}
type entry struct {
	Info
	cwd     string
	session Session
	stat    os.FileInfo
	used    time.Time
}
type Store struct {
	current func(context.Context, Session, string) bool
	roots   []string
	mu      sync.Mutex
	entries map[string]entry
	streams chan struct{}
}

var denied = errors.New("file unavailable")

// A nil root list permits ordinary files by default. An explicit list limits
// previews to those directories, even when all its entries are invalid.
func New(paths []string, current func(context.Context, Session, string) bool) *Store {
	s := &Store{current: current, entries: make(map[string]entry), streams: make(chan struct{}, 12)}
	if paths != nil {
		s.roots = make([]string, 0, len(paths))
	}
	for _, p := range paths {
		if strings.HasPrefix(p, "~/") {
			home, err := os.UserHomeDir()
			if err != nil {
				continue
			}
			p = filepath.Join(home, p[2:])
		}
		if p == "" {
			continue
		}
		if abs, err := filepath.Abs(p); err == nil && abs != "/" {
			s.roots = append(s.roots, previewPath(abs, runtime.GOOS))
		}
	}
	return s
}

func (s *Store) Enabled() bool { return s.roots == nil || len(s.roots) > 0 }

// Resolve only the fixed macOS aliases, before checking scope or opening files.
func previewPath(path, goos string) string {
	if goos == "darwin" && (path == "/var" || path == "/tmp" || strings.HasPrefix(path, "/var/") || strings.HasPrefix(path, "/tmp/")) {
		return "/private" + path
	}
	return path
}

func (s *Store) allows(path string) bool {
	if restricted(path) {
		return false
	}
	if s.roots != nil {
		for _, root := range s.roots {
			if rel, err := filepath.Rel(root, path); err == nil && rel != "." && filepath.IsLocal(rel) {
				return true
			}
		}
		return false
	}
	// Keep system trees outside the default preview scope.
	lower := strings.ToLower(path)
	for _, dir := range []string{"/etc", "/private/etc", "/dev", "/proc", "/sys", "/run", "/boot", "/usr", "/bin", "/sbin", "/root", "/system", "/library",
		"/var/lib", "/var/log", "/var/run", "/private/var/db", "/private/var/lib", "/private/var/log", "/private/var/run"} {
		if lower == dir || strings.HasPrefix(lower, dir+"/") {
			return false
		}
	}
	return true
}

func restricted(path string) bool {
	for _, part := range strings.Split(strings.ToLower(path), "/") {
		switch part {
		case ".azure", ".password-store", ".bash_history", ".zsh_history", ".git-credentials", "keychains", ".mozilla", ".gcloud", ".local", ".secrets":
			return true
		case ".git", ".ssh", ".gnupg", ".aws", ".kube", ".docker", ".config", ".netrc", ".npmrc", ".pypirc", ".env", "credentials", "token", "id_rsa", "id_dsa", "id_ed25519", "id_ecdsa", "authorized_keys", "shadow", "passwd", "kitty-mobile-secrets":
			return true
		}
		if strings.HasPrefix(part, "preview-grants-") || strings.HasPrefix(part, ".preview-grants-") || strings.HasPrefix(part, ".env.") || strings.HasSuffix(part, ".key") || strings.HasSuffix(part, ".pem") || strings.HasSuffix(part, ".p12") || strings.HasSuffix(part, ".pfx") {
			return true
		}
	}
	return false
}

// Walk from an open directory descriptor. Never follow a link (even one into a
// private directory within the same project), including during concurrent renames.
func openFile(path string) (*os.File, os.FileInfo, error) {
	flags := unix.O_RDONLY | unix.O_CLOEXEC | unix.O_NOFOLLOW | unix.O_NONBLOCK
	fd, err := unix.Open("/", flags|unix.O_DIRECTORY, 0)
	if err != nil {
		return nil, nil, denied
	}
	parts := strings.Split(strings.TrimPrefix(path, "/"), "/")
	for i, part := range parts {
		mode := flags
		if i < len(parts)-1 {
			mode |= unix.O_DIRECTORY
		}
		next, err := unix.Openat(fd, part, mode, 0)
		unix.Close(fd)
		if err != nil {
			return nil, nil, denied
		}
		fd = next
	}
	f := os.NewFile(uintptr(fd), path)
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		f.Close()
		return nil, nil, denied
	}
	return f, st, nil
}

func (s *Store) lookup(id string, remove bool) (entry, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.entries[id]
	if !ok || time.Since(e.used) > 15*time.Minute {
		delete(s.entries, id)
		return entry{}, false
	}
	if remove {
		delete(s.entries, id)
	} else {
		e.used = time.Now()
		s.entries[id] = e
	}
	return e, true
}
func (s *Store) Open(session Session, cwd, path, parent string) (Info, error) {
	liveCwd := filepath.Clean(cwd)
	if path == "" || len(path) > 4096 || strings.IndexFunc(path, func(r rune) bool { return !unicode.IsPrint(r) }) >= 0 || strings.Contains(path, "://") || strings.HasPrefix(path, "//") {
		return Info{}, denied
	}
	if parent != "" {
		p, ok := s.lookup(parent, false)
		if !ok || p.session != session || p.cwd != liveCwd {
			return Info{}, denied
		}
		cwd = filepath.Dir(p.Path)
	}
	if strings.HasPrefix(path, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return Info{}, denied
		}
		path = filepath.Join(home, path[2:])
	} else if !filepath.IsAbs(path) {
		if !filepath.IsAbs(cwd) {
			return Info{}, denied
		}
		path = filepath.Join(cwd, path)
	}
	path = previewPath(filepath.Clean(path), runtime.GOOS)
	if !filepath.IsAbs(path) || !s.allows(path) {
		return Info{}, denied
	}
	f, st, err := openFile(path)
	if err != nil {
		return Info{}, denied
	}
	f.Close()
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return Info{}, err
	}
	info := Info{ID: hex.EncodeToString(buf[:]), Path: path, Size: st.Size(), Modified: st.ModTime().UnixMilli(), Kind: kind(path), Version: fmt.Sprintf("%x-%x", st.ModTime().UnixNano(), st.Size())}
	s.mu.Lock()
	if len(s.entries) >= 128 {
		var oldest entry
		for _, item := range s.entries {
			if oldest.ID == "" || item.used.Before(oldest.used) {
				oldest = item
			}
		}
		delete(s.entries, oldest.ID)
	}
	s.entries[info.ID] = entry{Info: info, cwd: liveCwd, session: session, stat: st, used: time.Now()}
	s.mu.Unlock()
	return info, nil
}

func kind(p string) string {
	ext := strings.TrimPrefix(strings.ToLower(filepath.Ext(p)), ".")
	switch ext {
	case "png", "jpeg", "jpg", "gif", "avif", "heif", "heic", "webp", "bmp":
		return "image"
	case "mp4", "mov", "m4v", "webm", "mkv":
		return "video"
	case "mp3", "ogg", "oga", "m4a", "aac", "flac", "wav", "opus":
		return "audio"
	case "md", "markdown", "mdown":
		return "markdown"
	case "diff", "patch":
		return "diff"
	case "mdx", "txt", "log", "out", "err":
		return "text"
	case "json", "jsonc", "yaml", "yml", "toml", "xml", "ini":
		return "config"
	case "csv", "tsv":
		return "table"
	case "htm", "html":
		return "html"
	case "svg":
		return "svg"
	case "mmd", "mermaid":
		return "mermaid"
	case "ipynb":
		return "notebook"
	case "db", "sqlite", "sqlite3", "db3":
		return "sqlite"
	case "zip", "tar", "tgz", "gz":
		return "archive"
	case "docx", "xlsx", "pptx":
		return "office"
	case "pdf":
		return "unsupported"
	}
	return "code"
}

var media = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".bmp": "image/bmp", ".gif": "image/gif", ".webp": "image/webp", ".heic": "image/heic", ".heif": "image/heif", ".avif": "image/avif",
	".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".m4v": "video/mp4", ".mkv": "video/x-matroska",
	".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".flac": "audio/flac", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg", ".aac": "audio/aac",
}

func (s *Store) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	remove := r.Method == http.MethodDelete
	e, ok := s.lookup(r.PathValue("id"), remove)
	if remove {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if !ok {
		http.Error(w, "expired", 410)
		return
	}
	select {
	case s.streams <- struct{}{}:
		defer func() { <-s.streams }()
	default:
		http.Error(w, "busy", 429)
		return
	}
	if s.current == nil || !s.current(r.Context(), e.session, e.cwd) {
		s.lookup(e.ID, true)
		http.Error(w, "expired", 410)
		return
	}
	f, st, err := openFile(e.Path)
	if err != nil {
		http.Error(w, "unavailable", 404)
		return
	}
	defer f.Close()
	if !os.SameFile(e.stat, st) || e.Size != st.Size() || st.ModTime() != e.stat.ModTime() {
		http.Error(w, "changed", 409)
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	if r.URL.Query().Get("view") == "summary" {
		if err := summary(w, f, e); err != nil {
			http.Error(w, "unsupported", 422)
		}
		return
	}
	ct := media[strings.ToLower(filepath.Ext(e.Path))]
	if ct == "" {
		ct = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("ETag", `"`+e.Version+`"`)
	http.ServeContent(privateContent{w}, r, "", st.ModTime(), f)
}

// ServeContent strips Cache-Control on invalid ranges.
type privateContent struct{ http.ResponseWriter }

func (w privateContent) WriteHeader(status int) {
	w.Header().Set("Cache-Control", "no-store")
	w.ResponseWriter.WriteHeader(status)
}
