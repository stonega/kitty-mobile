package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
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

	"github.com/stonega/kitty-mobile/server/internal/api"
	"github.com/stonega/kitty-mobile/server/internal/backend"
	"github.com/stonega/kitty-mobile/server/internal/ghostty"
	"github.com/stonega/kitty-mobile/server/internal/kitty"
	"github.com/stonega/kitty-mobile/server/internal/service"
	"github.com/stonega/kitty-mobile/server/internal/tmux"
	"golang.org/x/term"
)

func buildBackend(mode, socketGlob string) (backend.Backend, error) {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "", "auto":
		return backend.NewMulti(kitty.NewBackend(socketGlob), ghostty.NewBackend(), tmux.NewBackend()), nil
	case "kitty":
		return backend.NewMulti(kitty.NewBackend(socketGlob)), nil
	case "ghostty":
		return backend.NewMulti(ghostty.NewBackend()), nil
	case "tmux":
		return backend.NewMulti(tmux.NewBackend()), nil
	default:
		return nil, fmt.Errorf("-backend must be auto, kitty, ghostty, or tmux (got %q)", mode)
	}
}

var version = "0.23.2"

type pairingPayload struct {
	Version         int      `json:"v,omitempty"`
	DeviceID        string   `json:"device_id,omitempty"`
	Name            string   `json:"name,omitempty"`
	Endpoints       []string `json:"endpoints,omitempty"`
	CloudflareNamed []string `json:"cloudflare_named,omitempty"`
	URL             string   `json:"url"`
	LocalURL        string   `json:"local_url,omitempty"`
	Token           string   `json:"token"`
}

