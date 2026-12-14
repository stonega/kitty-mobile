package preview

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"
)

type Policy string

const (
	Manual Policy = "manual"
	Ask    Policy = "ask"
	Auto   Policy = "auto"
)

type AccessConfig struct {
	Policy    Policy
	GrantFile string
	Confirm   func(context.Context, Request) (bool, error)
	Current   func(context.Context, Session, string) bool
}

type Scope struct {
	Path string `json:"path"`
	Kind string `json:"kind"`
}

type Choice struct {
	Scope
	Label string `json:"label"`
}

type Required struct {
	Choices []Choice `json:"choices"`
}

func (*Required) Error() string { return "access_required" }

type Grant struct {
	Scope
	ID         string `json:"id"`
	Persistent bool   `json:"persistent"`
	ExpiresAt  int64  `json:"expiresAt,omitempty"`
}

type Request struct {
	Grant
	Status   string `json:"status"`
	Deadline int64  `json:"deadline"`
}

type Access struct {
	Policy  Policy   `json:"policy"`
	Roots   []string `json:"roots"`
	Grants  []Grant  `json:"grants"`
	Pending *Request `json:"pending"`
}

// Mutable state is protected by Store.mu along with open preview handles.
type accessState struct {
	AccessConfig
	grants     []Grant
	requests   []Request
	cancel     context.CancelFunc
	nextPrompt time.Time
	closed     bool
}

func (s *Store) initAccess(cfg AccessConfig) {
	if cfg.Policy != Ask && cfg.Policy != Auto {
		cfg.Policy = Manual
	}
	s.access.AccessConfig = cfg
	if cfg.Policy == Manual || cfg.GrantFile == "" {
		return
	}
	st, err := os.Lstat(cfg.GrantFile)
	if err != nil || !st.Mode().IsRegular() || st.Mode().Perm()&0077 != 0 || st.Size() > 1<<20 {
		return
	}
	data, err := os.ReadFile(cfg.GrantFile)
	var grants []Grant
	if err != nil || json.Unmarshal(data, &grants) != nil || len(grants) > 128 {
		return
	}
	for _, g := range grants {
		if id, err := hex.DecodeString(g.ID); err == nil && len(id) == 16 && g.Persistent && g.ExpiresAt == 0 && g.Scope.valid() {
			s.access.grants = append(s.access.grants, g)
		}
	}
}

