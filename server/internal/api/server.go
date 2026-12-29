package api

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/gorilla/websocket"
	"github.com/stonega/kitty-mobile/server/internal/backend"
	"github.com/stonega/kitty-mobile/server/internal/dev"
	"github.com/stonega/kitty-mobile/server/internal/kitty"
	"github.com/stonega/kitty-mobile/server/internal/preview"
)

const (
	defaultWSPingInterval      = 25 * time.Second
	defaultWSPongWait          = 60 * time.Second
	previewFetchTimeout        = 400 * time.Millisecond
	previewFetchConcurrency    = 6
	maxPreviewRunes            = 140
	maxImageUploadBytes        = 20 << 20 // 20 MiB
	maxFileUploadOverheadBytes = 2 << 20  // 2 MiB for multipart headers and caption
	imageUploadMaxAge          = 24 * time.Hour
)

var (
	maxFileUploadBytes  int64 = 50 << 20 // 50 MiB
	wsMetaFetchInterval       = 1200 * time.Millisecond
)

var ansiEscapeRe = regexp.MustCompile(
	`\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)` + // OSC sequences
		`|\x1b[PX^_][^\x1b]*\x1b\\` + // DCS, SOS, PM, APC sequences
		`|\x1b\[[0-?]*[ -/]*[@-~]` + // CSI sequences
		`|\x1b[()#%*+\-./][0-9A-Za-z]` + // 3-byte ESC sequences
		`|\x1b[@-Z\\\-_]` + // 2-byte ESC sequences
		`|\x9b[0-?]*[ -/]*[@-~]`, // 8-bit CSI sequences
)

type Config struct {
	Connections  http.Handler
	PreviewRoots []string // nil for default previews, empty to disable, otherwise a directory allowlist
	Token        string
	SocketGlob   string
	Backend      backend.Backend
	Version      string
	PingInterval time.Duration
	PongWait     time.Duration
}

type Server struct {
	files           *preview.Store
	cfg             Config
	backend         backend.Backend
	upgrader        websocket.Upgrader
	mux             *http.ServeMux
	startedAt       time.Time
	activeWSClients atomic.Int64
	authenticated   atomic.Bool
	development     dev.Discovery
	devStreams      chan struct{}
	adbSessions     adbSessions
}

func NewServer(cfg Config) *Server {
	if cfg.SocketGlob == "" {
		cfg.SocketGlob = "/tmp/kitty-*"
	}
	if cfg.Backend == nil {
		cfg.Backend = kitty.NewBackend(cfg.SocketGlob)
	}
	if cfg.Version == "" {
		cfg.Version = "0.10.0"
	}
	if cfg.PingInterval <= 0 {
		cfg.PingInterval = defaultWSPingInterval
	}
	if cfg.PongWait <= 0 {
		cfg.PongWait = defaultWSPongWait
	}
	s := &Server{
		cfg:         cfg,
		backend:     cfg.Backend,
		development: dev.Discovery{SocketGlob: cfg.SocketGlob, Backend: cfg.Backend},
		devStreams:  make(chan struct{}, 64),
		upgrader: websocket.Upgrader{
			ReadBufferSize:  4096,
			WriteBufferSize: 64 * 1024,
			CheckOrigin: func(r *http.Request) bool {
				return true
			},
		},
		mux:       http.NewServeMux(),
		startedAt: time.Now(),
	}
	s.files = preview.New(cfg.PreviewRoots, s.previewSessionCurrent)
	s.registerRoutes()
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/preview/") {
		s.mux.ServeHTTP(w, r)
		return
	}
	// CORS headers for local web/Expo dev
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	s.mux.ServeHTTP(w, r)
}

func (s *Server) registerRoutes() {
	if s.cfg.Connections != nil {
		s.mux.Handle("POST /api/connections", s.cfg.Connections)
	}
	s.mux.HandleFunc("POST /api/preview/open", s.devAuth(s.openPreviewFile))
	s.mux.HandleFunc("POST /api/preview/list", s.devAuth(s.listPreviewDir))
	s.mux.HandleFunc("POST /api/preview/save", s.devAuth(s.savePreviewFile))
	s.mux.HandleFunc("GET /api/preview/{id}", s.devAuth(s.files.ServeHTTP))
	s.mux.HandleFunc("DELETE /api/preview/{id}", s.devAuth(s.files.ServeHTTP))
	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("GET /api/metrics", s.withAuth(s.handleMetrics))
	s.mux.HandleFunc("GET /api/theme", s.withAuth(s.handleGetTheme))
	s.mux.HandleFunc("GET /api/sessions", s.withAuth(s.handleListSessions))
	s.mux.HandleFunc("GET /api/window/text", s.withAuth(s.handleGetWindowText))
	s.mux.HandleFunc("GET /api/window/plain", s.withAuth(s.handleGetWindowPlain))
	s.mux.HandleFunc("GET /api/window/export", s.withAuth(s.handleExportWindow))
	s.mux.HandleFunc("GET /api/window/colors", s.withAuth(s.handleGetWindowColors))
	s.mux.HandleFunc("POST /api/window/text", s.withAuth(s.handleSendText))
	s.mux.HandleFunc("POST /api/window/image", s.withAuth(s.handleSendWindowImage))
	s.mux.HandleFunc("POST /api/window/file", s.withAuth(s.handleSendWindowFile))
	s.mux.HandleFunc("POST /api/window/key", s.withAuth(s.handleSendKey))
	s.mux.HandleFunc("POST /api/window/focus", s.withAuth(s.handleFocusWindow))
	s.mux.HandleFunc("POST /api/window/title", s.withAuth(s.handleSetWindowTitle))
	s.mux.HandleFunc("POST /api/window/launch", s.withAuth(s.handleLaunchWindow))
	s.mux.HandleFunc("POST /api/window/close", s.withAuth(s.handleCloseWindow))
	s.mux.HandleFunc("POST /api/window/clear", s.withAuth(s.handleClearWindow))
	s.mux.HandleFunc("POST /api/window/scroll", s.withAuth(s.handleScrollWindow))
	s.mux.HandleFunc("POST /api/tab/focus", s.withAuth(s.handleFocusTab))
	s.mux.HandleFunc("POST /api/tab/close", s.withAuth(s.handleCloseTab))
	s.mux.HandleFunc("POST /api/windows/broadcast", s.withAuth(s.handleBroadcast))
	s.mux.HandleFunc("GET /ws/window", s.withAuth(s.handleWindowWS))
	s.mux.HandleFunc("GET /api/dev/services", s.devAuth(s.handleDevServices))
	s.mux.HandleFunc("GET /ws/dev/preview", s.devAuth(s.handlePreview))
	s.mux.HandleFunc("GET /ws/dev/adb", s.devAuth(s.handleADB))
}

// ConnectionStats reports whether a client authenticated during this run and
// the current number of open terminal streams. Health probes never count.
func (s *Server) ConnectionStats() (bool, int64) {
	return s.authenticated.Load(), s.activeWSClients.Load()
}

func (s *Server) withAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.cfg.Token != "" {
			token := extractToken(r)
			if subtle.ConstantTimeCompare([]byte(token), []byte(s.cfg.Token)) != 1 {
				writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized"})
				return
			}
		}
		s.authenticated.Store(true)
		next(w, r)
	}
}

