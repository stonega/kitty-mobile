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
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"github.com/mdp/qrterminal/v3"
	"github.com/stonega/kitty-mobile/server/internal/api"
	"github.com/stonega/kitty-mobile/server/internal/preview"
	"github.com/stonega/kitty-mobile/server/internal/service"
	"golang.org/x/term"
)

var version = "0.13.0"

type pairingPayload struct {
	Version   int      `json:"v,omitempty"`
	DeviceID  string   `json:"device_id,omitempty"`
	Name      string   `json:"name,omitempty"`
	Endpoints []string `json:"endpoints,omitempty"`
	URL       string   `json:"url"`
	LocalURL  string   `json:"local_url,omitempty"`
	Token     string   `json:"token"`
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
	publicURL := flag.String("public-url", os.Getenv("KITTY_BRIDGE_PUBLIC_URL"), "Remote URL (e.g. https://kitty.example.com) for pairing QR code")
	enableTunnel := flag.Bool("tunnel", envBool("KITTY_BRIDGE_TUNNEL", false), "Start a Cloudflare Tunnel (auto-detects ~/.cloudflared/config.yml or uses trycloudflare.com quick tunnel)")
	enableTailscale := flag.Bool("tailscale", envBool("KITTY_BRIDGE_TAILSCALE", false), "Share a loopback bridge privately over HTTPS with Tailscale Serve")
	tunnelName := flag.String("tunnel-name", strings.TrimSpace(os.Getenv("KITTY_BRIDGE_TUNNEL_NAME")), "Start a named Cloudflare Tunnel (cloudflared tunnel run <name>)")
	quick := flag.Bool("quick", false, "Start a temporary public HTTPS tunnel without a Cloudflare account or domain")
	showQR := flag.Bool("qr", true, "Print pairing QR code on startup")
	showVersion := flag.Bool("version", false, "Print version and exit")
	printToken := flag.Bool("print-token", false, "Print the current auth token and exit")
	doRotateToken := flag.Bool("rotate-token", false, "Generate and persist a new auth token, print it, and exit")
	installService := flag.Bool("install-service", false, "Install and enable kitty-bridge as a user autostart service (systemd/launchd) and exit")
	serviceStatus := flag.Bool("service-status", false, "Show kitty-bridge user autostart service status and exit")
	maintenance, parseErr := parseMaintenance(flag.CommandLine, os.Args[1:])
	if parseErr != nil {
		log.Fatal(parseErr)
	}
	setup := maintenance.action == setupCommand
	if setup && maintenance.dryRun {
		fmt.Println(setupReport(preview.UsesChinese(), *socketGlob))
		return
	}
	if !setup && maintenance.action != "" {
		if err := maintenance.run(preview.UsesChinese()); err != nil {
			log.Fatal(err)
		}
		return
	}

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
		if *quick {
			log.Fatal("-quick is temporary. Start it in the foreground to scan the new QR.")
		}
		cfg := service.Config{}
		flag.Visit(func(f *flag.Flag) {
			if f.Name == "preview-policy" {
				cfg.PreviewPolicy = *previewPolicy
			}
		})
		if *enableTailscale {
			port, err := tailscalePort(*addr, *enableTunnel, *tunnelName, *publicURL)
			if err != nil {
				log.Fatal(err)
			}
			if port == 0 {
				log.Fatal("choose a fixed port for the Tailscale service")
			}
			cfg.TailscalePort = port
		}
		out, err := service.Install(cfg)
		if err != nil {
			log.Fatalf("failed to install service: %v", err)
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

	ctx, stopSignals := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	defer stopSignals()

	addrExplicit := strings.TrimSpace(os.Getenv("KITTY_BRIDGE_ADDR")) != ""
	networkExplicit := false
	flag.Visit(func(f *flag.Flag) {
		switch f.Name {
		case "addr":
			addrExplicit = true
			networkExplicit = true
		case "quick", "tailscale", "tunnel", "tunnel-name", "public-url":
			networkExplicit = true
		}
	})
	cfg := bridgeOptions{
		api: api.Config{
			PreviewRoots:  previewRoots,
			PreviewAccess: preview.AccessConfig{Policy: policy, Confirm: confirmPreview},
			Token:         *token, SocketGlob: *socketGlob, Version: version,
		},
		addr:      resolveListenAddr(*addr, addrExplicit, *enableTunnel, *tunnelName),
		tailscale: *enableTailscale, cloudflare: *enableTunnel, quick: *quick,
		tunnelName: *tunnelName, publicURL: *publicURL,
	}
	if cfg.quick && !addrExplicit {
		cfg.addr = "127.0.0.1:0"
	}
	interactive := term.IsTerminal(int(os.Stdin.Fd())) && term.IsTerminal(int(os.Stdout.Fd())) &&
		term.IsTerminal(int(os.Stderr.Fd())) && os.Getenv("TERM") != "dumb"
	configured := networkExplicit || addrExplicit || cfg.tailscale || cfg.cloudflare || cfg.quick || cfg.tunnelName != "" || cfg.publicURL != ""
	if setup && !interactive {
		log.Fatal("run kitty-bridge setup in an interactive terminal, or use setup --dry-run")
	}
	if setup || (interactive && *showQR && !configured) {
		model, err := runTUI(ctx, cfg.api, displayVersion, setup)
		if err != nil {
			log.Fatal(err)
		}
		if model != nil && model.maintenance.action != "" {
			// Restore Ctrl+C before asking for confirmation.
			stopSignals()
			if err := model.maintenance.run(model.zh); err != nil {
				log.Fatal(err)
			}
		}
		return
	}
	err := runBridge(ctx, cfg, os.Stderr, func(info bridgeInfo) {
		if !*showQR {
			return
		}
		if info.pair.URL == "" {
			log.Print("No phone pairing address. Run kitty-bridge interactively to choose a connection or use -quick for temporary public HTTPS.")
			return
		}
		pair := info.pair
		payload, _ := json.Marshal(pair)
		if pair.LocalURL != "" && pair.LocalURL != pair.URL {
			fmt.Printf("\nScan this QR code in Kitty Mobile app (%s | LAN: %s):\n\n", pair.URL, pair.LocalURL)
		} else {
			fmt.Printf("\nScan this QR code in Kitty Mobile app (%s):\n\n", pair.URL)
		}
		qrterminal.GenerateHalfBlock(string(payload), qrterminal.L, os.Stdout)
		fmt.Println("This QR code contains your access token. Keep it private.")
	})
	if err != nil && ctx.Err() == nil {
		log.Fatal(err)
	}
}

func tailscalePort(addr string, enableTunnel bool, tunnelName, publicURL string) (uint16, error) {
	if enableTunnel || strings.TrimSpace(tunnelName) != "" || strings.TrimSpace(publicURL) != "" {
		return 0, errors.New("-tailscale cannot be combined with -tunnel, -tunnel-name or -public-url (check KITTY_BRIDGE_* settings)")
	}
	ap, err := netip.ParseAddrPort(addr)
	if err != nil || ap.Addr().String() != "127.0.0.1" {
		return 0, errors.New("-tailscale requires -addr 127.0.0.1:PORT (check KITTY_BRIDGE_ADDR)")
	}
	return ap.Port(), nil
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

func existingToken(explicit string) string {
	if strings.TrimSpace(explicit) != "" {
		return strings.TrimSpace(explicit)
	}
	tokenPath, err := tokenFilePath()
	if err != nil {
		return ""
	}
	b, err := os.ReadFile(tokenPath)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func loadOrCreateToken(explicit string) (string, error) {
	if token := existingToken(explicit); token != "" {
		return token, nil
	}
	tokenPath, err := tokenFilePath()
	if err != nil {
		return generateToken()
	}
	t, err := generateToken()
	if err != nil {
		return "", err
	}
	if err := createOnce(tokenPath, []byte(t+"\n")); err == nil {
		if persisted := existingToken(""); persisted != "" {
			return persisted, nil
		}
	}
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
