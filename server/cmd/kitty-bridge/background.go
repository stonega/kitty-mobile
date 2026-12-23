package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"sync"
	"syscall"
	"time"

	"github.com/stonega/kitty-mobile/server/internal/api"
	"github.com/stonega/kitty-mobile/server/internal/tunnel"
)

// Setup and its detached child exchange the reviewed choice and progress over
// private pipes. Neither the token nor the QR is passed on the command line.
const setupWorker = "-setup-worker"

type setupChoice struct {
	Mode     connection
	Port     string
	Named    tunnel.NamedRoute
	Disabled bool `json:",omitempty"`
}

type workerEvent struct {
	Progress, Error, URL string
}

type workerOutput struct {
	mu      sync.Mutex
	encoder *json.Encoder
}

func (w *workerOutput) Write(data []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.encoder != nil {
		if err := w.encoder.Encode(workerEvent{Progress: string(data)}); err != nil {
			return 0, err
		}
	}
	return len(data), nil
}

func (w *workerOutput) finish(event workerEvent) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.encoder != nil {
		_ = w.encoder.Encode(event)
		w.encoder = nil
		os.Stdout.Close()
	}
}

func runSetupWorker(parent context.Context, base api.Config) {
	out := &workerOutput{encoder: json.NewEncoder(os.Stdout)}
	reader := json.NewDecoder(os.Stdin)
	var choice setupChoice
	if reader.Decode(&choice) != nil {
		return
	}
	if !choice.valid() {
		out.finish(workerEvent{Error: "Connection settings changed. Run kitty-bridge setup again."})
		return
	}
	model := uiModel{base: base, port: choice.Port, mode: choice.Mode, named: choice.Named}
	cfg := model.options()
	cfg.background = true
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	// If the terminal closes or setup is cancelled before readiness, clean
	// up the listener and any tunnel instead of leaving an orphan behind.
	go func() {
		var keep bool
		if reader.Decode(&keep) != nil || !keep {
			cancel()
		}
		os.Stdin.Close()
	}()
	if err := runBridge(ctx, cfg, out, func(info bridgeInfo) {
		out.finish(workerEvent{URL: info.pair.URL})
	}); err != nil {
		out.finish(workerEvent{Error: model.clean(err.Error())})
	}
}

func (c setupChoice) valid() bool {
	port, err := strconv.ParseUint(c.Port, 10, 16)
	if err != nil || port == 0 || c.Disabled {
		return false
	}
	switch c.Mode {
	case lan, quickTunnel, tailnet:
		return true
	case namedTunnel:
		return c.Named.Name != "" && c.Named == tunnel.FindNamedRoute(c.Port) && c.Named.CheckCredentials() == nil
	}
	return false
}

func (m *uiModel) startBackground(out io.Writer) (pairingPayload, error) {
	var empty pairingPayload
	exe, err := os.Executable()
	if err != nil {
		return empty, err
	}
	cmd := exec.Command(exe, setupWorker)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	input, err := cmd.StdinPipe()
	if err != nil {
		return empty, err
	}
	defer input.Close()
	output, err := cmd.StdoutPipe()
	if err != nil {
		return empty, err
	}
	defer output.Close()
	if err := cmd.Start(); err != nil {
		return empty, err
	}
	keep := false
	defer func() {
		if keep {
			_ = cmd.Process.Release()
		} else {
			_ = input.Close()
			_ = cmd.Wait()
		}
	}()
	writer := json.NewEncoder(input)
	if err := writer.Encode(setupChoice{Mode: m.mode, Port: m.port, Named: m.named}); err != nil {
		return empty, err
	}
	events := json.NewDecoder(output)
	for {
		var event workerEvent
		if err := events.Decode(&event); err != nil {
			return empty, fmt.Errorf("background bridge exited before it was ready: %w", err)
		}
		if event.Error != "" {
			return empty, errors.New(m.clean(event.Error))
		}
		if event.Progress != "" {
			fmt.Fprintln(out, m.clean(event.Progress))
			continue
		}
		// Validate the newly published route against this user's credential
		// before detaching or showing any pairing information.
		token := existingToken(m.base.Token)
		d, err := loadDevice(token, false)
		if err != nil || token == "" {
			return empty, errors.New("could not load the pairing identity")
		}
		pair := d.enrich(pairingPayload{URL: event.URL, Token: token})
		if pair.Version != 2 {
			return empty, errors.New("background bridge has no matching pairing address")
		}
		if err := writer.Encode(true); err != nil {
			return empty, err
		}
		keep = true
		return pair, nil
	}
}