func extractToken(r *http.Request) string {
	auth := r.Header.Get("Authorization")
	if strings.HasPrefix(auth, "Bearer ") {
		return strings.TrimSpace(strings.TrimPrefix(auth, "Bearer "))
	}
	if q := r.URL.Query().Get("token"); q != "" {
		return q
	}
	return ""
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (s *Server) enabledBackends() []string {
	if p, ok := s.backend.(backend.EnabledBackendsProvider); ok {
		return p.EnabledNames()
	}
	if s.backend != nil && s.backend.Name() != "" {
		return []string{s.backend.Name()}
	}
	return nil
}

func (s *Server) targetCapabilities(socket string) backend.Capabilities {
	if p, ok := s.backend.(backend.TargetCapabilitiesProvider); ok {
		return p.CapabilitiesFor(socket)
	}
	if s.backend != nil {
		return s.backend.Capabilities()
	}
	return backend.Capabilities{}
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	resp := map[string]any{
		"ok":      true,
		"version": s.cfg.Version,
		"time":    time.Now().UnixMilli(),
	}
	if backends := s.enabledBackends(); len(backends) > 0 {
		resp["backends"] = backends
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleMetrics(w http.ResponseWriter, r *http.Request) {
	sockets, err := s.backend.Discover(r.Context())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	resp := map[string]any{
		"version":            s.cfg.Version,
		"uptime_sec":         int64(time.Since(s.startedAt).Seconds()),
		"active_ws_clients":  s.activeWSClients.Load(),
		"discovered_sockets": len(sockets),
		"timestamp":          time.Now().UnixMilli(),
	}
	if backends := s.enabledBackends(); len(backends) > 0 {
		resp["backends"] = backends
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleListSessions(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()

	instances, err := s.backend.ListInstances(ctx)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}

	type windowRef struct {
		socket string
		win    *backend.Window
	}
	var refs []windowRef
	for ii := range instances {
		for oi := range instances[ii].OSWindows {
			for ti := range instances[ii].OSWindows[oi].Tabs {
				for wi := range instances[ii].OSWindows[oi].Tabs[ti].Windows {
					win := &instances[ii].OSWindows[oi].Tabs[ti].Windows[wi]
					win.Status = deriveSessionWindowStatus(win)
					refs = append(refs, windowRef{
						socket: instances[ii].Socket,
						win:    win,
					})
				}
			}
		}
	}

	includePreview := r.URL.Query().Get("preview") != "false"
	if includePreview && len(refs) > 0 {
		sem := make(chan struct{}, previewFetchConcurrency)
		var wg sync.WaitGroup
		for _, ref := range refs {
			wg.Add(1)
			go func(r windowRef) {
				defer wg.Done()
				select {
				case sem <- struct{}{}:
					defer func() { <-sem }()
				case <-ctx.Done():
					return
				}
				winCtx, winCancel := context.WithTimeout(ctx, previewFetchTimeout)
				defer winCancel()
				text, err := s.backend.GetText(winCtx, r.socket, r.win.ID, "screen", false, false)
				if err != nil {
					return
				}
				r.win.PreviewLine = extractPreviewLine(text)
			}(ref)
		}
		wg.Wait()
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"instances":         instances,
		"timestamp":         time.Now().UnixMilli(),
		"server_version":    s.cfg.Version,
		"active_ws_clients": s.activeWSClients.Load(),
	})
}

func (s *Server) validateSocketAndID(socketPath string, id int) error {
	if id <= 0 {
		return fmt.Errorf("invalid window id")
	}
	if !s.backend.ValidateTarget(socketPath) {
		return fmt.Errorf("socket not found or not allowed")
	}
	return nil
}

func (s *Server) validateSocketAndTabID(socketPath string, id int) error {
	if id <= 0 {
		return fmt.Errorf("invalid tab id")
	}
	if !s.backend.ValidateTarget(socketPath) {
		return fmt.Errorf("socket not found or not allowed")
	}
	return nil
}

func (s *Server) handleGetWindowText(w http.ResponseWriter, r *http.Request) {
	socketPath := r.URL.Query().Get("socket")
	id, err := strconv.Atoi(r.URL.Query().Get("id"))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid id"})
		return
	}
	if err := s.validateSocketAndID(socketPath, id); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	extent := r.URL.Query().Get("extent")
	if extent == "" {
		extent = "screen"
	}
	ansi := r.URL.Query().Get("ansi") != "false"
	cursor := r.URL.Query().Get("cursor") != "false"
	var maxLines int
	if rawMaxLines := strings.TrimSpace(r.URL.Query().Get("max_lines")); rawMaxLines != "" {
		v, err := strconv.Atoi(rawMaxLines)
		if err != nil || v < 0 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid max_lines"})
			return
		}
		maxLines = v
	}

	timeout := 4 * time.Second
	if extent == "all" {
		timeout = 8 * time.Second
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()

	text, err := s.backend.GetText(ctx, socketPath, id, extent, ansi, cursor)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	var (
		totalLines int
		truncated  bool
	)
	if maxLines > 0 {
		text, totalLines, truncated = tailANSILines(text, maxLines)
	}
	meta, _ := s.backend.GetWindowMeta(ctx, socketPath, id)
	resp := map[string]any{
		"text": text,
	}
	if maxLines > 0 {
		resp["truncated"] = truncated
		resp["total_lines"] = totalLines
	}
	if meta != nil {
		resp["cols"] = meta.Columns
		resp["rows"] = meta.Lines
		resp["title"] = meta.Title
		resp["cwd"] = meta.Cwd
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleGetWindowPlain(w http.ResponseWriter, r *http.Request) {
	socketPath := r.URL.Query().Get("socket")
	id, err := strconv.Atoi(r.URL.Query().Get("id"))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid id"})
		return
	}
	if err := s.validateSocketAndID(socketPath, id); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	extent := strings.TrimSpace(r.URL.Query().Get("extent"))
	if extent == "" {
		extent = "screen"
	}
	if extent != "screen" && extent != "all" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid extent: must be \"screen\" or \"all\""})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()

	raw, err := s.backend.GetText(ctx, socketPath, id, extent, false, false)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	text, lines := sanitizePlainText(raw)
	meta, _ := s.backend.GetWindowMeta(ctx, socketPath, id)
	resp := map[string]any{
		"text":  text,
		"lines": lines,
		"cols":  0,
		"rows":  0,
		"title": "",
		"cwd":   "",
	}
	if meta != nil {
		resp["cols"] = meta.Columns
		resp["rows"] = meta.Lines
		resp["title"] = meta.Title
		resp["cwd"] = meta.Cwd
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleExportWindow(w http.ResponseWriter, r *http.Request) {
	socketPath := r.URL.Query().Get("socket")
	id, err := strconv.Atoi(r.URL.Query().Get("id"))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid id"})
		return
	}
	if err := s.validateSocketAndID(socketPath, id); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	format := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
	if format == "" {
		format = "md"
	}
	if format != "md" && format != "txt" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid format: must be \"md\" or \"txt\""})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()

	raw, err := s.backend.GetText(ctx, socketPath, id, "all", false, false)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	text, _ := sanitizePlainText(raw)
	meta, _ := s.backend.GetWindowMeta(ctx, socketPath, id)

	filename := fmt.Sprintf("kitty-window-%d.%s", id, format)
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", filename))

	if format == "txt" {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(text))
		return
	}

	title := ""
	cwd := ""
	if meta != nil {
		title = strings.TrimSpace(meta.Title)
		cwd = strings.TrimSpace(meta.Cwd)
	}
	body := formatMarkdownExport(id, title, cwd, time.Now().UTC(), text)
	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(body))
}

func formatMarkdownExport(id int, title, cwd string, ts time.Time, text string) string {
	heading := title
	if heading == "" {
		heading = fmt.Sprintf("Kitty Window %d", id)
	}

	fence := "```"
	for strings.Contains(text, fence) {
		fence += "`"
	}

	var b strings.Builder
	b.WriteString("# ")
	b.WriteString(heading)
	b.WriteString("\n\n")
	if cwd != "" {
		b.WriteString("- **CWD**: `")
		b.WriteString(cwd)
		b.WriteString("`\n")
	}
	b.WriteString("- **Timestamp**: ")
	b.WriteString(ts.Format(time.RFC3339))
	b.WriteString("\n\n")
	b.WriteString(fence)
	b.WriteString("text\n")
	b.WriteString(text)
	if text != "" && !strings.HasSuffix(text, "\n") {
		b.WriteString("\n")
	}
	b.WriteString(fence)
	b.WriteString("\n")
	return b.String()
}