func saveGrants(path string, grants []Grant) error {
	if path == "" {
		return errors.New("no permission store")
	}
	keep := make([]Grant, 0, len(grants))
	for _, g := range grants {
		if g.Persistent {
			keep = append(keep, g)
		}
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".preview-grants-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(keep)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func within(dir, path string) bool {
	rel, err := filepath.Rel(dir, path)
	return err == nil && rel != "." && filepath.IsLocal(rel)
}

// Dynamic scopes must be unambiguous when displayed in a desktop dialog.
// Never auto-share a home directory, filesystem root, or system tree.
func (scope Scope) valid() bool {
	p := scope.Path
	if (scope.Kind != "file" && scope.Kind != "directory") || !filepath.IsAbs(p) || filepath.Clean(p) != p ||
		len(p) > 1024 || strings.TrimSpace(p) != p || strings.Contains(p, "\\") || restricted(p) ||
		strings.IndexFunc(p, func(r rune) bool { return !unicode.IsPrint(r) }) >= 0 {
		return false
	}
	home, _ := os.UserHomeDir()
	if p == "/" || p == home || within(p, home) {
		return false
	}
	lower := strings.ToLower(p)
	switch lower {
	case "/home", "/users", "/tmp", "/private", "/private/tmp", "/var", "/var/tmp", "/volumes", "/mnt", "/media":
		return false
	}
	for _, dir := range []string{"/etc", "/private/etc", "/dev", "/proc", "/sys", "/run", "/boot", "/usr", "/bin", "/sbin", "/root", "/system", "/library", "/var/lib", "/var/log", "/var/run", "/private/var/db"} {
		if lower == dir || strings.HasPrefix(lower, dir+"/") {
			return false
		}
	}
	return true
}

func choices(path, cwd string) error {
	file := Scope{path, "file"}
	if !file.valid() {
		return denied
	}
	options := []Choice{{file, "file"}}
	dir, label := filepath.Dir(path), "folder"
	if within(cwd, path) && (Scope{cwd, "directory"}).valid() {
		dir, label = cwd, "project"
	}
	if scope := (Scope{dir, "directory"}); scope.valid() {
		options = append(options, Choice{scope, label})
		if parent := (Scope{filepath.Dir(dir), "directory"}); parent.valid() {
			options = append(options, Choice{parent, "parent"})
		}
	}
	return &Required{options}
}

func (a *accessState) prune() {
	now := time.Now().UnixMilli()
	a.grants = slices.DeleteFunc(a.grants, func(g Grant) bool { return !g.Persistent && g.ExpiresAt <= now })
}

func (s *Store) permission(path, cwd string) (root, grantID string, automatic bool, err error) {
	for _, root := range s.roots {
		if within(root, path) {
			return root, "", false, nil
		}
	}
	a := &s.access
	if a.Policy == Manual {
		return "", "", false, denied
	}
	if !(Scope{path, "file"}).valid() {
		return "", "", false, denied
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	a.prune()
	for _, g := range a.grants {
		if g.Kind == "file" && g.Path == path {
			return filepath.Dir(path), g.ID, false, nil
		}
		if g.Kind == "directory" && within(g.Path, path) {
			return g.Path, g.ID, false, nil
		}
	}
	if a.Policy == Auto && a.Current != nil && (Scope{cwd, "directory"}).valid() && within(cwd, path) {
		return cwd, "", true, nil
	}
	return "", "", false, choices(path, cwd)
}

func (s *Store) Access() Access {
	s.mu.Lock()
	defer s.mu.Unlock()
	a := &s.access
	a.prune()
	state := Access{Policy: a.Policy, Roots: append([]string{}, s.roots...), Grants: append([]Grant{}, a.grants...)}
	if len(a.requests) > 0 && a.requests[0].Status == "pending" {
		pending := a.requests[0]
		state.Pending = &pending
	}
	return state
}

var ErrBusy = errors.New("busy")

func (s *Store) Request(scope Scope, persistent bool) (Request, error) {
	a := &s.access
	if strings.HasPrefix(scope.Path, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return Request{}, denied
		}
		scope.Path = filepath.Join(home, scope.Path[2:])
	}
	if filepath.IsAbs(scope.Path) && !strings.HasPrefix(scope.Path, "//") {
		scope.Path = filepath.Clean(scope.Path)
	}
	if a.Policy == Manual || a.Confirm == nil || !scope.valid() {
		return Request{}, denied
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	a.prune()
	// Retrying a request after a network interruption must not duplicate a grant.
	existing := slices.IndexFunc(a.grants, func(g Grant) bool { return g.Scope == scope })
	if existing >= 0 && (a.grants[existing].Persistent || !persistent) {
		return Request{Grant: a.grants[existing], Status: "approved"}, nil
	}
	if a.closed || a.cancel != nil || time.Now().Before(a.nextPrompt) || (existing < 0 && len(a.grants) >= 128) {
		return Request{}, ErrBusy
	}
	var buf [16]byte
	rand.Read(buf[:])
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	deadline, _ := ctx.Deadline()
	req := Request{Grant: Grant{ID: hex.EncodeToString(buf[:]), Scope: scope, Persistent: persistent}, Status: "pending", Deadline: deadline.UnixMilli()}
	a.requests = append([]Request{req}, a.requests[:min(len(a.requests), 31)]...)
	a.cancel = cancel
	a.nextPrompt = time.Now().Add(3 * time.Second)
	go s.confirm(ctx, req)
	return req, nil
}

func (s *Store) confirm(ctx context.Context, req Request) {
	a := &s.access
	ok, err := a.Confirm(ctx, req)
	if err == nil && ok && ctx.Err() == nil {
		// Check existence only after approval. A denied request reveals no file metadata.
		var f *os.File
		f, _, err = openPath(req.Path, req.Kind == "directory")
		if err == nil {
			f.Close()
		}
		if err != nil {
			req.Status = "unavailable"
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if a.requests[0].ID != req.ID || a.requests[0].Status != "pending" {
		return // Cancelled while the desktop dialog was running.
	}
	defer a.cancel()
	a.cancel = nil
	switch {
	case ctx.Err() != nil || time.Now().UnixMilli() >= req.Deadline:
		req.Status = "expired"
	case err != nil:
		if req.Status != "unavailable" {
			req.Status = "dialog"
		}
	case !ok:
		req.Status = "denied"
	default:
		if !req.Persistent {
			req.ExpiresAt = time.Now().Add(time.Hour).UnixMilli()
		}
		// Upgrading a temporary permission replaces it only after desktop
		// confirmation and a successful write of the remembered permission.
		next := slices.DeleteFunc(slices.Clone(a.grants), func(g Grant) bool { return g.Scope == req.Scope })
		next = append(next, req.Grant)
		if req.Persistent && saveGrants(a.GrantFile, next) != nil {
			req.Status = "storage"
		} else {
			a.grants = next
			req.Status = "approved"
		}
	}
	a.requests[0] = req
}

func (s *Store) Status(id string, cancel bool) (Request, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a := &s.access
	for i := range a.requests {
		req := &a.requests[i]
		if req.ID == id {
			if cancel && req.Status == "pending" {
				req.Status = "cancelled"
				a.cancel()
				a.cancel = nil
			}
			return *req, true
		}
	}
	return Request{}, false
}

func (s *Store) Close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	a := &s.access
	a.closed = true
	if a.cancel != nil {
		a.requests[0].Status = "cancelled"
		a.cancel()
		a.cancel = nil
	}
}

func (s *Store) Revoke(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	a := &s.access
	for i, g := range a.grants {
		if g.ID == id {
			next := slices.Delete(slices.Clone(a.grants), i, i+1)
			if g.Persistent {
				if err := saveGrants(a.GrantFile, next); err != nil {
					return err
				}
			}
			a.grants = next
			break
		}
	}
	return nil
}
