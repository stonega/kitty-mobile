package api

import (
	"context"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

func adbPath() string {
	if p, err := exec.LookPath("adb"); err == nil {
		return p
	}
	home, _ := os.UserHomeDir()
	for _, base := range []string{os.Getenv("ANDROID_HOME"), os.Getenv("ANDROID_SDK_ROOT"), filepath.Join(home, "Android", "Sdk"), filepath.Join(home, "Library", "Android", "sdk")} {
		if !filepath.IsAbs(base) {
			continue
		}
		if p, err := exec.LookPath(filepath.Join(base, "platform-tools", "adb")); err == nil {
			return p
		}
	}
	return ""
}

var pairingCode = regexp.MustCompile("^[0-9]{6}$")

type adbSessions struct {
	sync.Mutex
	active  map[net.Conn]struct{}
	closing bool
	done    sync.WaitGroup
}

// Shutdown doesn't wait for upgraded connections. Close only our transports
// and let each handler remove its exact serial from the desktop ADB server.
func (s *Server) CloseADB(ctx context.Context) {
	a := &s.adbSessions
	a.Lock()
	a.closing = true
	for c := range a.active {
		c.Close()
	}
	a.Unlock()
	done := make(chan struct{})
	go func() { a.done.Wait(); close(done) }()
	select {
	case <-done:
	case <-ctx.Done():
	}
}

func (a *adbSessions) register(c net.Conn) bool {
	a.Lock()
	defer a.Unlock()
	if a.closing || len(a.active) >= 4 {
		return false
	}
	if a.active == nil {
		a.active = make(map[net.Conn]struct{})
	}
	a.active[c] = struct{}{}
	a.done.Add(1)
	return true
}

func (a *adbSessions) remove(c net.Conn) {
	a.Lock()
	delete(a.active, c)
	a.Unlock()
	a.done.Done()
}

// The phone chooses its own local wireless-debugging service. The desktop
// accepts one local SDK client only. No shell, remote target or arbitrary adb args.
func (s *Server) handleADB(w http.ResponseWriter, r *http.Request) {
	bin := adbPath()
	if bin == "" {
		http.Error(w, "Android platform-tools required", 503)
		return
	}
	ws, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer ws.Close()
	if !s.adbSessions.register(ws.UnderlyingConn()) {
		ws.WriteJSON(map[string]string{"state": "unavailable"})
		return
	}
	defer s.adbSessions.remove(ws.UnderlyingConn())
	ws.SetReadLimit(512)
	ws.SetReadDeadline(time.Now().Add(8 * time.Second))
	var req struct {
		Mode string `json:"mode"`
		Code string `json:"code"`
	}
	if ws.ReadJSON(&req) != nil {
		return
	}
	pair := req.Mode == "pair"
	if (!pair && req.Mode != "connect") || (pair && !pairingCode.MatchString(req.Code)) {
		return
	}
	ln, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		return
	}
	defer ln.Close()
	address := ln.Addr().String()
	timeout := 20 * time.Second
	if pair {
		timeout = 45 * time.Second
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	result := make(chan string, 1)
	go func() {
		defer ln.Close()
		cmd := exec.CommandContext(ctx, bin, req.Mode, address)
		if pair {
			cmd.Stdin = strings.NewReader(req.Code + "\n")
		}
		cmd.WaitDelay = time.Second
		output, err := cmd.CombinedOutput()
		state := "rejected"
		if err == nil {
			if pair && strings.Contains(string(output), "Successfully paired") {
				state = "paired"
			}
			if !pair && strings.Contains(string(output), "connected to "+address) {
				check := exec.CommandContext(ctx, bin, "-s", address, "get-state")
				if b, e := check.Output(); e == nil && strings.TrimSpace(string(b)) == "device" {
					state = "connected"
				}
			}
		}
		result <- state
	}()
	ln.SetDeadline(time.Now().Add(12 * time.Second))
	c, err := ln.AcceptTCP()
	if err != nil {
		ws.WriteJSON(map[string]string{"state": "unavailable"})
		return
	}
	ln.Close()
	defer c.Close()
	if !pair {
		defer func() {
			cancel()
			clean, stop := context.WithTimeout(context.Background(), 3*time.Second)
			defer stop()
			_ = exec.CommandContext(clean, bin, "disconnect", address).Run()
		}()
	}
	if err := ws.WriteJSON(map[string]string{"state": "start", "address": address}); err != nil {
		return
	}
	s.pipe(ws, c, result)
}
