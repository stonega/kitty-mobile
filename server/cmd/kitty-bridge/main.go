package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/mdp/qrterminal/v3"
	"github.com/stonega/kitty-mobile/server/internal/api"
	"github.com/stonega/kitty-mobile/server/internal/kitty"
)

var version = "0.4.0"

func main() {
	addr := flag.String("addr", envOr("KITTY_BRIDGE_ADDR", "127.0.0.1:8787"), "HTTP listen address")
	token := flag.String("token", os.Getenv("KITTY_BRIDGE_TOKEN"), "Bearer auth token (persisted in ~/.config/kitty-mobile/token if omitted)")
	socketGlob := flag.String("socket-glob", envOr("KITTY_SOCKET_GLOB", "/tmp/kitty-*"), "Glob pattern for Kitty Unix sockets")
	publicURL := flag.String("public-url", os.Getenv("KITTY_BRIDGE_PUBLIC_URL"), "Public URL (e.g. https://kitty.example.com) for pairing QR code")
	showQR := flag.Bool("qr", true, "Print pairing QR code on startup")
	showVersion := flag.Bool("version", false, "Print version and exit")
	printToken := flag.Bool("print-token", false, "Print the current auth token and exit")
	doRotateToken := flag.Bool("rotate-token", false, "Generate and persist a new auth token, print it, and exit")
	flag.Parse()

	if *showVersion {
		fmt.Printf("kitty-bridge v%s\n", version)
		return
	}

	if *doRotateToken {
		newToken, err := rotateToken()
		if err != nil {
			log.Fatalf("failed to rotate auth token: %v", err)
		}
		fmt.Println(newToken)
		return
	}

	if *printToken {
		resolvedToken, err := loadOrCreateToken(*token)
		if err != nil {
			log.Fatalf("failed to load auth token: %v", err)
		}
		fmt.Println(resolvedToken)
		return
	}

	resolvedToken, err := loadOrCreateToken(*token)
	if err != nil {
		log.Fatalf("failed to initialize auth token: %v", err)
	}

	srv := api.NewServer(api.Config{
		Token:      resolvedToken,
		SocketGlob: *socketGlob,
		Version:    version,
	})

	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           srv,
		ReadHeaderTimeout: 10 * time.Second,
	}

	// Print startup info & discovered sockets
	sockets, _ := kitty.DiscoverSockets(*socketGlob)
	log.Printf("kitty-bridge v%s listening on http://%s", version, *addr)
	log.Printf("discovered %d kitty socket(s) matching %s", len(sockets), *socketGlob)
	for _, s := range sockets {
		log.Printf("  - %s", s)
	}
	log.Printf("auth token: %s", resolvedToken)

	if *showQR {
		pairURL := strings.TrimRight(*publicURL, "/")
		if pairURL == "" {
			pairURL = guessLocalURL(*addr)
		}
		payload, _ := json.Marshal(map[string]string{
			"url":   pairURL,
			"token": resolvedToken,
		})
		fmt.Printf("\nScan this QR code in Kitty Mobile app (%s):\n\n", pairURL)
		qrterminal.GenerateHalfBlock(string(payload), qrterminal.L, os.Stdout)
		fmt.Println()
	}

	errCh := make(chan error, 1)
	go func() {
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	select {
	case err := <-errCh:
		if err != nil {
			log.Fatalf("server error: %v", err)
		}
	case sig := <-sigCh:
		log.Printf("received %s, shutting down...", sig)
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(ctx)
	}
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func tokenFilePath() (string, error) {
	cfgDir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(cfgDir, "kitty-mobile", "token"), nil
}

func saveToken(tokenPath, t string) error {
	if err := os.MkdirAll(filepath.Dir(tokenPath), 0o700); err != nil {
		return err
	}
	return os.WriteFile(tokenPath, []byte(t+"\n"), 0o600)
}

func rotateToken() (string, error) {
	t, err := generateToken()
	if err != nil {
		return "", err
	}
	tokenPath, err := tokenFilePath()
	if err != nil {
		return "", fmt.Errorf("resolve config dir: %w", err)
	}
	if err := saveToken(tokenPath, t); err != nil {
		return "", fmt.Errorf("write token file %s: %w", tokenPath, err)
	}
	return t, nil
}

func loadOrCreateToken(explicit string) (string, error) {
	if strings.TrimSpace(explicit) != "" {
		return strings.TrimSpace(explicit), nil
	}
	tokenPath, err := tokenFilePath()
	if err != nil {
		return generateToken()
	}
	if b, err := os.ReadFile(tokenPath); err == nil {
		if t := strings.TrimSpace(string(b)); t != "" {
			return t, nil
		}
	}
	t, err := generateToken()
	if err != nil {
		return "", err
	}
	_ = saveToken(tokenPath, t)
	return t, nil
}

func generateToken() (string, error) {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func guessLocalURL(addr string) string {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return "http://" + addr
	}
	if host == "" || host == "0.0.0.0" || host == "127.0.0.1" || host == "::" {
		if ip := getOutboundIP(); ip != "" {
			return fmt.Sprintf("http://%s:%s", ip, port)
		}
	}
	return fmt.Sprintf("http://%s:%s", host, port)
}

func getOutboundIP() string {
	conn, err := net.Dial("udp", "1.1.1.1:80")
	if err != nil {
		return ""
	}
	defer conn.Close()
	if addr, ok := conn.LocalAddr().(*net.UDPAddr); ok {
		return addr.IP.String()
	}
	return ""
}