type sendTextRequest struct {
	Socket         string `json:"socket"`
	ID             int    `json:"id"`
	Text           string `json:"text"`
	Submit         bool   `json:"submit"`
	BracketedPaste string `json:"bracketed_paste"`
}

func (s *Server) handleSendText(w http.ResponseWriter, r *http.Request) {
	var req sendTextRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json"})
		return
	}
	if err := s.validateSocketAndID(req.Socket, req.ID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()

	if err := s.sendTextWithOptionalSubmit(ctx, req.Socket, req.ID, req.Text, req.BracketedPaste, req.Submit); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

type sendWindowImageRequest struct {
	Socket     string `json:"socket"`
	ID         int    `json:"id"`
	DataBase64 string `json:"data_base64"`
	MimeType   string `json:"mime_type,omitempty"`
	Caption    string `json:"caption,omitempty"`
	Submit     bool   `json:"submit,omitempty"`
}

func (s *Server) handleSendWindowImage(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxImageUploadBytes)

	var req sendWindowImageRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "request body too large"})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json"})
		return
	}
	if err := s.validateSocketAndID(req.Socket, req.ID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	rawB64 := strings.TrimSpace(req.DataBase64)
	dataURIMime := ""
	if strings.HasPrefix(strings.ToLower(rawB64), "data:") {
		if commaIdx := strings.IndexByte(rawB64, ','); commaIdx != -1 {
			header := strings.TrimSpace(rawB64[len("data:"):commaIdx])
			lowerHeader := strings.ToLower(header)
			if strings.HasPrefix(lowerHeader, "image/") && strings.Contains(lowerHeader, ";base64") {
				dataURIMime = strings.TrimSpace(strings.SplitN(header, ";", 2)[0])
				rawB64 = strings.TrimSpace(rawB64[commaIdx+1:])
			}
		}
	}
	if rawB64 == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "data_base64 is required"})
		return
	}

	imgBytes, err := base64.StdEncoding.DecodeString(rawB64)
	if err != nil || len(imgBytes) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid base64 image data"})
		return
	}

	ext := imageExtensionFromMIME(req.MimeType, dataURIMime)
	uploadDir := filepath.Join(os.TempDir(), "kitty-mobile-uploads")
	if err := os.MkdirAll(uploadDir, 0o700); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": fmt.Sprintf("create upload dir: %v", err)})
		return
	}

	randBytes := make([]byte, 2)
	var randHex4 string
	if _, err := rand.Read(randBytes); err == nil {
		randHex4 = hex.EncodeToString(randBytes)
	} else {
		randHex4 = fmt.Sprintf("%04x", time.Now().UnixNano()&0xffff)
	}
	timestamp := time.Now().UTC().Format("20060102-150405")
	savedPath := filepath.Join(uploadDir, fmt.Sprintf("img-%s-%s%s", timestamp, randHex4, ext))
	if err := os.WriteFile(savedPath, imgBytes, 0o600); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": fmt.Sprintf("save image: %v", err)})
		return
	}

	go pruneOldUploadedImages(uploadDir, imageUploadMaxAge)

	caption := strings.TrimSpace(req.Caption)
	textToSend := savedPath + " "
	if caption != "" {
		textToSend = savedPath + " " + caption
	}

	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()

	if err := s.sendTextWithOptionalSubmit(ctx, req.Socket, req.ID, textToSend, "auto", req.Submit); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"path":  savedPath,
		"bytes": len(imgBytes),
	})
}

func (s *Server) handleSendWindowFile(w http.ResponseWriter, r *http.Request) {
	maxBytes := maxFileUploadBytes
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes+maxFileUploadOverheadBytes)

	mr, err := r.MultipartReader()
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "multipart/form-data required"})
		return
	}

	uploadDir := filepath.Join(os.TempDir(), "kitty-mobile-uploads")
	var (
		socket          string
		idRaw           string
		caption         string
		submitRaw       string
		explicitName    string
		partFilename    string
		partContentType string
		hasFile         bool
		fileBytes       int64
		tmpPath         string
		cleanupTmp      = true
	)
	defer func() {
		if cleanupTmp && tmpPath != "" {
			_ = os.Remove(tmpPath)
		}
	}()

	readField := func(p io.Reader, limit int64) (string, error) {
		data, err := io.ReadAll(io.LimitReader(p, limit+1))
		if err != nil {
			return "", err
		}
		if int64(len(data)) > limit {
			return "", fmt.Errorf("field too large")
		}
		return string(data), nil
	}

	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			var maxErr *http.MaxBytesError
			if errors.As(err, &maxErr) {
				writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "file too large"})
				return
			}
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid multipart body"})
			return
		}

		name := part.FormName()
		switch name {
		case "socket":
			val, readErr := readField(part, 4<<10)
			_ = part.Close()
			if readErr != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid socket field"})
				return
			}
			socket = strings.TrimSpace(val)
		case "id":
			val, readErr := readField(part, 64)
			_ = part.Close()
			if readErr != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid id field"})
				return
			}
			idRaw = strings.TrimSpace(val)
		case "caption":
			val, readErr := readField(part, 256<<10)
			_ = part.Close()
			if readErr != nil {
				writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "caption too large"})
				return
			}
			caption = val
		case "submit":
			val, readErr := readField(part, 32)
			_ = part.Close()
			if readErr != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid submit field"})
				return
			}
			submitRaw = strings.TrimSpace(val)
		case "filename":
			val, readErr := readField(part, 4<<10)
			_ = part.Close()
			if readErr != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid filename field"})
				return
			}
			explicitName = strings.TrimSpace(val)
		case "file":
			if hasFile {
				_ = part.Close()
				writeJSON(w, http.StatusBadRequest, map[string]any{"error": "multiple files are not supported"})
				return
			}
			hasFile = true
			partFilename = part.FileName()
			partContentType = part.Header.Get("Content-Type")

			if err := os.MkdirAll(uploadDir, 0o700); err != nil {
				_ = part.Close()
				writeJSON(w, http.StatusInternalServerError, map[string]any{"error": fmt.Sprintf("create upload dir: %v", err)})
				return
			}
			tmpFile, err := os.CreateTemp(uploadDir, ".upload-*")
			if err != nil {
				_ = part.Close()
				writeJSON(w, http.StatusInternalServerError, map[string]any{"error": fmt.Sprintf("create temp file: %v", err)})
				return
			}
			tmpPath = tmpFile.Name()
			n, copyErr := io.Copy(tmpFile, io.LimitReader(part, maxBytes+1))
			closeErr := tmpFile.Close()
			_ = part.Close()
			if copyErr != nil {
				var maxErr *http.MaxBytesError
				if errors.As(copyErr, &maxErr) {
					writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "file too large"})
					return
				}
				writeJSON(w, http.StatusBadRequest, map[string]any{"error": "failed to read file"})
				return
			}
			if closeErr != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]any{"error": fmt.Sprintf("save file: %v", closeErr)})
				return
			}
			if n > maxBytes {
				writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "file too large"})
				return
			}
			fileBytes = n
		default:
			_ = part.Close()
		}
	}

	id, err := strconv.Atoi(idRaw)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid id"})
		return
	}
	if err := s.validateSocketAndID(socket, id); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	if !hasFile || tmpPath == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "file is required"})
		return
	}

	rawName := explicitName
	if rawName == "" {
		rawName = partFilename
	}
	cleanName := sanitizeUploadFilename(rawName, partContentType)

	randBytes := make([]byte, 2)
	var randHex4 string
	if _, err := rand.Read(randBytes); err == nil {
		randHex4 = hex.EncodeToString(randBytes)
	} else {
		randHex4 = fmt.Sprintf("%04x", time.Now().UnixNano()&0xffff)
	}
	timestamp := time.Now().UTC().Format("20060102-150405")
	savedPath := filepath.Join(uploadDir, fmt.Sprintf("file-%s-%s-%s", timestamp, randHex4, cleanName))
	if err := os.Chmod(tmpPath, 0o600); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": fmt.Sprintf("chmod file: %v", err)})
		return
	}
	if err := os.Rename(tmpPath, savedPath); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": fmt.Sprintf("save file: %v", err)})
		return
	}
	cleanupTmp = false

	go pruneOldUploadedImages(uploadDir, imageUploadMaxAge)

	submit := strings.EqualFold(submitRaw, "true") || submitRaw == "1"
	trimmedCaption := strings.TrimSpace(caption)
	textToSend := savedPath + " "
	if trimmedCaption != "" {
		textToSend = savedPath + " " + trimmedCaption
	}

	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()

	if err := s.sendTextWithOptionalSubmit(ctx, socket, id, textToSend, "auto", submit); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"path":  savedPath,
		"name":  cleanName,
		"bytes": fileBytes,
	})
}

