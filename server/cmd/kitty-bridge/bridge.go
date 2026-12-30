package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/api"
	"github.com/stonega/kitty-mobile/server/internal/backend"
	"github.com/stonega/kitty-mobile/server/internal/tunnel"
)

type bridgeOptions struct {
	api                          api.Config
	addr, tunnelName, publicURL  string
	cloudflare, quick, tailscale bool
	named                        tunnel.NamedRoute
	background                   bool
}

type bridgeInfo struct {
	device  *device
	addr    string
	pair    pairingPayload
	server  *api.Server
	started time.Time
}

// runBridge owns one complete session. In particular the picker must not
// restart on a new network while the previous listener or tunnel is alive.
func runBridge(parent context.Context, cfg bridgeOptions, progress io.Writer, ready func(bridgeInfo)) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	var servePort string
	var tailscaleDirectIP string
	if cfg.tailscale {
		if _, err := tailscalePort(cfg.addr, cfg.cloudflare || cfg.quick, cfg.tunnelName, cfg.publicURL); err != nil {
			return err
		}
		_, servePort, _ = net.SplitHostPort(cfg.addr)
		ts := tunnel.InspectTailscale(servePort)
		if ts.Err != nil {
			return fmt.Errorf("start Tailscale: %w", ts.Err)
		}
		if ts.DirectIP != "" {
			// Self-hosted Headscale without Serve HTTPS certs: bind directly to
			// the WireGuard-encrypted tailnet IP (100.64.0.0/10).
			tailscaleDirectIP = ts.DirectIP
			cfg.addr = net.JoinHostPort(ts.DirectIP, servePort)
		} else if cfg.background {
			// Serve owns the HTTPS port on the tailnet. Its loopback backend
			// need not compete with Cloudflare or Wi-Fi for that same port.
			cfg.addr = "127.0.0.1:0"
		}
	}
	if cfg.quick {
		host, _, err := net.SplitHostPort(cfg.addr)
		if err != nil || host != "127.0.0.1" || cfg.cloudflare || cfg.tunnelName != "" || cfg.publicURL != "" {
			return errors.New("-quick requires -addr 127.0.0.1:PORT and no other tunnel or public URL")
		}
	}
	token, err := loadOrCreateToken(cfg.api.Token)
	if err != nil {
		return fmt.Errorf("initialize auth token: %w", err)
	}
	cfg.api.Token = token
	ln, err := net.Listen("tcp", cfg.addr)
	if err != nil {
		return fmt.Errorf("listen on %s: %w", cfg.addr, err)
	}
	addr := ln.Addr().String()
	host, port, _ := net.SplitHostPort(addr)
	identity, identityErr := openDevice(token)
	if identityErr != nil {
		if cfg.background {
			ln.Close()
			return fmt.Errorf("load device identity: %w", identityErr)
		}
		log.Printf("Using legacy pairing because device identity is unavailable: %v", identityErr)
	} else {
		cfg.api.Connections = identity
	}
	if cfg.api.Backend == nil {
		if prov, err := buildBackend(envOr("KITTY_BRIDGE_BACKEND", "auto"), cfg.api.SocketGlob); err == nil {
			cfg.api.Backend = prov
		}
	}
	server := api.NewServer(cfg.api)
	httpServer := &http.Server{
		Handler: server, ReadHeaderTimeout: 10 * time.Second,
		BaseContext: func(net.Listener) context.Context { return ctx },
	}
	var sockets []string
	var enabledBackends []string
	if cfg.api.Backend != nil {
		sockets, _ = cfg.api.Backend.Discover(ctx)
		if ep, ok := cfg.api.Backend.(backend.EnabledBackendsProvider); ok {
			enabledBackends = ep.EnabledNames()
		} else {
			enabledBackends = []string{cfg.api.Backend.Name()}
		}
	}
	log.Printf("kitty-bridge v%s listening on http://%s (backends: %s)", strings.TrimPrefix(cfg.api.Version, "v"), addr, strings.Join(enabledBackends, ", "))
	log.Printf("discovered %d terminal socket(s)", len(sockets))
	if len(sockets) == 0 {
		log.Print("No terminal sessions yet. For Kitty, check allow_remote_control and listen_on in kitty.conf; for Ghostty, run `kitty-bridge setup -backend ghostty` (or run tmux), then restart Ghostty and refresh the app.")
	}
	for _, socket := range sockets {
		log.Printf("  - %s", socket)
	}

	errCh := make(chan error, 1)
	go func() { errCh <- httpServer.Serve(ln) }()
	var releaseListener func()
	defer func() {
		cancel()
		shutdown, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		server.CloseADB(shutdown)
		if httpServer.Shutdown(shutdown) != nil {
			_ = httpServer.Close()
		}
		// A waiting restart must not rebind the port before teardown finishes.
		if releaseListener != nil {
			releaseListener()
		}
	}()

	name, remote, detected := resolveTunnelConfig(cfg.cloudflare, cfg.tunnelName, cfg.publicURL, tunnel.DetectCloudflaredConfig)
	if detected {
		log.Printf("detected configured cloudflare named tunnel %q (%s)", name, remote)
	}
	var active *tunnel.Tunnel
	var provider string
	switch {
	case cfg.tailscale && tailscaleDirectIP != "":
		provider = "Tailscale direct (Headscale)"
		remote = "http://" + net.JoinHostPort(tailscaleDirectIP, servePort)
		log.Printf("%s listening on %s", provider, remote)
	case cfg.tailscale:
		provider = "Tailscale Serve"
		if servePort == "" {
			servePort = port
		}
		active, err = tunnel.StartTailscale(ctx, servePort, port, progress)
	case cfg.named.Name != "":
		provider = "Cloudflare named tunnel"
		name = cfg.named.Name
		remote = "https://" + cfg.named.Hostname
		active, err = cfg.named.Start(ctx)
	case name != "":
		provider = "Cloudflare named tunnel"
		active, err = tunnel.StartNamedTunnel(ctx, name)
	case cfg.quick || cfg.cloudflare:
		provider = "Cloudflare Quick Tunnel"
		active, err = tunnel.StartQuickTunnel(ctx, port)
	}
	if err != nil {
		return fmt.Errorf("start %s: %w", provider, err)
	}
	var exited <-chan struct{}
	if active != nil {
		defer active.Stop()
		exited = active.Done()
		if remote == "" {
			remote = active.URL
		}
		log.Printf("%s started %s", provider, remote)
	}
	if name != "" && remote != "" {
		release := holdSessionLock(namedLockPath(name, remote, port, token))
		defer release()
	}
	releaseListener = holdSessionLock(listenerLockPath(host, port, token))
	info := bridgeInfo{addr: addr, server: server, started: time.Now(), device: identity}
	if cfg.tailscale && tailscaleDirectIP != "" {
		info.pair = pairingPayload{URL: remote, Token: token}
	} else if remote != "" || !isLoopbackHost(host) {
		info.pair = buildPairingPayload(addr, remote, token, getOutboundIP)
		if name != "" && remote != "" {
			info.pair.CloudflareNamed = []string{remote}
		}
		if remote == "" && info.pair.LocalURL == "" {
			info.pair = pairingPayload{}
		}
	}
	if cfg.background && !validEndpoint(info.pair.URL) {
		return errors.New("no pairing address available, check the network and bridge configuration")
	}
	if identity != nil {
		path, release, err := identity.registerRoute(info.pair, addr, cfg.background, cfg.tailscale)
		if err != nil {
			if cfg.background {
				return fmt.Errorf("register background bridge: %w", err)
			}
			log.Printf("Cannot share pairing addresses: %v", err)
		} else {
			defer release()
			info.pair = identity.enrich(info.pair)
			if cfg.background {
				go watchRegistration(ctx, path, cancel)
			}
		}
	}
	if ctx.Err() == nil {
		ready(info)
	}
	select {
	case err := <-errCh:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-exited:
		if ctx.Err() == nil {
			return fmt.Errorf("%s stopped unexpectedly", provider)
		}
	case <-ctx.Done():
	}
	return nil
}