func stopBackground(token string, selected liveRoute) error {
	registry, err := registryFor(token)
	if err != nil {
		return err
	}
	routes := registry.liveRoutes()
	if token == "" || !selected.background || !slices.Contains(routes, selected) {
		return errors.New("background bridge is no longer available")
	}
	if err := os.Remove(selected.lock); err != nil {
		return err
	}
	// Wait for the owner to release the port before a reset or a new start.
	host, port, err := net.SplitHostPort(selected.listener)
	if err != nil {
		return err
	}
	lock := listenerLockPath(host, port, token)
	deadline := time.Now().Add(5 * time.Second)
	for sessionLockHeld(lock) {
		if time.Now().After(deadline) {
			return errors.New("background bridge did not stop")
		}
		time.Sleep(25 * time.Millisecond)
	}
	return nil
}

func stopSetupBridges(token string) error {
	if token == "" {
		return nil
	}
	registry, err := registryFor(token)
	if err != nil {
		return err
	}
	routes := registry.liveRoutes()
	for _, route := range routes {
		if route.background {
			if err := stopBackground(token, route); err != nil {
				return err
			}
		}
	}
	return nil
}

// A background bridge owns a unique, private route file until stopped.
// Removing it cancels only that owner, without signalling a possibly reused PID.
func watchRegistration(ctx context.Context, path string, cancel context.CancelFunc) {
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
				cancel()
				return
			}
		}
	}
}

// runSavedBridges supervises all enabled connections from setup-<hash>.json in
// the foreground (used by systemd/launchd user services so all connections
// auto-start at login and shut down together on SIGTERM).
func runSavedBridges(ctx context.Context, base api.Config, progress io.Writer) error {
	token, err := loadOrCreateToken(base.Token)
	if err != nil {
		return fmt.Errorf("initialize auth token: %w", err)
	}
	base.Token = token
	saved, err := savedConnections(token)
	if err != nil {
		return err
	}
	plan := mergeConnections(nil, saved)
	choices := plan.ordered(false)
	if len(choices) == 0 {
		log.Print("No enabled connections in saved setup. Run kitty-bridge to configure connections.")
		return nil
	}

	var wg sync.WaitGroup
	for _, choice := range choices {
		c := choice
		wg.Add(1)
		go func() {
			defer wg.Done()
			superviseChoice(ctx, base, c, progress)
		}()
	}
	wg.Wait()
	return nil
}

func superviseChoice(ctx context.Context, base api.Config, choice setupChoice, progress io.Writer) {
	model := uiModel{base: base, port: choice.Port, mode: choice.Mode, named: choice.Named}
	tracker := openStatusTracker(base.Token, choice.Mode)
	defer tracker.close()
	delay := 3 * time.Second
	lastReason := ""
	for {
		if ctx.Err() != nil {
			return
		}
		if choice.Mode == namedTunnel {
			if route := tunnel.FindNamedRoute(choice.Port); route.Name != "" {
				choice.Named = route
				model.named = route
			}
		}
		if !choice.valid() {
			log.Printf("skipping %s: connection settings changed, run kitty-bridge to update", model.title(choice.Mode))
			return
		}
		tracker.update(connectionStatus{Mode: choice.Mode, State: statusStarting, Reason: lastReason})
		cfg := model.options()
		cfg.background = true
		wasReady := false
		err := runBridge(ctx, cfg, progress, func(info bridgeInfo) {
			wasReady = true
			delay = 3 * time.Second
			lastReason = ""
			tracker.update(connectionStatus{Mode: choice.Mode, State: statusReady})
			if info.pair.URL != "" {
				log.Printf("%s ready: %s", model.title(choice.Mode), info.pair.URL)
			}
		})
		if ctx.Err() != nil {
			return
		}
		retryDelay := delay
		if err != nil {
			reason := classifyStatusError(err)
			lastReason = reason
			if reason == statusReasonRateLimit && retryDelay < 30*time.Second {
				retryDelay = 30 * time.Second
			}
			tracker.update(connectionStatus{
				Mode:    choice.Mode,
				State:   statusRetrying,
				Reason:  reason,
				RetryAt: time.Now().Add(retryDelay).Unix(),
			})
			log.Printf("%s error: %v (retrying in %s)", model.title(choice.Mode), err, retryDelay)
		} else if wasReady {
			// Route registration was removed externally (e.g. stopped).
			return
		}
		timer := time.NewTimer(retryDelay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		maxDelay := 30 * time.Second
		if lastReason == statusReasonRateLimit {
			maxDelay = 2 * time.Minute
			if delay < 30*time.Second {
				delay = 30 * time.Second
			}
		}
		if delay < maxDelay {
			delay = min(maxDelay, delay*2)
		}
	}
}