func sanitizeUploadFilename(rawName, contentType string) string {
	normalized := strings.TrimSpace(strings.ReplaceAll(rawName, "\\", "/"))
	base := ""
	if normalized != "" {
		base = path.Base(normalized)
		if base == "." || base == "/" || base == ".." {
			base = ""
		}
	}

	var b strings.Builder
	prevUnderscore := false
	for _, r := range base {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '.' || r == '_' || r == '-' {
			b.WriteRune(r)
			prevUnderscore = r == '_'
		} else if !prevUnderscore {
			b.WriteByte('_')
			prevUnderscore = true
		}
	}

	clean := b.String()
	clean = strings.ReplaceAll(clean, "_.", ".")
	for strings.Contains(clean, "..") {
		clean = strings.ReplaceAll(clean, "..", ".")
	}
	clean = strings.TrimLeft(clean, "._-")
	clean = strings.TrimRight(clean, "._")

	if clean == "" {
		return "file" + fileExtensionFromMIME(contentType)
	}

	const maxBytes = 120
	if len(clean) > maxBytes {
		ext := path.Ext(clean)
		if len(ext) > 0 && len(ext) <= 20 && len(ext) < len(clean) {
			stem := truncateUTF8Bytes(clean[:len(clean)-len(ext)], maxBytes-len(ext))
			stem = strings.TrimRight(stem, "._-")
			if stem == "" {
				stem = "file"
			}
			clean = stem + ext
		} else {
			clean = truncateUTF8Bytes(clean, maxBytes)
			clean = strings.TrimRight(clean, "._-")
			if clean == "" {
				clean = "file"
			}
		}
	}
	return clean
}

func truncateUTF8Bytes(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	end := 0
	for i := range s {
		if i > maxBytes {
			break
		}
		end = i
	}
	if end == 0 && maxBytes > 0 {
		_, size := utf8.DecodeRuneInString(s)
		if size <= maxBytes {
			return s[:size]
		}
		return ""
	}
	return s[:end]
}

func fileExtensionFromMIME(mimeType string) string {
	m := strings.ToLower(strings.TrimSpace(mimeType))
	if semi := strings.IndexByte(m, ';'); semi != -1 {
		m = strings.TrimSpace(m[:semi])
	}
	switch m {
	case "image/png":
		return ".png"
	case "image/jpeg", "image/jpg":
		return ".jpg"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	case "application/pdf":
		return ".pdf"
	case "application/json":
		return ".json"
	case "application/zip":
		return ".zip"
	case "application/gzip":
		return ".gz"
	case "text/plain":
		return ".txt"
	case "text/markdown":
		return ".md"
	case "text/csv":
		return ".csv"
	case "video/mp4":
		return ".mp4"
	case "audio/mpeg":
		return ".mp3"
	case "audio/wav", "audio/x-wav":
		return ".wav"
	default:
		return ""
	}
}

func imageExtensionFromMIME(mimeType, dataURIMime string) string {
	for _, candidate := range []string{mimeType, dataURIMime} {
		m := strings.ToLower(strings.TrimSpace(candidate))
		if semi := strings.IndexByte(m, ';'); semi != -1 {
			m = strings.TrimSpace(m[:semi])
		}
		switch m {
		case "image/png":
			return ".png"
		case "image/jpeg", "image/jpg":
			return ".jpg"
		case "image/webp":
			return ".webp"
		case "image/gif":
			return ".gif"
		}
	}
	return ".png"
}

func pruneOldUploadedImages(dir string, maxAge time.Duration) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	cutoff := time.Now().Add(-maxAge)
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		if info.ModTime().Before(cutoff) {
			_ = os.Remove(filepath.Join(dir, entry.Name()))
		}
	}
}

type sendKeyRequest struct {
	Socket string   `json:"socket"`
	ID     int      `json:"id"`
	Keys   []string `json:"keys"`
}

func (s *Server) handleSendKey(w http.ResponseWriter, r *http.Request) {
	var req sendKeyRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json"})
		return
	}
	if err := s.validateSocketAndID(req.Socket, req.ID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()

	if err := s.backend.SendKey(ctx, req.Socket, req.ID, req.Keys); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

type focusWindowRequest struct {
	Socket string `json:"socket"`
	ID     int    `json:"id"`
}

func (s *Server) handleFocusWindow(w http.ResponseWriter, r *http.Request) {
	var req focusWindowRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json"})
		return
	}
	if err := s.validateSocketAndID(req.Socket, req.ID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()

	if err := s.backend.FocusWindow(ctx, req.Socket, req.ID); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

type setWindowTitleRequest struct {
	Socket string `json:"socket"`
	ID     int    `json:"id"`
	Title  string `json:"title"`
}

func (s *Server) handleSetWindowTitle(w http.ResponseWriter, r *http.Request) {
	var req setWindowTitleRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json"})
		return
	}
	if err := s.validateSocketAndID(req.Socket, req.ID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()

	if err := s.backend.SetWindowTitle(ctx, req.Socket, req.ID, req.Title); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

type launchWindowRequest struct {
	Socket string `json:"socket"`
	backend.LaunchOptions
}

func (s *Server) handleLaunchWindow(w http.ResponseWriter, r *http.Request) {
	var req launchWindowRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json"})
		return
	}
	if !s.backend.ValidateTarget(req.Socket) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "socket not found or not allowed"})
		return
	}
	if req.SourceWindowID < 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid source window id"})
		return
	}
	req.Type = strings.TrimSpace(req.Type)
	switch req.Type {
	case "", "window", "tab", "os-window":
	default:
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid launch type: must be \"window\", \"tab\", or \"os-window\""})
		return
	}
	req.Location = strings.TrimSpace(req.Location)
	if req.Location != "" && req.Location != "hsplit" && req.Location != "vsplit" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid launch location: must be \"hsplit\" or \"vsplit\""})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()

	id, err := s.backend.LaunchWindow(ctx, req.Socket, req.LaunchOptions)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
}

type closeWindowRequest struct {
	Socket string `json:"socket"`
	ID     int    `json:"id"`
}

