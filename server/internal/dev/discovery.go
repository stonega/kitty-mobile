package dev

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/backend"
	"github.com/stonega/kitty-mobile/server/internal/kitty"
)

type Launch struct {
	Runtime string `json:"runtime"`
	URL     string `json:"url"`
}

type Service struct {
	ID        string            `json:"id"`
	Socket    string            `json:"socket"`
	WindowID  int               `json:"windowId"`
	Project   string            `json:"project"`
	Port      int               `json:"port"`
	Kind      string            `json:"kind"`
	Path      string            `json:"path"`
	Runtimes  []string          `json:"runtimes,omitempty"`
	Platforms map[string]Launch `json:"platforms,omitempty"`
	listener  listener
	checked   time.Time
}

type Discovery struct {
	SocketGlob string
	Backend    backend.Backend
	refreshMu  sync.Mutex
	retryAt    map[string]time.Time
	mu         sync.RWMutex
	services   []Service
	refreshed  time.Time
}

func (d *Discovery) provider() backend.Backend {
	if d.Backend != nil {
		return d.Backend
	}
	return kitty.NewBackend(d.SocketGlob)
}

func (l listener) addr() string { return net.JoinHostPort(l.host, strconv.Itoa(l.port)) }
func (l listener) id() string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%s/%d/%d/%s/%s", l.owner.socket, l.owner.window, l.pid, l.identity, l.addr()))))[:32]
}

var printed = regexp.MustCompile(`(?i)\b(?:http|exp|exps)://(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):([0-9]{2,5})\b(/[\w./~-]*)?`)

// Never reuse a printed host, userinfo, query or fragment. Log output alone
// cannot establish ownership or create a forwarding route.
func hints(screen string) map[int]string {
	m := map[int]string{}
	for _, match := range printed.FindAllStringSubmatch(screen, -1) {
		port, _ := strconv.Atoi(match[1])
		p := match[2]
		if p == "" || strings.HasPrefix(p, "//") {
			p = "/"
		}
		m[port] = p
	}
	return m
}

var devProcess = regexp.MustCompile(`^(node(js)?|bun|deno|vite|next(-server)?|npm|pnpm|yarn|python[0-9.]*|uvicorn|gunicorn|ruby|puma|php|java|dotnet|go|air|hugo|nginx|caddy|webpack|esbuild|astro|expo|flask|rails|nuxt|parcel)([^a-z]|$)`)

func (d *Discovery) List(ctx context.Context) ([]Service, error) {
	// A slow HTTP probe must not hold up the browser's asset requests.
	d.refreshMu.Lock()
	defer d.refreshMu.Unlock()
	if time.Since(d.refreshed) < time.Second {
		return d.services, nil
	}
	b := d.provider()
	instances, err := b.ListInstances(ctx)
	if err != nil {
		return nil, err
	}
	ps, err := tree(ctx)
	if err != nil {
		return nil, err
	}
	all, err := listeners(ctx, windowProcesses(ps, windowRoots(instances)))
	if err != nil {
		return nil, err
	}
	for i := range all {
		all[i].name = ps[all[i].pid].name
	}
	return d.update(ctx, all, func(o owner) map[int]string {
		c, cancel := context.WithTimeout(ctx, 300*time.Millisecond)
		defer cancel()
		screen, _ := b.GetText(c, o.socket, o.window, "screen", false, false)
		return hints(screen)
	})
}

func (d *Discovery) update(ctx context.Context, all []listener, screen func(owner) map[int]string) ([]Service, error) {
	old := map[string]Service{}
	for _, s := range d.services {
		old[s.ID] = s
	}
	found := make([]Service, 0)
	byWindow := map[owner]map[int]string{}
	type probeJob struct {
		l    listener
		path string
	}
	var jobs []probeJob
	retryAt := make(map[string]time.Time)
	now := time.Now()
	for _, l := range all {
		id := l.id()
		// The listener identity changes on restart. Avoid repeating GET /
		// (and generating terminal output) while a site is running. Expo's
		// runtime can switch without a restart, so refresh its metadata.
		if s, ok := old[id]; ok && (s.Kind == "web" || now.Sub(s.checked) < 9*time.Second) {
			s.listener = l
			found = append(found, s)
			continue
		}
		if when := d.retryAt[id]; now.Before(when) {
			retryAt[id] = when
			continue
		}
		if len(jobs) >= 32 {
			continue
		}
		if _, ok := byWindow[l.owner]; !ok {
			byWindow[l.owner] = screen(l.owner)
		}
		path, ok := byWindow[l.owner][l.port]
		if !ok && !devProcess.MatchString(l.name) {
			continue
		}
		if path == "" {
			path = "/"
		}
		jobs = append(jobs, probeJob{l, path})
		retryAt[id] = now.Add(20 * time.Second)
	}
	var wg sync.WaitGroup
	sem := make(chan struct{}, 8)
	answers := make(chan Service, len(jobs))
	for _, job := range jobs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				return
			}
			defer func() { <-sem }()
			if s, ok := probe(ctx, job.l, job.path); ok {
				answers <- s
			}
		}()
	}
	wg.Wait()
	close(answers)
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	for s := range answers {
		delete(retryAt, s.ID)
		found = append(found, s)
	}
	sort.Slice(found, func(i, j int) bool {
		if found[i].Port == found[j].Port {
			return found[i].ID < found[j].ID
		}
		return found[i].Port < found[j].Port
	})
	d.mu.Lock()
	d.services = found
	d.mu.Unlock()
	d.retryAt = retryAt
	d.refreshed = time.Now()
	return found, nil
}

