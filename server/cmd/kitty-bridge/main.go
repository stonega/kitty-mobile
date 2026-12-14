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
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/mdp/qrterminal/v3"
	"github.com/stonega/kitty-mobile/server/internal/api"
	"github.com/stonega/kitty-mobile/server/internal/kitty"
	"github.com/stonega/kitty-mobile/server/internal/preview"
	"github.com/stonega/kitty-mobile/server/internal/service"
	"github.com/stonega/kitty-mobile/server/internal/tunnel"
)

var version = "0.13.0"

type pairingPayload struct {
	URL      string `json:"url"`
	LocalURL string `json:"local_url,omitempty"`
	Token    string `json:"token"`
}

func main() {
	if len(os.Args) == 3 && os.Args[1] == approvalFlag {
		runApproval(os.Args[2])
		return
	}
	previewPolicy := flag.String("preview-policy", envOr("KITTY_PREVIEW_POLICY", "ask"), "Read-only previews: manual (roots only), ask (desktop approval), auto (Kitty working directory, ask elsewhere)")
	previewRoots := filepath.SplitList(os.Getenv("KITTY_PREVIEW_ROOTS"))
	flag.Func("preview-root", "Allow read-only file previews below this directory (repeatable)", func(value string) error {
		if value == "" {
			return errors.New("empty preview root")
		}
		previewRoots = append(previewRoots, value)
		return nil
	})
	addr := flag.String("addr", envOr("KITTY_BRIDGE_ADDR", "127.0.0.1:8787"), "HTTP listen address")
	token := flag.String("token", os.Getenv("KITTY_BRIDGE_TOKEN"), "Bearer auth token (persisted in ~/.config/kitty-mobile/token if omitted)")
	socketGlob := flag.String("socket-glob", envOr("KITTY_SOCKET_GLOB", "/tmp/kitty-*"), "Glob pattern for Kitty Unix sockets")
	publicURL := flag.String("public-url", os.Getenv("KITTY_BRIDGE_PUBLIC_URL"), "Public URL (e.g. https://kitty.example.com) for pairing QR code")
	enableTunnel := flag.Bool("tunnel", envBool("KITTY_BRIDGE_TUNNEL", false), "Start a Cloudflare Tunnel (auto-detects ~/.cloudflared/config.yml or uses trycloudflare.com quick tunnel)")
	tunnelName := flag.String("tunnel-name", strings.TrimSpace(os.Getenv("KITTY_BRIDGE_TUNNEL_NAME")), "Start a named Cloudflare Tunnel (cloudflared tunnel run <name>)")
	showQR := flag.Bool("qr", true, "Print pairing QR code on startup")
	showVersion := flag.Bool("version", false, "Print version and exit")
	printToken := flag.Bool("print-token", false, "Print the current auth token and exit")
	doRotateToken := flag.Bool("rotate-token", false, "Generate and persist a new auth token, print it, and exit")
	installService := flag.Bool("install-service", false, "Install and enable kitty-bridge as a user autostart service (systemd/launchd) and exit")
	uninstallService := flag.Bool("uninstall-service", false, "Disable and remove the kitty-bridge user autostart service and exit")
	serviceStatus := flag.Bool("service-status", false, "Show kitty-bridge user autostart service status and exit")
	flag.Parse()

	displayVersion := "v" + strings.TrimPrefix(version, "v")
	if *showVersion {
		fmt.Printf("kitty-bridge %s\n", displayVersion)
		return
	}

	policy := preview.Policy(*previewPolicy)
	if policy != preview.Manual && policy != preview.Ask && policy != preview.Auto {
		log.Fatal("-preview-policy must be manual, ask or auto")
	}
	if *installService {
		cfg := service.Config{}
		flag.Visit(func(f *flag.Flag) {
			if f.Name == "preview-policy" {
				cfg.PreviewPolicy = *previewPolicy
			}
		})
		out, err := service.Install(cfg)
		if err != nil {
			log.Fatalf("failed to install service: %v", err)
		}
		fmt.Println(out)
		return
	}

	if *uninstallService {
		out, err := service.Uninstall(service.Config{})
		if err != nil {
			log.Fatalf("failed to uninstall service: %v", err)
		}
		fmt.Println(out)
		return
	}

	if *serviceStatus {
		out, err := service.Status(service.Config{})
		if err != nil {
			log.Fatalf("failed to check service status: %v", err)
		}
		fmt.Println(out)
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

	addrExplicit := strings.TrimSpace(os.Getenv("KITTY_BRIDGE_ADDR")) != ""
	flag.Visit(func(f *flag.Flag) {
		if f.Name == "addr" {
			addrExplicit = true
		}
	})
	listenAddr := resolveListenAddr(*addr, addrExplicit, *enableTunnel, *tunnelName)

	resolvedToken, err := loadOrCreateToken(*token)
	if err != nil {
		log.Fatalf("failed to initialize auth token: %v", err)
	}

	access := preview.AccessConfig{Policy: policy, Confirm: confirmPreview}
	if p, err := tokenFilePath(); err == nil {
		access.GrantFile = preview.GrantFile(filepath.Dir(p), resolvedToken)
	}
	srv := api.NewServer(api.Config{
		PreviewRoots:  previewRoots,
		PreviewAccess: access,
		Token:         resolvedToken,
		SocketGlob:    *socketGlob,
		Version:       version,
	})

	httpServer := &http.Server{
		Addr:              listenAddr,
		Handler:           srv,
		ReadHeaderTimeout: 10 * time.Second,
	}

	ln, err := net.Listen("tcp", listenAddr)
	if err != nil {
		log.Fatalf("failed to listen on %s: %v", listenAddr, err)
	}
	listenAddr = ln.Addr().String()

	// Print startup info & discovered sockets
	sockets, _ := kitty.DiscoverSockets(*socketGlob)
	log.Printf("kitty-bridge %s listening on http://%s", displayVersion, listenAddr)
	log.Printf("discovered %d kitty socket(s) matching %s", len(sockets), *socketGlob)
	if len(sockets) == 0 {
		log.Print("No Kitty sessions yet. Check allow_remote_control and listen_on in kitty.conf, then open a new Kitty process and refresh the app.")
	}
	for _, s := range sockets {
		log.Printf("  - %s", s)
	}

	errCh := make(chan error, 1)
	go func() {
		if err := httpServer.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	ctx, stopSignals := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stopSignals()

	var activeTunnel *tunnel.Tunnel
	trimmedTunnelName, resolvedPublicURL, autoDetectedTunnel := resolveTunnelConfig(
		*enableTunnel,
		*tunnelName,
		*publicURL,
		tunnel.DetectCloudflaredConfig,
	)
	if autoDetectedTunnel {
		log.Printf("detected configured cloudflare named tunnel %q (%s) from ~/.cloudflared/config.yml", trimmedTunnelName, resolvedPublicURL)
	}
	if trimmedTunnelName != "" {
		log.Printf("starting cloudflare named tunnel %q...", trimmedTunnelName)
		t, err := tunnel.StartNamedTunnel(ctx, trimmedTunnelName)
		if err != nil {
			shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			_ = httpServer.Shutdown(shutdownCtx)
			cancel()
			log.Fatalf("failed to start named tunnel %q: %v", trimmedTunnelName, err)
		}
		activeTunnel = t
		log.Printf("cloudflare named tunnel %q started", trimmedTunnelName)
	} else if *enableTunnel {
		_, localPort, _ := net.SplitHostPort(listenAddr)
		log.Printf("starting cloudflare quick tunnel for http://127.0.0.1:%s...", localPort)
		t, err := tunnel.StartQuickTunnel(ctx, localPort)
		if err != nil {
			shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			_ = httpServer.Shutdown(shutdownCtx)
			cancel()
			log.Fatalf("failed to start cloudflare quick tunnel: %v", err)
		}
		activeTunnel = t
		log.Printf("cloudflare quick tunnel live: %s", activeTunnel.URL)
		if resolvedPublicURL == "" {
			resolvedPublicURL = activeTunnel.URL
		}
	}
	defer func() {
		if activeTunnel != nil {
			_ = activeTunnel.Stop()
		}
	}()

	host, port, _ := net.SplitHostPort(listenAddr)
	if *showQR && isLoopbackHost(host) && resolvedPublicURL == "" {
		log.Printf("Local access only. For phone pairing, restart with -addr 0.0.0.0:%s on a trusted LAN or provide -public-url for an existing tunnel.", port)
	} else if *showQR {
		pair := buildPairingPayload(listenAddr, resolvedPublicURL, resolvedToken, getOutboundIP)
		payload, _ := json.Marshal(pair)
		if pair.LocalURL != "" && pair.LocalURL != pair.URL {
			fmt.Printf("\nScan this QR code in Kitty Mobile app (%s | LAN: %s):\n\n", pair.URL, pair.LocalURL)
		} else {
			fmt.Printf("\nScan this QR code in Kitty Mobile app (%s):\n\n", pair.URL)
		}
		qrterminal.GenerateHalfBlock(string(payload), qrterminal.L, os.Stdout)
		fmt.Println("This QR code contains your access token. Keep it private.")
	}

	select {
	case err := <-errCh:
		if activeTunnel != nil {
			_ = activeTunnel.Stop()
		}
		if err != nil {
			log.Fatalf("server error: %v", err)
		}
	case <-ctx.Done():
		log.Printf("received shutdown signal, shutting down...")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		srv.CloseADB(shutdownCtx)
		if activeTunnel != nil {
			log.Printf("stopping cloudflare tunnel...")
			_ = activeTunnel.Stop()
		}
		_ = httpServer.Shutdown(shutdownCtx)
	}
}

func resolveListenAddr(addr string, addrExplicit bool, enableTunnel bool, tunnelName string) string {
	if !addrExplicit && (enableTunnel || strings.TrimSpace(tunnelName) != "") {
		return "0.0.0.0:8787"
	}
	return addr
}

func resolveTunnelConfig(
	enableTunnel bool,
	tunnelName string,
	publicURL string,
	detectFn func(string) (string, string, bool),
) (resolvedTunnelName string, resolvedPublicURL string, autoDetected bool) {
	resolvedPublicURL = strings.TrimRight(strings.TrimSpace(publicURL), "/")
	resolvedTunnelName = strings.TrimSpace(tunnelName)
	if resolvedTunnelName != "" || !enableTunnel || detectFn == nil {
		return resolvedTunnelName, resolvedPublicURL, false
	}
	ref, host, ok := detectFn("~/.cloudflared/config.yml")
	ref = strings.TrimSpace(ref)
	host = strings.TrimRight(strings.TrimSpace(host), "/")
	if !ok || ref == "" {
		return "", resolvedPublicURL, false
	}
	resolvedTunnelName = ref
	if resolvedPublicURL == "" && host != "" {
		if !strings.HasPrefix(host, "http://") && !strings.HasPrefix(host, "https://") {
			host = "https://" + host
		}
		resolvedPublicURL = host
	}
	return resolvedTunnelName, resolvedPublicURL, true
}

func buildPairingPayload(listenAddr, publicURL, token string, outboundIPFn func() string) pairingPayload {
	pub := strings.TrimRight(strings.TrimSpace(publicURL), "/")
	lanURL := deriveLANURL(listenAddr, outboundIPFn)

	primaryURL := pub
	if primaryURL == "" {
		if lanURL != "" {
			primaryURL = lanURL
		} else {
			primaryURL = guessLocalURLWithIP(listenAddr, outboundIPFn)
		}
	}

	return pairingPayload{
		URL:      primaryURL,
		LocalURL: lanURL,
		Token:    token,
	}
}

func deriveLANURL(addr string, outboundIPFn func() string) string {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return ""
	}
	if isLoopbackHost(host) {
		return ""
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		if outboundIPFn != nil {
			if ip := strings.TrimSpace(outboundIPFn()); ip != "" {
				return fmt.Sprintf("http://%s:%s", ip, port)
			}
		}
		return ""
	}
	return fmt.Sprintf("http://%s:%s", host, port)
}

func isLoopbackHost(host string) bool {
	h := strings.TrimSpace(strings.ToLower(host))
	if h == "localhost" {
		return true
	}
	if ip := net.ParseIP(h); ip != nil && ip.IsLoopback() {
		return true
	}
	return false
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envBool(key string, fallback bool) bool {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	if b, err := strconv.ParseBool(v); err == nil {
		return b
	}
	switch strings.ToLower(v) {
	case "yes", "on":
		return true
	case "no", "off":
		return false
	default:
		return fallback
	}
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
	return guessLocalURLWithIP(addr, getOutboundIP)
}

func guessLocalURLWithIP(addr string, outboundIPFn func() string) string {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return "http://" + addr
	}
	if host == "" || host == "0.0.0.0" || host == "127.0.0.1" || host == "::" {
		if outboundIPFn != nil {
			if ip := strings.TrimSpace(outboundIPFn()); ip != "" {
				return fmt.Sprintf("http://%s:%s", ip, port)
			}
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
