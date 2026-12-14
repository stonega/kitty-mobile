package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/api"
	"github.com/stonega/kitty-mobile/server/internal/kitty"
	"github.com/stonega/kitty-mobile/server/internal/preview"
	"github.com/stonega/kitty-mobile/server/internal/tunnel"
)

type bridgeOptions struct {
	api                          api.Config
	addr, tunnelName, publicURL  string
	cloudflare, quick, tailscale bool
	named                        tunnel.NamedRoute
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
	if cfg.tailscale {
		if _, err := tailscalePort(cfg.addr, cfg.cloudflare || cfg.quick, cfg.tunnelName, cfg.publicURL); err != nil {
			return err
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
	if p, err := tokenFilePath(); err == nil {
		cfg.api.PreviewAccess.GrantFile = preview.GrantFile(filepath.Dir(p), token)
	}
	ln, err := net.Listen("tcp", cfg.addr)
	if err != nil {
		return fmt.Errorf("listen on %s: %w", cfg.addr, err)
	}
	addr := ln.Addr().String()
	host, port, _ := net.SplitHostPort(addr)
	identity, identityErr := openDevice(token)
	if identityErr != nil {
		log.Printf("Using legacy pairing because device identity is unavailable: %v", identityErr)
	} else {
		cfg.api.Connections = identity
	}
	server := api.NewServer(cfg.api)
	httpServer := &http.Server{
		Handler: server, ReadHeaderTimeout: 10 * time.Second,
		BaseContext: func(net.Listener) context.Context { return ctx },
	}
	sockets, _ := kitty.DiscoverSockets(cfg.api.SocketGlob)
	log.Printf("kitty-bridge v%s listening on http://%s", strings.TrimPrefix(cfg.api.Version, "v"), addr)
	log.Printf("discovered %d kitty socket(s) matching %s", len(sockets), cfg.api.SocketGlob)
	if len(sockets) == 0 {
		log.Print("No Kitty sessions yet. Check allow_remote_control and listen_on in kitty.conf, then open a new Kitty process and refresh the app.")
	}
	for _, socket := range sockets {
		log.Printf("  - %s", socket)
	}

	errCh := make(chan error, 1)
	go func() { errCh <- httpServer.Serve(ln) }()
	defer func() {
		cancel()
		server.ClosePreviews()
		shutdown, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		server.CloseADB(shutdown)
		if httpServer.Shutdown(shutdown) != nil {
			_ = httpServer.Close()
		}
	}()

	name, remote, detected := resolveTunnelConfig(cfg.cloudflare, cfg.tunnelName, cfg.publicURL, tunnel.DetectCloudflaredConfig)
	if detected {
		log.Printf("detected configured cloudflare named tunnel %q (%s)", name, remote)
	}
	var active *tunnel.Tunnel
	var provider string
	switch {
	case cfg.tailscale:
		provider = "Tailscale Serve"
		active, err = tunnel.StartTailscale(ctx, port, progress)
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
	releaseListener := holdSessionLock(listenerLockPath(host, port, token))
	defer releaseListener()
	info := bridgeInfo{addr: addr, server: server, started: time.Now(), device: identity}
	if remote != "" || !isLoopbackHost(host) {
		info.pair = buildPairingPayload(addr, remote, token, getOutboundIP)
		if remote == "" && info.pair.LocalURL == "" {
			info.pair = pairingPayload{}
		}
	}
	if identity != nil && (info.pair.URL != "" || !isLoopbackHost(host)) {
		release, err := identity.publish(info.pair, addr)
		if err != nil {
			log.Printf("Cannot share pairing addresses: %v", err)
		} else {
			defer release()
			info.pair = identity.enrich(info.pair)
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
