package dev

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func fixture(t *testing.T, handler http.HandlerFunc) (*httptest.Server, listener) {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	addr := srv.Listener.Addr().(*net.TCPAddr)
	return srv, listener{host: addr.IP.String(), port: addr.Port, pid: os.Getpid(), name: "node", owner: owner{"kitty", 9, "/src/demo"}}
}

func TestProcessAndAddressScope(t *testing.T) {
	a, b := owner{"kitty-a", 1, ""}, owner{"kitty-b", 3, ""}
	roots := map[int]owner{40: a, 42: b}
	ps := map[int]process{40: {1, "zsh"}, 41: {40, "npm"}, 42: {41, "zsh"}, 43: {42, "node"}, 44: {1, "node"}, 45: {45, "loop"}}
	m := windowProcesses(ps, roots)
	if len(m) != 4 || m[41] != a || m[43] != b {
		t.Fatalf("wrong descendants %v", m)
	}
	out := parseLsof("p43\nf3\ntIPv6\nn*:8081\nf4\ntIPv4\nn127.0.0.1:5173\nn192.168.0.1:8000\nn127.0.0.1:22\np44\nn*:4000\n", m)
	if len(out) != 2 || out[0].addr() != "[::1]:8081" || out[1].addr() != "127.0.0.1:5173" || out[1].owner != b {
		t.Fatalf("%#v", out)
	}
	h := hints("http://localhost:5173/docs/?token=x exp://[::1]:8081 http://127.0.0.1:3030//other http://outside:4000")
	if len(h) != 3 || h[5173] != "/docs/" || h[8081] != "/" || h[3030] != "/" {
		t.Fatal(h)
	}
}

func TestExpoRuntimeAndWebValidation(t *testing.T) {
	for _, tc := range []struct{ response, kind string }{
		{`{"availableRuntimes":["expo"],"platforms":{"android":{"runtime":"expo","url":"exp://localhost:8081"},"ios":{"url":"intent://phone"}}}`, "expo"},
		{`{"availableRuntimes":["expo","custom"],"platforms":{"android":{"url":"http://localhost:8081/_expo/loading"}}}`, "expo"},
		{`{"availableRuntimes":["expo"],"platforms":{"android":{"runtime":"expo","url":"https://other"}}}`, "web"},
		{"<html>SPA</html>", "web"},
	} {
		_, l := fixture(t, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/_expo/open" {
				fmt.Fprint(w, tc.response)
				return
			}
			fmt.Fprint(w, "<html>site</html>")
		})
		s, ok := probe(t.Context(), l, "/")
		if !ok || s.Kind != tc.kind || s.Project != "demo" || s.WindowID != 9 || len(s.ID) != 32 {
			t.Errorf("unexpected service %+v", s)
		}
		if _, ok := s.Platforms["ios"]; ok {
			t.Error("unexpected launch")
		}
	}
}

func TestWebRootRedirects(t *testing.T) {
	for _, tc := range []struct {
		location string
		want     bool
	}{
		{"/trade/perp", true},
		{"/en/login?next=%2F", true},
		{"//example.org/login", false},
		{"https://example.org/login", false},
		{"/\\example.org/login", false},
		{"", false},
	} {
		t.Run(tc.location, func(t *testing.T) {
			var hit atomic.Int32
			_, l := fixture(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/" {
					hit.Add(1)
				}
				w.Header().Set("Location", tc.location)
				w.Header().Set("Content-Type", "text/html")
				w.WriteHeader(http.StatusFound)
			})
			l.name = "nuxt"
			s, ok := probe(t.Context(), l, "/")
			if ok != tc.want || s.Path != "/" || hit.Load() != 0 {
				t.Fatalf("location %q, detected %t, path %q, extra requests %d", tc.location, ok, s.Path, hit.Load())
			}
		})
	}
}

func TestNoRedirectsAndNoUnrelatedRequests(t *testing.T) {
	var hit atomic.Int32
	_, l := fixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/private" {
			hit.Add(1)
		}
		w.Header().Set("Content-Type", "application/json")
		http.Redirect(w, r, "/private", 302)
	})
	if _, ok := probe(t.Context(), l, "/"); ok || hit.Load() != 0 {
		t.Fatal("followed a redirect or accepted a redirect without HTML")
	}
	l.name = "unknown"
	d := Discovery{}
	results, err := d.update(t.Context(), []listener{l}, func(owner) map[int]string { return map[int]string{l.port + 1: "/"} })
	if err != nil || len(results) > 0 {
		t.Fatal(results, err)
	}
	if _, err := d.Dial(t.Context(), l.addr()); err == nil {
		t.Fatal("accepted a caller-provided address")
	}
}

func TestLiveListenerOwnership(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("unsupported OS")
	}
	srv, l := fixture(t, func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "<html>hello</html>") })
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	ps, err := tree(ctx)
	if err != nil || ps[l.pid].name == "" {
		t.Fatal("missing test process", err)
	}
	all, err := listeners(ctx, map[int]owner{l.pid: l.owner})
	if err != nil {
		t.Fatal(err)
	}
	var selected []listener
	for _, v := range all {
		if v.port == l.port {
			selected = append(selected, v)
		}
	}
	d := Discovery{}
	list, err := d.update(ctx, selected, func(owner) map[int]string { return hints("http://localhost:" + strconv.Itoa(l.port)) })
	if err != nil || len(list) != 1 {
		t.Fatalf("missing listener: %v, %v", list, err)
	}
	c, err := d.Dial(ctx, list[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(c.RemoteAddr().String(), ":"+strconv.Itoa(l.port)) {
		t.Fatal(c.RemoteAddr())
	}
	c.Close()
	srv.Close()
	if _, err = d.Dial(ctx, list[0].ID); err == nil {
		t.Fatal("accepted a stale listener")
	}
	if runtime.GOOS == "linux" {
		other, err := net.Listen("tcp4", l.addr())
		if err != nil {
			t.Fatal(err)
		}
		defer other.Close()
		if _, err = d.Dial(ctx, list[0].ID); err == nil {
			t.Fatal("same PID and port reassigned to another socket")
		}
	}
	list, err = d.update(ctx, nil, nil)
	if len(list) != 0 || err != nil {
		t.Fatal("service survived removal")
	}
}

func TestAutomaticDiscoveryDoesNotRequestPrintedPathsOrRepeatSiteProbes(t *testing.T) {
	var count atomic.Int32
	_, l := fixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			t.Errorf("unexpected request to %s", r.URL.Path)
		}
		count.Add(1)
		fmt.Fprint(w, "<html>home</html>")
	})
	l.name = "python3"
	var d Discovery
	for i := 0; i < 2; i++ {
		sites, err := d.update(t.Context(), []listener{l}, func(owner) map[int]string { return map[int]string{l.port: "/docs/"} })
		if err != nil || len(sites) != 1 || sites[0].Path != "/docs/" {
			t.Fatal(sites, err)
		}
		sites[0].checked = time.Now().Add(-time.Hour)
	}
	if count.Load() != 1 {
		t.Fatal("repeated probe", count.Load())
	}
}
