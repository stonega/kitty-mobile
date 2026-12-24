package kitty

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func screenshotData(t *testing.T, width, height int) json.RawMessage {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			img.SetNRGBA(x, y, color.NRGBA{R: uint8(x), G: uint8(y), A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(buf.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestCropGraphics(t *testing.T) {
	// Top-left placement is partially clipped. The second is separated
	// from it by ordinary terminal text, which must not reach the overlay.
	layout := `{"cols":8,"rows":4,"layers":[
		{"dest_rect":{"left":-1.5,"top":0.75,"right":-0.5,"bottom":0}},
		{"dest_rect":{"left":0.25,"top":0,"right":0.75,"bottom":-0.5}}
	]}`
	g, err := cropGraphics(screenshotData(t, 16, 8), layout)
	if err != nil || g == nil {
		t.Fatalf("missing crop: %v", err)
	}
	if g.X != 0 || g.Y != 0.5 || g.Width != 7 || g.Height != 2.5 {
		t.Fatalf("unexpected cell coordinates: %v %v %v %v", g.X, g.Y, g.Width, g.Height)
	}
	img, err := png.Decode(bytes.NewReader(g.PNG))
	if err != nil || img.Bounds() != image.Rect(0, 0, 14, 5) {
		t.Fatalf("bad output image: %v", err)
	}
	for p, want := range map[image.Point]color.NRGBA{
		{0, 0}:  {G: 1, A: 255},
		{3, 2}:  {R: 3, G: 3, A: 255},
		{5, 2}:  {},
		{12, 4}: {R: 12, G: 5, A: 255},
	} {
		if got := color.NRGBAModel.Convert(img.At(p.X, p.Y)); got != want {
			t.Errorf("pixel %v = %v, want %v", p, got, want)
		}
	}
}

const fullLayout = `{"cols":80,"rows":25,"layers":[{"dest_rect":{"left":-1,"top":1,"right":1,"bottom":-1}}]}`

func TestGraphicsLimits(t *testing.T) {
	g, err := cropGraphics(screenshotData(t, 2560, 100), fullLayout)
	if err != nil || g == nil {
		t.Fatalf("downsampling: %v", err)
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(g.PNG))
	if err != nil || cfg.Width != 1280 || cfg.Height != 50 || g.Width != 80 || g.Height != 25 {
		t.Fatalf("resized crop: %v (err=%v)", cfg, err)
	}
	if _, err := cropGraphics(json.RawMessage(`"YWJj"`), fullLayout); err == nil {
		t.Fatal("accepted a non-PNG")
	}
	if g, err := cropGraphics(screenshotData(t, 8, 8), `{"cols":1,"rows":1}`); g != nil || err != nil {
		t.Fatalf("no placements must not expose the screenshot, got %v, %v", g, err)
	}
}

func TestWatchGraphics(t *testing.T) {
	dir := shortTempDir(t)
	raw := screenshotData(t, 16, 8)
	var probes, captures atomic.Int32
	var kittenPath atomic.Value
	fake := startFakeKitty(t, dir, "socket", func(req recordedReq) (bool, any, string) {
		if req.Payload["match"] != "id:17" {
			return false, nil, "wrong pane"
		}
		switch req.Cmd {
		case "kitten":
			path, _ := req.Payload["kitten"].(string)
			if data, err := os.ReadFile(path); err != nil || !bytes.Equal(data, graphicsKitten) {
				return false, nil, "missing kitten"
			}
			kittenPath.Store(path)
			if probes.Add(1) <= 3 { // capture, verify layout, then unchanged
				return true, fullLayout, ""
			}
			return true, "", ""
		case "screenshot":
			captures.Add(1)
			if req.Async == "" || req.Payload["output_path"] != nil {
				return false, nil, "expected async, in-memory screenshot"
			}
			return true, raw, ""
		}
		return false, nil, "unexpected command"
	})
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var updates []*Graphics
	WatchGraphics(ctx, fake.socketPath, 17, func(g *Graphics) error {
		updates = append(updates, g)
		if g == nil {
			cancel()
		}
		return nil
	})
	if len(updates) != 2 || updates[0] == nil || updates[1] != nil || captures.Load() != 1 {
		t.Fatalf("expected one capture then clear, got %d captures and %d updates", captures.Load(), len(updates))
	}
	if _, err := os.Stat(filepath.Dir(kittenPath.Load().(string))); !os.IsNotExist(err) {
		t.Fatal("temporary kitten directory survived disconnect")
	}
}

func TestGraphicsDropStaleCapture(t *testing.T) {
	raw := screenshotData(t, 10, 10)
	fake := startFakeKitty(t, shortTempDir(t), "socket", func(req recordedReq) (bool, any, string) {
		if req.Cmd == "screenshot" {
			return true, raw, ""
		}
		// The image scrolled out of view before the screenshot arrived.
		return true, "", ""
	})
	source := graphicsSource{socket: fake.socketPath, match: "id:7", kitten: "test.py"}
	got, err := source.capture(t.Context(), fullLayout)
	if got != nil || !errors.Is(err, errLayoutChanged) {
		t.Fatalf("expected a discarded frame, got %v, %v", got, err)
	}
}

func TestWatchGraphicsRetriesTransientLayoutTimeout(t *testing.T) {
	origTimeout := graphicsLayoutTimeout
	origInterval := graphicsPollInterval
	graphicsLayoutTimeout = 40 * time.Millisecond
	graphicsPollInterval = 15 * time.Millisecond
	t.Cleanup(func() {
		graphicsLayoutTimeout = origTimeout
		graphicsPollInterval = origInterval
	})

	raw := screenshotData(t, 16, 8)
	var probes atomic.Int32
	fake := startFakeKitty(t, shortTempDir(t), "socket", func(req recordedReq) (bool, any, string) {
		switch req.Cmd {
		case "kitten":
			n := probes.Add(1)
			if n == 1 || n == 4 {
				// Stall past graphicsLayoutTimeout to simulate a transient timeout both before and after a frame.
				time.Sleep(80 * time.Millisecond)
				return true, fullLayout, ""
			}
			if n <= 5 {
				return true, fullLayout, ""
			}
			return true, "", ""
		case "screenshot":
			return true, raw, ""
		}
		return false, nil, "unexpected command"
	})

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	var updates []*Graphics
	WatchGraphics(ctx, fake.socketPath, 17, func(g *Graphics) error {
		updates = append(updates, g)
		if len(updates) == 2 {
			cancel()
		}
		return nil
	})
	if len(updates) != 2 || updates[0] == nil || updates[1] != nil {
		t.Fatalf("expected recovery after transient layout timeouts then clear, got %d updates (%v)", len(updates), updates)
	}
}

func TestWatchGraphicsStopsOnPolicyError(t *testing.T) {
	origInterval := graphicsPollInterval
	graphicsPollInterval = 15 * time.Millisecond
	t.Cleanup(func() { graphicsPollInterval = origInterval })

	raw := screenshotData(t, 16, 8)
	var probes atomic.Int32
	fake := startFakeKitty(t, shortTempDir(t), "socket", func(req recordedReq) (bool, any, string) {
		switch req.Cmd {
		case "kitten":
			if probes.Add(1) <= 2 {
				return true, fullLayout, ""
			}
			return false, nil, "Custom kittens are forbidden by remote control policy"
		case "screenshot":
			return true, raw, ""
		}
		return false, nil, "unexpected command"
	})

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	var updates []*Graphics
	WatchGraphics(ctx, fake.socketPath, 17, func(g *Graphics) error {
		updates = append(updates, g)
		return nil
	})
	if len(updates) != 2 || updates[0] == nil || updates[1] != nil {
		t.Fatalf("expected frame then clear on policy error, got %d updates", len(updates))
	}
}