func (s *Server) handleCloseWindow(w http.ResponseWriter, r *http.Request) {
	var req closeWindowRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json"})
		return
	}
	if err := s.validateSocketAndID(req.Socket, req.ID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()

	if err := s.backend.CloseWindow(ctx, req.Socket, req.ID); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

type tabActionRequest struct {
	Socket string `json:"socket"`
	ID     int    `json:"id"`
}

func (s *Server) handleFocusTab(w http.ResponseWriter, r *http.Request) {
	var req tabActionRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json"})
		return
	}
	if err := s.validateSocketAndTabID(req.Socket, req.ID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()

	if err := s.backend.FocusTab(ctx, req.Socket, req.ID); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleCloseTab(w http.ResponseWriter, r *http.Request) {
	var req tabActionRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json"})
		return
	}
	if err := s.validateSocketAndTabID(req.Socket, req.ID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()

	if err := s.backend.CloseTab(ctx, req.Socket, req.ID); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

type clearWindowRequest struct {
	Socket string `json:"socket"`
	ID     int    `json:"id"`
}

func (s *Server) handleClearWindow(w http.ResponseWriter, r *http.Request) {
	var req clearWindowRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json"})
		return
	}
	if err := s.validateSocketAndID(req.Socket, req.ID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()

	if err := s.backend.SendKey(ctx, req.Socket, req.ID, []string{"ctrl+l"}); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

type scrollWindowRequest struct {
	Socket string `json:"socket"`
	ID     int    `json:"id"`
	Amount any    `json:"amount"`
}

func (s *Server) handleScrollWindow(w http.ResponseWriter, r *http.Request) {
	var req scrollWindowRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json"})
		return
	}
	if err := s.validateSocketAndID(req.Socket, req.ID); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	// HTTP API only accepts shortcut strings or integer line deltas (not arbitrary JSON arrays).
	switch req.Amount.(type) {
	case string, float64, int, int64, json.Number:
		if _, err := backend.NormalizeScrollAmount(req.Amount); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
			return
		}
	default:
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid scroll amount: must be \"page_up\", \"page_down\", \"home\", \"end\", or an integer"})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()

	if err := s.backend.ScrollWindow(ctx, req.Socket, req.ID, req.Amount); err != nil {
		if errors.Is(err, backend.ErrUnsupported) {
			writeJSON(w, http.StatusNotImplemented, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

type broadcastTarget struct {
	Socket string `json:"socket"`
	ID     int    `json:"id"`
}

type broadcastRequest struct {
	Targets        []broadcastTarget `json:"targets"`
	Text           string            `json:"text,omitempty"`
	Keys           []string          `json:"keys,omitempty"`
	Submit         bool              `json:"submit,omitempty"`
	BracketedPaste string            `json:"bracketed_paste,omitempty"`
}

type broadcastResult struct {
	Socket string `json:"socket"`
	ID     int    `json:"id"`
	OK     bool   `json:"ok"`
	Error  string `json:"error,omitempty"`
}

const broadcastConcurrency = 16

func (s *Server) handleBroadcast(w http.ResponseWriter, r *http.Request) {
	var req broadcastRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json"})
		return
	}
	if len(req.Targets) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "targets must not be empty"})
		return
	}
	if req.Text == "" && len(req.Keys) == 0 && !req.Submit {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "at least one of text, keys, or submit is required"})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	results := make([]broadcastResult, len(req.Targets))
	sem := make(chan struct{}, broadcastConcurrency)
	var wg sync.WaitGroup

	for i, tgt := range req.Targets {
		wg.Add(1)
		go func(idx int, target broadcastTarget) {
			defer wg.Done()
			res := broadcastResult{
				Socket: target.Socket,
				ID:     target.ID,
			}
			if err := s.validateSocketAndID(target.Socket, target.ID); err != nil {
				res.Error = err.Error()
				results[idx] = res
				return
			}

			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				res.Error = ctx.Err().Error()
				results[idx] = res
				return
			}

			tCtx, tCancel := context.WithTimeout(ctx, 4*time.Second)
			defer tCancel()

			if req.Text != "" || req.Submit {
				if err := s.sendTextWithOptionalSubmit(tCtx, target.Socket, target.ID, req.Text, req.BracketedPaste, req.Submit); err != nil {
					res.Error = err.Error()
					results[idx] = res
					return
				}
			}
			if len(req.Keys) > 0 {
				if err := s.backend.SendKey(tCtx, target.Socket, target.ID, req.Keys); err != nil {
					res.Error = err.Error()
					results[idx] = res
					return
				}
			}

			res.OK = true
			results[idx] = res
		}(i, tgt)
	}

	wg.Wait()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"results": results,
	})
}

func (s *Server) sendTextWithOptionalSubmit(ctx context.Context, socketPath string, windowID int, text, bracketedPaste string, submit bool) error {
	if text != "" {
		bp := bracketedPaste
		if bp == "" && strings.Contains(text, "\n") {
			bp = "auto"
		}
		if err := s.backend.SendText(ctx, socketPath, windowID, text, bp); err != nil {
			return err
		}
	}
	if submit {
		if text != "" {
			// Give TUI frameworks (Ink/Ratatui) a brief moment to ingest pasted text before Enter.
			time.Sleep(40 * time.Millisecond)
		}
		if err := s.backend.SendKey(ctx, socketPath, windowID, []string{"enter"}); err != nil {
			return err
		}
	}
	return nil
}

type wsClientMsg struct {
	Type           string   `json:"type"`
	Socket         string   `json:"socket,omitempty"`
	ID             int      `json:"id,omitempty"`
	Text           string   `json:"text,omitempty"`
	Submit         bool     `json:"submit,omitempty"`
	BracketedPaste string   `json:"bracketed_paste,omitempty"`
	Keys           []string `json:"keys,omitempty"`
	MaxLines       int      `json:"max_lines,omitempty"`
}

type wsScrollbackMsg struct {
	Type       string `json:"type"`
	Socket     string `json:"socket,omitempty"`
	WindowID   int    `json:"window_id,omitempty"`
	ANSI       string `json:"ansi"`
	Cols       int    `json:"cols"`
	Rows       int    `json:"rows"`
	Truncated  bool   `json:"truncated,omitempty"`
	TotalLines int    `json:"total_lines,omitempty"`
	TS         int64  `json:"ts"`
}

type wsScreenMsg struct {
	Type                string                     `json:"type"`
	Socket              string                     `json:"socket,omitempty"`
	WindowID            int                        `json:"window_id,omitempty"`
	CanSwitch           bool                       `json:"can_switch,omitempty"`
	ANSI                string                     `json:"ansi"`
	Cols                int                        `json:"cols"`
	Rows                int                        `json:"rows"`
	Title               string                     `json:"title"`
	Cwd                 string                     `json:"cwd"`
	Status              string                     `json:"status"` // "running" | "idle"
	AtPrompt            *bool                      `json:"at_prompt,omitempty"`
	InAlternateScreen   *bool                      `json:"in_alternate_screen,omitempty"`
	ForegroundProcesses *[]backend.ForegroundProcess `json:"foreground_processes,omitempty"`
	Cmdline             *[]string                    `json:"cmdline,omitempty"`
	ProgramStatus       *[]backend.ProgramStatus     `json:"program_status,omitempty"`
	Colors              *backend.ThemeColors         `json:"colors,omitempty"`
	TS                  int64                        `json:"ts"`
}

func nonNilSlicePtr[T any](s []T) *[]T {
	if len(s) == 0 {
		empty := []T{}
		return &empty
	}
	copied := make([]T, len(s))
	copy(copied, s)
	return &copied
}

type wsMetaSignaturePayload struct {
	AtPrompt            bool                        `json:"at_prompt"`
	InAlternateScreen   bool                        `json:"in_alternate_screen"`
	Title               string                      `json:"title"`
	Cwd                 string                      `json:"cwd"`
	ProgramStatus       []backend.ProgramStatus     `json:"program_status,omitempty"`
	ForegroundProcesses []backend.ForegroundProcess `json:"foreground_processes,omitempty"`
	Cmdline             []string                    `json:"cmdline,omitempty"`
}