func main() {
	// Fast path for `kitty-bridge wrap`: skip flag parsing, config checks, and
	// update prompts so Ghostty shell startup latency stays minimal.
	if len(os.Args) > 1 && os.Args[1] == "wrap" {
		os.Exit(ghostty.RunWrap(os.Args[2:]))
	}

	previewPolicy := flag.String("preview-policy", envOr("KITTY_PREVIEW_POLICY", "auto"), "Read-only previews: auto (default) or manual (requires -preview-root)")
	var rootFlags []string
	flag.Func("preview-root", "Limit read-only previews to this directory (repeatable)", func(value string) error {
		if value == "" {
			return errors.New("empty preview root")
		}
		// A service can have a different working directory from the installer.
		if !strings.HasPrefix(value, "~/") {
			abs, err := filepath.Abs(value)
			if err != nil {
				return err
			}
			value = abs
		}
		rootFlags = append(rootFlags, value)
		return nil
	})
	addr := flag.String("addr", envOr("KITTY_BRIDGE_ADDR", "127.0.0.1:8787"), "HTTP listen address")
	token := flag.String("token", os.Getenv("KITTY_BRIDGE_TOKEN"), "Bearer auth token (persisted in ~/.config/kitty-mobile/token if omitted)")
	socketGlob := flag.String("socket-glob", envOr("KITTY_SOCKET_GLOB", "/tmp/kitty-*"), "Glob pattern for Kitty Unix sockets")
	backendMode := flag.String("backend", envOr("KITTY_BRIDGE_BACKEND", "auto"), "Terminal backend: auto (default, Kitty + Ghostty + tmux), kitty, ghostty, or tmux")
	ghosttyIntegration := flag.String("ghostty-integration", "", "Installer action for the managed Ghostty command: upgrade or remove")
	publicURL := flag.String("public-url", os.Getenv("KITTY_BRIDGE_PUBLIC_URL"), "Remote URL (e.g. https://kitty.example.com) for pairing QR code")
	enableTunnel := flag.Bool("tunnel", envBool("KITTY_BRIDGE_TUNNEL", false), "Start a Cloudflare Tunnel (auto-detects ~/.cloudflared/config.yml or uses trycloudflare.com quick tunnel)")
	enableTailscale := flag.Bool("tailscale", envBool("KITTY_BRIDGE_TAILSCALE", false), "Share a loopback bridge privately over HTTPS with Tailscale Serve")
	tunnelName := flag.String("tunnel-name", strings.TrimSpace(os.Getenv("KITTY_BRIDGE_TUNNEL_NAME")), "Start a named Cloudflare Tunnel (cloudflared tunnel run <name>)")
	quick := flag.Bool("quick", false, "Start a temporary public HTTPS tunnel without a Cloudflare account or domain")
	showQR := flag.Bool("qr", true, "Print pairing QR code on startup")
	useSaved := flag.Bool("saved", false, "Supervise saved setup connections in the foreground (used by autostart service)")
	showVersion := flag.Bool("version", false, "Print version and exit")
	noUpdateCheck := flag.Bool("no-update-check", false, "Skip checking for a newer kitty-bridge release")
	printToken := flag.Bool("print-token", false, "Print the current auth token and exit")
	doRotateToken := flag.Bool("rotate-token", false, "Generate and persist a new auth token, print it, and exit")
	installService := flag.Bool("install-service", false, "Install and enable kitty-bridge as a user autostart service (systemd/launchd) and exit")
	serviceStatus := flag.Bool("service-status", false, "Show kitty-bridge user autostart service status and exit")
	args := os.Args[1:]
	worker := len(args) == 1 && args[0] == setupWorker
	if worker {
		args = nil
	}
	maintenance, parseErr := parseMaintenance(flag.CommandLine, args)
	if parseErr != nil {
		log.Fatal(parseErr)
	}
	command := maintenance.action
	if command == setupCommand && maintenance.dryRun {
		fmt.Println(setupReportForBackend(usesChinese(), *socketGlob, *backendMode))
		return
	}
	switch command {
	case startCommand, restartCommand, stopCommand:
		if err := controlBridge(command, existingToken(*token), os.Stdout, usesChinese()); err != nil {
			log.Fatal(err)
		}
		return
	case "", setupCommand:
	default:
		if err := maintenance.run(usesChinese()); err != nil {
			log.Fatal(err)
		}
		return
	}

	displayVersion := "v" + strings.TrimPrefix(version, "v")
	if *showVersion {
		fmt.Printf("kitty-bridge %s\n", displayVersion)
		return
	}
	if *ghosttyIntegration != "" {
		bin := currentBridgeBinary()
		switch *ghosttyIntegration {
		case "upgrade":
			checkGhosttyUpgrade(bin, version, *backendMode, true, os.Stderr, usesChinese())
		case "remove":
			if err := ghostty.RemoveUpgradeConfig(bin); err != nil {
				log.Fatal(err)
			}
		default:
			log.Fatal("expected -ghostty-integration=upgrade or remove")
		}
		return
	}

	previewRoots := rootFlags
	if roots := os.Getenv("KITTY_PREVIEW_ROOTS"); roots != "" {
		previewRoots = append(filepath.SplitList(roots), rootFlags...)
	}
	switch *previewPolicy {
	case "auto":
	case "ask": // Older installed services may still pass this flag.
		log.Print("Preview approval has been removed. Use -preview-root to limit previews to specific directories.")
	case "manual":
		if previewRoots == nil {
			previewRoots = []string{}
		}
	default:
		log.Fatal("-preview-policy must be auto or manual")
	}
	if *installService {
		if *quick {
			log.Fatal("-quick is temporary. Start it in the foreground to scan the new QR.")
		}
		cfg := service.Config{PreviewRoots: rootFlags}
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
		} else if saved, err := savedConnections(existingToken(*token)); err == nil && len(saved) > 0 {
			cfg.UseSavedSetup = true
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
		newToken, err := rotateAuthToken()
		if err != nil {
			log.Fatal(err)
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
	prov, err := buildBackend(*backendMode, *socketGlob)
	if err != nil {
		log.Fatal(err)
	}
	cfg := bridgeOptions{
		api: api.Config{
			PreviewRoots: previewRoots,
			Token:        *token, SocketGlob: *socketGlob, Backend: prov, Version: version,
		},
		addr:      resolveListenAddr(*addr, addrExplicit, *enableTunnel, *tunnelName),
		tailscale: *enableTailscale, cloudflare: *enableTunnel, quick: *quick,
		tunnelName: *tunnelName, publicURL: *publicURL,
	}
	if cfg.quick && !addrExplicit {
		cfg.addr = "127.0.0.1:0"
	}
	if worker {
		runSetupWorker(ctx, cfg.api)
		return
	}
	interactive := term.IsTerminal(int(os.Stdin.Fd())) && term.IsTerminal(int(os.Stdout.Fd())) &&
		term.IsTerminal(int(os.Stderr.Fd())) && os.Getenv("TERM") != "dumb"
	if interactive && *showQR && !*useSaved && !*noUpdateCheck && (command == "" || command == setupCommand) {
		updated, err := maybeUpdate(ctx, version, *backendMode, os.Stdin, os.Stdout, usesChinese())
		if err != nil {
			log.Fatal(err)
		}
		if updated {
			return
		}
	}
	if command == "" || (interactive && command == setupCommand && existingToken("") == "") {
		checkGhosttyUpgrade(currentBridgeBinary(), version, *backendMode, false, os.Stderr, usesChinese())
	}
	configured := networkExplicit || addrExplicit || cfg.tailscale || cfg.cloudflare || cfg.quick || cfg.tunnelName != "" || cfg.publicURL != ""
	if command == setupCommand {
		if !interactive {
			log.Fatal("run kitty-bridge setup in an interactive terminal, or use setup --dry-run")
		}
		// Normal terminal input keeps each answer in scrollback and lets
		// the shell handle Ctrl+C while a prompt is waiting for a line.
		stopSignals()
		if err := runSetupWithBackend(cfg.api, *backendMode, os.Stdin, os.Stdout, usesChinese()); err != nil {
			log.Fatal(err)
		}
		return
	}
	if interactive && *showQR && !configured && !*useSaved {
		zh := usesChinese()
		for {
			model, err := runTUI(ctx, cfg.api, displayVersion, zh)
			if err != nil {
				log.Fatal(err)
			}
			if model == nil || ctx.Err() != nil {
				return
			}
			zh = model.zh
			switch model.nextAction {
			case actionRunSetup, actionEditConnections:
				stopSignals()
				if err := runSetupFlowWithBackend(cfg.api, *backendMode, os.Stdin, os.Stdout, &zh, model.nextAction); err != nil {
					fmt.Fprintln(os.Stderr, model.clean(err.Error()))
				}
				ctx, stopSignals = signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
				continue
			case actionStartBridge:
				if err := controlBridge(startCommand, existingToken(*token), os.Stdout, zh); err != nil {
					fmt.Fprintln(os.Stderr, model.clean(err.Error()))
				}
				continue
			case actionStopBridge:
				if err := controlBridge(stopCommand, existingToken(*token), os.Stdout, zh); err != nil {
					fmt.Fprintln(os.Stderr, model.clean(err.Error()))
				}
				continue
			case actionRestartBridge:
				if err := controlBridge(restartCommand, existingToken(*token), os.Stdout, zh); err != nil {
					fmt.Fprintln(os.Stderr, model.clean(err.Error()))
				}
				continue
			case actionToggleAutostart:
				if err := toggleAutostart(existingToken(*token), os.Stdout, zh); err != nil {
					fmt.Fprintln(os.Stderr, model.clean(err.Error()))
				}
				continue
			}
			if model.maintenance.action != "" {
				// Restore Ctrl+C before asking for confirmation.
				stopSignals()
				if err := model.maintenance.run(zh); err != nil {
					log.Fatal(err)
				}
			}
			return
		}
	}
	if *useSaved || (!*showQR && !configured) {
		if saved, err := savedConnections(existingToken(*token)); err == nil && len(mergeConnections(nil, saved).ordered(false)) > 0 {
			if err := runSavedBridges(ctx, cfg.api, os.Stderr); err != nil && ctx.Err() == nil {
				log.Fatal(err)
			}
			return
		}
	}
	err = runBridge(ctx, cfg, os.Stderr, func(info bridgeInfo) {
		if !*showQR {
			return
		}
		if info.pair.URL == "" {
			log.Print("No phone pairing address. Run kitty-bridge interactively to choose a connection or use -quick for temporary public HTTPS.")
			return
		}
		pair := info.pair
		if pair.LocalURL != "" && pair.LocalURL != pair.URL {
			fmt.Printf("\nScan this QR code in Kitty Mobile app (%s | LAN: %s):\n\n", pair.URL, pair.LocalURL)
		} else {
			fmt.Printf("\nScan this QR code in Kitty Mobile app (%s):\n\n", pair.URL)
		}
		if err := printPairing(os.Stdout, pair, "This QR code contains your access token. Keep it private."); err != nil {
			log.Print(err)
		}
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

func usesChinese() bool {
	return strings.HasPrefix(strings.ToLower(envOr("LC_ALL", envOr("LC_MESSAGES", os.Getenv("LANG")))), "zh")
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
	f, err := os.CreateTemp(filepath.Dir(tokenPath), ".token-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err := f.WriteString(t + "\n"); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), tokenPath)
}

var (
	inspectServiceFn   = func() service.State { return service.Inspect(service.Config{}) }
	controlServiceFn   = func(action string) error { return service.Control(service.Config{}, action) }
	stopSetupBridgesFn = stopSetupBridges
	generateTokenFn    = generateToken
)

func rotateAuthToken() (newToken string, err error) {
	tokenPath, err := tokenFilePath()
	if err != nil {
		return "", fmt.Errorf("resolve config dir: %w", err)
	}
	raw, err := os.ReadFile(tokenPath)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("read current auth token: %w", err)
	}
	oldToken := strings.TrimSpace(string(raw))
	saved, err := savedConnections(oldToken)
	if err != nil {
		return "", fmt.Errorf("read saved connections before rotating auth token: %w", err)
	}

	svcState := inspectServiceFn()
	if svcState == service.Running || svcState == service.Loaded {
		// Stop the user service before rotating so launchd KeepAlive cannot respawn
		// a daemon with the old token and systemd is cleanly restarted afterward.
		if err := controlServiceFn(stopCommand); err != nil {
			return "", fmt.Errorf("stop user service before rotating auth token: %w", err)
		}
		defer func() {
			if restartErr := controlServiceFn(startCommand); restartErr != nil {
				if err == nil {
					newToken = ""
					err = fmt.Errorf("rotated auth token but could not restart user service: %w", restartErr)
				} else {
					err = errors.Join(err, fmt.Errorf("restart user service after failed rotation: %w", restartErr))
				}
			}
		}()
	}
	if err := stopSetupBridgesFn(oldToken); err != nil {
		return "", err
	}
	newToken, err = generateTokenFn()
	if err != nil {
		return "", fmt.Errorf("failed to generate auth token: %w", err)
	}

	// The token file selects the active setup. Publish it atomically only once
	// the new setup is ready, so every failure leaves the old pair usable.
	if len(saved) > 0 {
		if err := saveConnections(newToken, saved); err != nil {
			return "", fmt.Errorf("migrate saved connections: %w", err)
		}
	}
	if err := saveToken(tokenPath, newToken); err != nil {
		if len(saved) > 0 {
			removeSavedConnections(newToken)
		}
		return "", fmt.Errorf("write token file %s: %w", tokenPath, err)
	}
	if len(saved) > 0 {
		removeSavedConnections(oldToken)
	}
	return newToken, nil
}

func removeSavedConnections(token string) {
	if reg, err := registryFor(token); err == nil {
		_ = os.Remove(reg.choicesPath)
	}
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
	var routed net.IP
	if conn, err := net.Dial("udp4", "1.1.1.1:80"); err == nil {
		if addr, ok := conn.LocalAddr().(*net.UDPAddr); ok {
			routed = addr.IP
		}
		conn.Close()
	}

	// Wi-Fi can already have an address while the default route is missing
	// or points at a VPN. Re-read active LAN interfaces for every snapshot.
	interfaces, _ := net.Interfaces()
	return selectLANIP(routed, interfaces, (*net.Interface).Addrs)
}

func selectLANIP(routed net.IP, interfaces []net.Interface, addrs func(*net.Interface) ([]net.Addr, error)) string {
	var first net.IP
	for _, iface := range interfaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&(net.FlagLoopback|net.FlagPointToPoint) != 0 {
			continue
		}
		// Wi-Fi and Ethernet on Linux and macOS. Avoid advertising container
		// bridges and tunnel interfaces as the phone's local network.
		if !strings.HasPrefix(iface.Name, "wl") && !strings.HasPrefix(iface.Name, "en") && !strings.HasPrefix(iface.Name, "eth") {
			continue
		}
		addresses, _ := addrs(&iface)
		for _, addr := range addresses {
			network, ok := addr.(*net.IPNet)
			if !ok || network.IP.To4() == nil || !network.IP.IsPrivate() {
				continue
			}
			if network.IP.Equal(routed) {
				return routed.String()
			}
			if first == nil {
				first = network.IP
			}
		}
	}
	if first != nil {
		return first.String()
	}
	if routed.IsPrivate() {
		return routed.String()
	}
	return ""
}
