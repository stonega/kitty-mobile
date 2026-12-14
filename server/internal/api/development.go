package api

import (
	"context"
	"crypto/subtle"
	"errors"
	"io"
	"net"
	"net/http"
	"time"

	"github.com/gorilla/websocket"
)

// The preview page never handles the bridge credential. Only native clients
// authenticate these endpoints, and credentials in a URL are not accepted.
func (s *Server) devAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Del("Access-Control-Allow-Origin")
		if s.cfg.Token == "" || r.Header.Get("Origin") != "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+s.cfg.Token)) != 1 {
			writeJSON(w, 401, map[string]string{"error": "unauthorized"})
			return
		}
		next(w, r)
	}
}

func (s *Server) handleDevServices(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	services, err := s.development.List(ctx)
	if err != nil {
		writeJSON(w, 503, map[string]string{"error": "discovery unavailable"})
		return
	}
	writeJSON(w, 200, map[string]any{"services": services, "adb": adbPath() != ""})
}

func (s *Server) handlePreview(w http.ResponseWriter, r *http.Request) {
	if !websocket.IsWebSocketUpgrade(r) {
		http.Error(w, "WebSocket required", 400)
		return
	}
	select {
	case s.devStreams <- struct{}{}:
		defer func() { <-s.devStreams }()
	default:
		http.Error(w, "too many streams", 429)
		return
	}
	upstream, err := s.development.Dial(r.Context(), r.URL.Query().Get("id"))
	if err != nil {
		http.Error(w, "preview unavailable", 404)
		return
	}
	defer upstream.Close()
	ws, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer ws.Close()
	defer context.AfterFunc(r.Context(), func() { _ = ws.Close() })()
	s.pipe(ws, upstream, nil)
}

// One authenticated websocket per connection preserves HTTP streaming, request
// bodies and WebSocket upgrades without ever forwarding bridge headers.
func (s *Server) pipe(ws *websocket.Conn, c net.Conn, result <-chan string) {
	ws.SetReadLimit(256 << 10)
	ws.SetReadDeadline(time.Now().Add(s.cfg.PongWait))
	ws.SetPongHandler(func(string) error { return ws.SetReadDeadline(time.Now().Add(s.cfg.PongWait)) })
	done := make(chan struct{})
	go func() {
		defer close(done)
		defer c.Close()
		for {
			kind, msg, err := ws.NextReader()
			if err != nil || kind != websocket.BinaryMessage {
				return
			}
			c.SetWriteDeadline(time.Now().Add(s.cfg.PongWait))
			if _, err = io.Copy(c, msg); err != nil {
				return
			}
		}
	}()
	type packet struct {
		data []byte
		err  error
	}
	packets := make(chan packet)
	stop := make(chan struct{})
	go func() {
		for {
			buf := make([]byte, 32<<10)
			n, err := c.Read(buf)
			select {
			case packets <- packet{buf[:n], err}:
			case <-stop:
				return
			}
			if err != nil {
				return
			}
		}
	}()
	defer func() { close(stop); c.Close(); ws.Close(); <-done }()
	ticker := time.NewTicker(s.cfg.PingInterval)
	defer ticker.Stop()
	for {
		select {
		case <-done:
			return
		case <-ticker.C:
			if ws.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)) != nil {
				return
			}
		case state := <-result:
			result = nil
			ws.SetWriteDeadline(time.Now().Add(5 * time.Second))
			if ws.WriteJSON(map[string]string{"state": state}) != nil || state != "connected" || packets == nil {
				return
			}
		case part := <-packets:
			if len(part.data) > 0 {
				ws.SetWriteDeadline(time.Now().Add(s.cfg.PongWait))
				if ws.WriteMessage(websocket.BinaryMessage, part.data) != nil {
					return
				}
			}
			if part.err != nil {
				if result != nil {
					packets = nil
					continue
				}
				if errors.Is(part.err, io.EOF) {
					ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""), time.Now().Add(time.Second))
				}
				return
			}
		}
	}
}