func windowMetaSignature(meta *backend.Window) string {
	if meta == nil {
		return ""
	}
	raw, err := json.Marshal(wsMetaSignaturePayload{
		AtPrompt:            meta.AtPrompt,
		InAlternateScreen:   meta.InAlternateScreen,
		Title:               meta.Title,
		Cwd:                 meta.Cwd,
		ProgramStatus:       meta.ProgramStatus,
		ForegroundProcesses: meta.ForegroundProcesses,
		Cmdline:             meta.Cmdline,
	})
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func (s *Server) handleGetTheme(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()

	instances, err := s.backend.ListInstances(ctx)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}

	var (
		focusedSock string
		focusedID   int
		activeSock  string
		activeID    int
		firstSock   string
		firstID     int
	)
	for _, inst := range instances {
		if inst.Capabilities != nil && !inst.Capabilities.Colors {
			continue
		}
		if !s.targetCapabilities(inst.Socket).Colors {
			continue
		}
		for _, osw := range inst.OSWindows {
			for _, tab := range osw.Tabs {
				for _, win := range tab.Windows {
					if firstID == 0 {
						firstSock = inst.Socket
						firstID = win.ID
					}
					if activeID == 0 && win.IsActive {
						activeSock = inst.Socket
						activeID = win.ID
					}
					if focusedID == 0 && win.IsFocused {
						focusedSock = inst.Socket
						focusedID = win.ID
					}
				}
			}
		}
	}

	sock, winID := focusedSock, focusedID
	if winID == 0 {
		sock, winID = activeSock, activeID
	}
	if winID == 0 {
		sock, winID = firstSock, firstID
	}
	if winID == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"colors": nil})
		return
	}

	colors, err := s.backend.GetColors(ctx, sock, winID)
	if err != nil {
		if errors.Is(err, backend.ErrUnsupported) {
			writeJSON(w, http.StatusOK, map[string]any{"colors": nil})
			return
		}
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"colors":    colors,
		"socket":    sock,
		"window_id": winID,
	})
}

func (s *Server) handleGetWindowColors(w http.ResponseWriter, r *http.Request) {
	socketPath := r.URL.Query().Get("socket")
	id, err := strconv.Atoi(r.URL.Query().Get("id"))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid id"})
		return
	}
	if err := s.validateSocketAndID(socketPath, id); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	if !s.targetCapabilities(socketPath).Colors {
		writeJSON(w, http.StatusOK, map[string]any{"colors": nil})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()

	colors, err := s.backend.GetColors(ctx, socketPath, id)
	if err != nil {
		if errors.Is(err, backend.ErrUnsupported) {
			writeJSON(w, http.StatusOK, map[string]any{"colors": nil})
			return
		}
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"colors": colors})
}