func probe(ctx context.Context, l listener, path string) (Service, bool) {
	s := Service{
		ID: l.id(), Socket: l.owner.socket, WindowID: l.owner.window,
		Project: filepath.Base(l.owner.cwd), Port: l.port,
		Kind: "web", Path: path, listener: l, checked: time.Now(),
	}
	client := http.Client{
		Transport:     &http.Transport{DisableKeepAlives: true, MaxResponseHeaderBytes: 32768},
		Timeout:       1300 * time.Millisecond,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	get := func(p string) (*http.Response, error) {
		req, err := http.NewRequestWithContext(ctx, "GET", "http://"+l.addr()+p, nil)
		if err != nil {
			return nil, err
		}
		req.Host = net.JoinHostPort("localhost", strconv.Itoa(l.port))
		req.Header.Set("Accept", "text/html,application/json")
		return client.Do(req)
	}
	if strings.HasPrefix(l.name, "node") || l.name == "bun" || strings.HasPrefix(l.name, "expo") {
		if res, err := get("/_expo/open"); err == nil {
			expo := res.StatusCode == http.StatusOK && s.readExpo(res.Body)
			res.Body.Close()
			if expo {
				return s, true
			}
		}
	}
	// Terminal output is only a navigation hint after the user taps. Do
	// not issue requests to paths read from logs during automatic discovery.
	// Give a cold server-rendered page more time than the Expo metadata.
	client.Timeout = 3 * time.Second
	res, err := get("/")
	if err != nil {
		return s, false
	}
	defer res.Body.Close()
	ct, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if ct != "text/html" && ct != "application/xhtml+xml" {
		return s, false
	}
	switch res.StatusCode {
	case http.StatusMovedPermanently, http.StatusFound, http.StatusSeeOther,
		http.StatusTemporaryRedirect, http.StatusPermanentRedirect:
		// Some sites redirect / to their landing page. Only recognize a
		// root-relative redirect. Leave navigation to the user's WebView.
		location := res.Header.Get("Location")
		u, err := url.Parse(location)
		return s, err == nil && strings.HasPrefix(location, "/") &&
			!strings.HasPrefix(location, "//") && !strings.Contains(u.Path, "\\")
	default:
		return s, res.StatusCode >= 200 && res.StatusCode < 300
	}
}

// Only use explicit Expo CLI runtime metadata. Never launch arbitrary URL
// schemes advertised by a custom dev client or guessed from a terminal log.
func (s *Service) readExpo(body io.Reader) bool {
	var info struct {
		Available []string          `json:"availableRuntimes"`
		Platforms map[string]Launch `json:"platforms"`
	}
	if json.NewDecoder(io.LimitReader(body, 32768)).Decode(&info) != nil {
		return false
	}
	var runtimes []string
	for _, r := range info.Available {
		if r == "expo" || r == "custom" {
			runtimes = append(runtimes, r)
		}
	}
	if len(runtimes) == 0 {
		return false
	}
	platforms := map[string]Launch{}
	for _, k := range []string{"android", "ios"} {
		launch, ok := info.Platforms[k]
		if !ok {
			continue
		}
		u, err := url.Parse(launch.URL)
		if err != nil || u.User != nil || u.Scheme == "" {
			continue
		}
		if launch.Runtime == "custom" {
			// Keep the distinction for the UI, omit the custom deep link.
			platforms[k] = Launch{Runtime: "custom"}
			continue
		}
		if u.Hostname() == "" {
			continue
		}
		goLink := launch.Runtime == "expo" && (u.Scheme == "exp" || u.Scheme == "exps")
		picker := launch.Runtime == "" && u.Path == "/_expo/loading" && (u.Scheme == "http" || u.Scheme == "https")
		if goLink || picker {
			platforms[k] = launch
		}
	}
	if len(platforms) == 0 {
		return false
	}
	s.Kind, s.Path, s.Platforms, s.Runtimes = "expo", "/", platforms, runtimes
	return true
}

// Dial accepts only IDs from a recent discovery. Recheck ownership for each
// connection, including after Metro/Vite exits and another app reuses its port.
func (d *Discovery) Dial(ctx context.Context, id string) (net.Conn, error) {
	d.mu.RLock()
	var selected Service
	for _, s := range d.services {
		if s.ID == id {
			selected = s
			break
		}
	}
	d.mu.RUnlock()
	if selected.ID == "" {
		return nil, fmt.Errorf("unknown service")
	}
	l := selected.listener
	if l.fdPath != "" {
		if !l.stillOpen() {
			return nil, fmt.Errorf("service stopped")
		}
		conn, err := (&net.Dialer{Timeout: 2 * time.Second}).DialContext(ctx, "tcp", l.addr())
		if err == nil && !l.stillOpen() {
			conn.Close()
			return nil, fmt.Errorf("service changed")
		}
		return conn, err
	}
	live, err := listeners(ctx, map[int]owner{l.pid: l.owner})
	if err != nil {
		return nil, err
	}
	for _, current := range live {
		if current.id() == id {
			return (&net.Dialer{Timeout: 2 * time.Second}).DialContext(ctx, "tcp", l.addr())
		}
	}
	return nil, fmt.Errorf("service stopped")
}