func (s *Server) handleWindowWS(w http.ResponseWriter, r *http.Request) {
	socketPath := r.URL.Query().Get("socket")
	id, err := strconv.Atoi(r.URL.Query().Get("id"))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid id"})
		return
	}
	if err := s.validateSocketAndID(socketPath, id); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("ws upgrade failed: %v", err)
		return
	}
	defer conn.Close()
	s.activeWSClients.Add(1)
	defer s.activeWSClients.Add(-1)

	var writeMu sync.Mutex
	writeWS := func(v any) error {
		writeMu.Lock()
		defer writeMu.Unlock()
		_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
		return conn.WriteJSON(v)
	}
	writePing := func() error {
		writeMu.Lock()
		defer writeMu.Unlock()
		_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
		return conn.WriteMessage(websocket.PingMessage, nil)
	}

	pongWait := s.cfg.PongWait
	_ = conn.SetReadDeadline(time.Now().Add(pongWait))
	conn.SetPongHandler(func(string) error {
		return conn.SetReadDeadline(time.Now().Add(pongWait))
	})

	ctx, cancel := context.WithCancel(r.Context())
	var (
		graphics         sync.WaitGroup
		scrollbackWG     sync.WaitGroup
		scrollbackMu     sync.Mutex
		scrollbackCancel context.CancelFunc
		scrollbackSeq    uint64
		scrollbackClosed bool
	)
	cancelScrollback := func() {
		scrollbackMu.Lock()
		if scrollbackCancel != nil {
			scrollbackCancel()
			scrollbackCancel = nil
		}
		scrollbackMu.Unlock()
	}
	defer func() {
		scrollbackMu.Lock()
		scrollbackClosed = true
		if scrollbackCancel != nil {
			scrollbackCancel()
			scrollbackCancel = nil
		}
		scrollbackMu.Unlock()
		scrollbackWG.Wait()
	}()
	defer graphics.Wait()
	defer cancel()

	var (
		targetMu   sync.RWMutex
		curSocket  = socketPath
		curID      = id
		targetGen  uint64
	)
	getTarget := func() (string, int, uint64) {
		targetMu.RLock()
		defer targetMu.RUnlock()
		return curSocket, curID, targetGen
	}

	// Channels to immediately wake the poller after user input or a window switch.
	wakeCh := make(chan struct{}, 1)
	wake := func() {
		select {
		case wakeCh <- struct{}{}:
		default:
		}
	}
	switchCh := make(chan struct{}, 1)
	notifySwitch := func() {
		select {
		case switchCh <- struct{}{}:
		default:
		}
	}

	// Reader goroutine for client commands
	go func() {
		defer cancel()
		for {
			var msg wsClientMsg
			if err := conn.ReadJSON(&msg); err != nil {
				return
			}
			switch msg.Type {
			case "switch_window":
				if err := s.validateSocketAndID(msg.Socket, msg.ID); err != nil {
					_ = writeWS(map[string]any{"type": "error", "error": err.Error()})
				} else {
					switched := false
					targetMu.Lock()
					if curSocket != msg.Socket || curID != msg.ID {
						curSocket = msg.Socket
						curID = msg.ID
						targetGen++
						switched = true
					}
					targetMu.Unlock()
					if switched {
						cancelScrollback()
					}
					notifySwitch()
				}
			case "send_text":
				cmdCtx, cmdCancel := context.WithTimeout(ctx, 4*time.Second)
				sock, winID, _ := getTarget()
				if err := s.sendTextWithOptionalSubmit(cmdCtx, sock, winID, msg.Text, msg.BracketedPaste, msg.Submit); err != nil {
					_ = writeWS(map[string]any{"type": "error", "error": err.Error()})
				} else {
					wake()
				}
				cmdCancel()
			case "send_key":
				cmdCtx, cmdCancel := context.WithTimeout(ctx, 4*time.Second)
				sock, winID, _ := getTarget()
				if err := s.backend.SendKey(cmdCtx, sock, winID, msg.Keys); err != nil {
					_ = writeWS(map[string]any{"type": "error", "error": err.Error()})
				} else {
					wake()
				}
				cmdCancel()
			case "get_scrollback":
				sock, winID, gen := getTarget()
				maxLines := msg.MaxLines
				if maxLines < 0 {
					maxLines = 0
				}

				scrollbackMu.Lock()
				if scrollbackClosed {
					scrollbackMu.Unlock()
					continue
				}
				if scrollbackCancel != nil {
					scrollbackCancel()
				}
				sbCtx, sbCancel := context.WithTimeout(ctx, 8*time.Second)
				scrollbackCancel = sbCancel
				scrollbackSeq++
				mySeq := scrollbackSeq
				scrollbackWG.Add(1)
				scrollbackMu.Unlock()
				go func() {
					defer scrollbackWG.Done()
					defer sbCancel()

					isStale := func() bool {
						if sbCtx.Err() != nil {
							return true
						}
						if _, _, latestGen := getTarget(); latestGen != gen {
							return true
						}
						scrollbackMu.Lock()
						stale := mySeq != scrollbackSeq
						scrollbackMu.Unlock()
						return stale
					}

					text, err := s.backend.GetText(sbCtx, sock, winID, "all", true, false)
					if isStale() {
						return
					}
					if err != nil {
						_ = writeWS(map[string]any{"type": "error", "error": err.Error()})
						return
					}

					meta, _ := s.backend.GetWindowMeta(sbCtx, sock, winID)
					if isStale() {
						return
					}

					cols, rows := 0, 0
					if meta != nil {
						cols, rows = meta.Columns, meta.Lines
					}
					sliced, totalLines, truncated := tailANSILines(text, maxLines)
					_ = writeWS(wsScrollbackMsg{
						Type:       "scrollback",
						Socket:     sock,
						WindowID:   winID,
						ANSI:       sliced,
						Cols:       cols,
						Rows:       rows,
						Truncated:  truncated,
						TotalLines: totalLines,
						TS:         time.Now().UnixMilli(),
					})
				}()
			case "ping":
				_ = writeWS(map[string]any{"type": "pong", "ts": time.Now().UnixMilli()})
			}
		}
	}()

	// Adaptive polling loop
	var (
		lastHash        [32]byte
		hasSentOnce     bool
		lastChangeAt    = time.Now()
		lastMetaFetch   time.Time
		lastColorsFetch time.Time
		cachedMeta      *backend.Window
		cachedMetaSig   string
		lastMetaSig     string
		cachedColors    *backend.ThemeColors
		lastColorsJSON  string
		lastStatus      string
		polledGen       uint64
		graphicsCancel  context.CancelFunc
	)
	graphicsEnabled := r.URL.Query().Get("graphics") == "1"
	startGraphics := func(sock string, winID int, gen uint64) {
		if graphicsCancel != nil {
			graphicsCancel()
			graphicsCancel = nil
		}
		if !graphicsEnabled || !s.targetCapabilities(sock).Graphics {
			return
		}
		gCtx, gCancel := context.WithCancel(ctx)
		graphicsCancel = gCancel
		graphics.Go(func() {
			s.backend.WatchGraphics(gCtx, sock, winID, func(image *backend.Graphics) error {
				_, _, currentGen := getTarget()
				if gCtx.Err() != nil || currentGen != gen {
					return gCtx.Err()
				}
				err := writeWS(map[string]any{
					"type":      "graphics",
					"socket":    sock,
					"window_id": winID,
					"image":     image,
				})
				if err != nil {
					cancel()
				}
				return err
			})
		})
	}
	defer func() {
		if graphicsCancel != nil {
			graphicsCancel()
		}
	}()

	resetForTarget := func(sock string, winID int, gen uint64) {
		polledGen = gen
		lastHash = [32]byte{}
		hasSentOnce = false
		lastChangeAt = time.Now()
		lastMetaFetch = time.Time{}
		lastColorsFetch = time.Time{}
		cachedMeta = nil
		cachedMetaSig = ""
		lastMetaSig = ""
		cachedColors = nil
		lastColorsJSON = ""
		lastStatus = ""
		startGraphics(sock, winID, gen)
	}

	pollOnce := func() bool {
		sock, winID, gen := getTarget()
		if gen != polledGen {
			resetForTarget(sock, winID, gen)
		}

		pollCtx, pollCancel := context.WithTimeout(ctx, 2*time.Second)
		defer pollCancel()

		needMeta := cachedMeta == nil || time.Since(lastMetaFetch) >= wsMetaFetchInterval
		needColors := s.targetCapabilities(sock).Colors && (lastColorsFetch.IsZero() || time.Since(lastColorsFetch) >= 8*time.Second)

		var (
			wg            sync.WaitGroup
			fetchedMeta   *backend.Window
			metaErr       error
			fetchedColors *backend.ThemeColors
			colorsErr     error
		)
		if needMeta {
			wg.Add(1)
			go func() {
				defer wg.Done()
				fetchedMeta, metaErr = s.backend.GetWindowMeta(pollCtx, sock, winID)
			}()
		}
		if needColors {
			wg.Add(1)
			go func() {
				defer wg.Done()
				fetchedColors, colorsErr = s.backend.GetColors(pollCtx, sock, winID)
			}()
		}

		ansi, err := s.backend.GetText(pollCtx, sock, winID, "screen", true, true)
		wg.Wait()

		// Discard stale results if the client switched windows while polling.
		if _, _, latestGen := getTarget(); latestGen != gen {
			return false
		}

		sizeChanged := false
		if needMeta && metaErr == nil && fetchedMeta != nil {
			sizeChanged = cachedMeta == nil || fetchedMeta.Columns != cachedMeta.Columns || fetchedMeta.Lines != cachedMeta.Lines
			cachedMeta = fetchedMeta
			cachedMetaSig = windowMetaSignature(fetchedMeta)
			lastMetaFetch = time.Now()
		}

		colorsChanged := false
		if needColors {
			lastColorsFetch = time.Now()
			if colorsErr == nil && fetchedColors != nil {
				if rawColors, err := json.Marshal(fetchedColors); err == nil {
					if string(rawColors) != lastColorsJSON {
						lastColorsJSON = string(rawColors)
						cachedColors = fetchedColors
						colorsChanged = true
					}
				}
			}
		}

		if err != nil {
			_ = writeWS(map[string]any{"type": "error", "error": err.Error()})
			return false
		}

		now := time.Now()
		sum := sha256.Sum256([]byte(ansi))
		changed := !hasSentOnce || sum != lastHash

		if changed {
			lastHash = sum
			lastChangeAt = now
		}

		metaChanged := cachedMetaSig != lastMetaSig
		status := deriveStatus(cachedMeta, now.Sub(lastChangeAt))
		if changed || sizeChanged || metaChanged || status != lastStatus || colorsChanged {
			lastStatus = status
			lastMetaSig = cachedMetaSig
			hasSentOnce = true

			msg := wsScreenMsg{
				Type:      "screen",
				Socket:    sock,
				WindowID:  winID,
				CanSwitch: true,
				ANSI:      ansi,
				Status:    status,
				TS:        now.UnixMilli(),
			}
			if colorsChanged && cachedColors != nil {
				msg.Colors = cachedColors
			}
			if cachedMeta != nil {
				msg.Cols = cachedMeta.Columns
				msg.Rows = cachedMeta.Lines
				msg.Title = cachedMeta.Title
				msg.Cwd = cachedMeta.Cwd
				atPrompt := cachedMeta.AtPrompt
				msg.AtPrompt = &atPrompt
				inAlternateScreen := cachedMeta.InAlternateScreen
				msg.InAlternateScreen = &inAlternateScreen
				msg.ForegroundProcesses = nonNilSlicePtr(cachedMeta.ForegroundProcesses)
				msg.Cmdline = nonNilSlicePtr(cachedMeta.Cmdline)
				msg.ProgramStatus = nonNilSlicePtr(cachedMeta.ProgramStatus)
			}
			if err := writeWS(msg); err != nil {
				cancel()
				return false
			}
		}
		return changed
	}

	// Send initial frame immediately and attach graphics watcher.
	initSock, initID, initGen := getTarget()
	startGraphics(initSock, initID, initGen)
	pollOnce()

	pingTicker := time.NewTicker(s.cfg.PingInterval)
	defer pingTicker.Stop()

	for {
		idleFor := time.Since(lastChangeAt)
		interval := 120 * time.Millisecond
		if idleFor > 5*time.Second {
			interval = 650 * time.Millisecond
		} else if idleFor > 1500*time.Millisecond {
			interval = 300 * time.Millisecond
		}

		timer := time.NewTimer(interval)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-pingTicker.C:
			timer.Stop()
			if err := writePing(); err != nil {
				cancel()
				return
			}
		case <-switchCh:
			timer.Stop()
			pollOnce()
		case <-wakeCh:
			timer.Stop()
			lastChangeAt = time.Now()
			// Small delay so Kitty renders the keystroke before snapshot
			delay := time.NewTimer(45 * time.Millisecond)
			select {
			case <-ctx.Done():
				delay.Stop()
				return
			case <-switchCh:
				delay.Stop()
			case <-delay.C:
			}
			pollOnce()
		case <-timer.C:
			pollOnce()
		}
	}
}

func isProgramStatusActive(meta *backend.Window) bool {
	if meta == nil {
		return false
	}
	for _, ps := range meta.ProgramStatus {
		st := strings.ToLower(ps.State)
		if st == "running" || st == "busy" || st == "working" || st == "thinking" {
			return true
		}
	}
	return false
}

func deriveSessionWindowStatus(meta *backend.Window) string {
	if meta == nil {
		return "idle"
	}
	if isProgramStatusActive(meta) || meta.HasActivitySinceFocus {
		return "running"
	}
	return "idle"
}

func stripANSI(s string) string {
	return ansiEscapeRe.ReplaceAllString(s, "")
}

func sanitizePlainText(raw string) (string, []string) {
	cleaned := stripANSI(raw)
	cleaned = strings.ReplaceAll(cleaned, "\r\n", "\n")
	cleaned = strings.ReplaceAll(cleaned, "\r", "\n")
	cleaned = strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' {
			return r
		}
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, cleaned)
	trimmed := strings.TrimSuffix(cleaned, "\n")
	if trimmed == "" {
		return cleaned, []string{}
	}
	return cleaned, strings.Split(trimmed, "\n")
}

func extractPreviewLine(raw string) string {
	cleaned := stripANSI(raw)
	cleaned = strings.ReplaceAll(cleaned, "\r", "\n")
	lines := strings.Split(cleaned, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.Map(func(r rune) rune {
			if unicode.IsControl(r) {
				return -1
			}
			return r
		}, lines[i])
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		runes := []rune(line)
		if len(runes) > maxPreviewRunes {
			return string(runes[:maxPreviewRunes])
		}
		return line
	}
	return ""
}

func deriveStatus(meta *backend.Window, idleFor time.Duration) string {
	if isProgramStatusActive(meta) {
		return "running"
	}
	if idleFor < 2500*time.Millisecond {
		return "running"
	}
	return "idle"
}

type sgrState struct {
	bold      bool
	dim       bool
	italic    bool
	underline string
	blink     int
	reverse   bool
	hidden    bool
	strike    bool
	overline  bool
	fg        string
	bg        string
	ulColor   string
}

func (s *sgrState) reset() {
	*s = sgrState{}
}

func (s *sgrState) encode() string {
	var parts []string
	if s.bold {
		parts = append(parts, "1")
	}
	if s.dim {
		parts = append(parts, "2")
	}
	if s.italic {
		parts = append(parts, "3")
	}
	if s.underline != "" {
		parts = append(parts, s.underline)
	}
	if s.blink != 0 {
		parts = append(parts, strconv.Itoa(s.blink))
	}
	if s.reverse {
		parts = append(parts, "7")
	}
	if s.hidden {
		parts = append(parts, "8")
	}
	if s.strike {
		parts = append(parts, "9")
	}
	if s.overline {
		parts = append(parts, "53")
	}
	if s.fg != "" {
		parts = append(parts, s.fg)
	}
	if s.bg != "" {
		parts = append(parts, s.bg)
	}
	if s.ulColor != "" {
		parts = append(parts, s.ulColor)
	}
	if len(parts) == 0 {
		return ""
	}
	return "\x1b[" + strings.Join(parts, ";") + "m"
}

func applySGR(st *sgrState, paramStr string) {
	if paramStr == "" {
		st.reset()
		return
	}
	tokens := strings.Split(paramStr, ";")
	for i := 0; i < len(tokens); i++ {
		tok := tokens[i]
		if tok == "" {
			st.reset()
			continue
		}
		if strings.ContainsRune(tok, ':') {
			switch {
			case strings.HasPrefix(tok, "4:"):
				if tok == "4:0" {
					st.underline = ""
				} else {
					st.underline = tok
				}
			case strings.HasPrefix(tok, "38:"):
				st.fg = tok
			case strings.HasPrefix(tok, "48:"):
				st.bg = tok
			case strings.HasPrefix(tok, "58:"):
				st.ulColor = tok
			}
			continue
		}
		code, err := strconv.Atoi(tok)
		if err != nil {
			continue
		}
		switch {
		case code == 0:
			st.reset()
		case code == 1:
			st.bold = true
		case code == 2:
			st.dim = true
		case code == 3:
			st.italic = true
		case code == 4:
			st.underline = "4"
		case code == 5 || code == 6:
			st.blink = code
		case code == 7:
			st.reverse = true
		case code == 8:
			st.hidden = true
		case code == 9:
			st.strike = true
		case code == 21:
			st.underline = "4:2"
		case code == 22:
			st.bold = false
			st.dim = false
		case code == 23:
			st.italic = false
		case code == 24:
			st.underline = ""
		case code == 25:
			st.blink = 0
		case code == 27:
			st.reverse = false
		case code == 28:
			st.hidden = false
		case code == 29:
			st.strike = false
		case (code >= 30 && code <= 37) || (code >= 90 && code <= 97):
			st.fg = tok
		case code == 39:
			st.fg = ""
		case (code >= 40 && code <= 47) || (code >= 100 && code <= 107):
			st.bg = tok
		case code == 49:
			st.bg = ""
		case code == 53:
			st.overline = true
		case code == 55:
			st.overline = false
		case code == 59:
			st.ulColor = ""
		case code == 38 || code == 48 || code == 58:
			if i+1 >= len(tokens) {
				continue
			}
			var ext string
			switch tokens[i+1] {
			case "5":
				if i+2 < len(tokens) {
					ext = tok + ";5;" + tokens[i+2]
					i += 2
				}
			case "2":
				if i+4 < len(tokens) {
					ext = tok + ";2;" + tokens[i+2] + ";" + tokens[i+3] + ";" + tokens[i+4]
					i += 4
				}
			}
			if ext != "" {
				switch code {
				case 38:
					st.fg = ext
				case 48:
					st.bg = ext
				case 58:
					st.ulColor = ext
				}
			}
		}
	}
}

func scanSGRState(prefix string) sgrState {
	var st sgrState
	n := len(prefix)
	for i := 0; i < n; i++ {
		if prefix[i] != 0x1b || i+1 >= n {
			continue
		}
		switch prefix[i+1] {
		case '[':
			j := i + 2
			paramStart := j
			for j < n && prefix[j] >= 0x30 && prefix[j] <= 0x3f {
				j++
			}
			paramEnd := j
			for j < n && prefix[j] >= 0x20 && prefix[j] <= 0x2f {
				j++
			}
			if j < n && prefix[j] >= 0x40 && prefix[j] <= 0x7e {
				if prefix[j] == 'm' && paramEnd == j {
					applySGR(&st, prefix[paramStart:paramEnd])
				}
				i = j
			}
		case ']':
			j := i + 2
			for j < n {
				if prefix[j] == 0x07 {
					break
				}
				if prefix[j] == 0x1b && j+1 < n && prefix[j+1] == '\\' {
					j++
					break
				}
				j++
			}
			i = j
		case 'P', 'X', '^', '_':
			j := i + 2
			for j < n {
				if prefix[j] == 0x1b && j+1 < n && prefix[j+1] == '\\' {
					j++
					break
				}
				j++
			}
			i = j
		}
	}
	return st
}

// tailANSILines slices ANSI text to the last maxLines lines when maxLines > 0,
// preserving any active SGR styling across the cut boundary.
func tailANSILines(text string, maxLines int) (sliced string, totalLines int, truncated bool) {
	if text == "" {
		return "", 0, false
	}
	lineStarts := []int{0}
	limit := len(text)
	if text[limit-1] == '\n' {
		limit--
	}
	for i := 0; i < limit; i++ {
		if text[i] == '\n' {
			lineStarts = append(lineStarts, i+1)
		}
	}
	totalLines = len(lineStarts)
	if maxLines <= 0 || totalLines <= maxLines {
		return text, totalLines, false
	}
	cutOffset := lineStarts[totalLines-maxLines]
	st := scanSGRState(text[:cutOffset])
	return st.encode() + text[cutOffset:], totalLines, true
}
