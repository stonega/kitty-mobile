package kitty

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"math"
	"net"
	"os"
	"path/filepath"
	"time"

	"golang.org/x/image/draw"
)

//go:embed graphics.py
var graphicsKitten []byte

var (
	errLayoutChanged      = errors.New("kitty graphics layout changed during capture")
	graphicsLayoutTimeout = 3 * time.Second
	graphicsPollInterval  = 400 * time.Millisecond
)

func isTransientGraphicsError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, os.ErrDeadlineExceeded) {
		return true
	}
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}

// Graphics is a transparent overlay positioned in fractional terminal cells.
type Graphics struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
	PNG    []byte  `json:"png"`
}

type graphicsLayout struct {
	Cols, Rows int
	Layers     []struct {
		Dest struct{ Left, Top, Right, Bottom float64 } `json:"dest_rect"`
	}
}

type graphicsSource struct {
	socket, match, kitten string
}

func (s graphicsSource) layout(ctx context.Context) (string, error) {
	raw, err := SendCommand(ctx, s.socket, "kitten", map[string]any{"match": s.match, "kitten": s.kitten})
	if err != nil {
		return "", err
	}
	var layout string
	err = json.Unmarshal(raw, &layout)
	return layout, err
}

func (s graphicsSource) capture(ctx context.Context, layout string) (*Graphics, error) {
	if layout == "" {
		return nil, nil
	}
	raw, err := SendCommand(ctx, s.socket, "screenshot", map[string]any{"match": s.match})
	if err != nil {
		return nil, err
	}
	// A scroll or resize during the asynchronous capture invalidates the mask.
	// This also handles Unicode placements created on the first paint.
	after, err := s.layout(ctx)
	if err != nil {
		return nil, err
	}
	if after != layout {
		return nil, errLayoutChanged
	}
	return cropGraphics(raw, layout)
}

// WatchGraphics runs independently of get-text. A hidden pane, a disabled
// kitten command or an older Kitty must never block the text stream.
func WatchGraphics(ctx context.Context, socket string, id int, emit func(*Graphics) error) {
	dir, err := os.MkdirTemp("", "km-graphics-")
	if err != nil {
		return
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "graphics.py")
	if err := os.WriteFile(path, graphicsKitten, 0600); err != nil {
		return
	}

	source := graphicsSource{socket: socket, match: fmt.Sprintf("id:%d", id), kitten: path}
	var lastLayout string
	var lastCapture time.Time
	var last *Graphics
	for ctx.Err() == nil {
		layoutCtx, layoutCancel := context.WithTimeout(ctx, graphicsLayoutTimeout)
		layout, err := source.layout(layoutCtx)
		layoutCancel()
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			if isTransientGraphicsError(err) {
				select {
				case <-ctx.Done():
					return
				case <-time.After(graphicsPollInterval):
				}
				continue
			}
			// The remote control policy may forbid custom kittens.
			if last != nil {
				_ = emit(nil)
			}
			return
		}
		// Recheck stationary placements occasionally for in-place pixel updates.
		if layout != lastLayout || (layout != "" && time.Since(lastCapture) >= 3*time.Second) {
			next, err := source.capture(ctx, layout)
			if err != nil {
				// Keep the last frame and retry transient capture failures on the next tick.
				lastLayout = ""
			} else {
				lastCapture = time.Now()
				lastLayout = layout
				if !sameGraphics(last, next) {
					if ctx.Err() != nil || emit(next) != nil {
						return
					}
					last = next
				}
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(graphicsPollInterval):
		}
	}
}

func sameGraphics(a, b *Graphics) bool {
	return a == b || a != nil && b != nil && a.X == b.X && a.Y == b.Y &&
		a.Width == b.Width && a.Height == b.Height && bytes.Equal(a.PNG, b.PNG)
}

// cropGraphics copies only visible placements. In particular, the space
// between two pictures must remain transparent for selectable xterm text.
func cropGraphics(raw json.RawMessage, layout string) (*Graphics, error) {
	var grid graphicsLayout
	if err := json.Unmarshal([]byte(layout), &grid); err != nil || grid.Cols <= 0 || grid.Rows <= 0 || len(grid.Layers) > 1024 {
		return nil, errors.New("invalid kitty graphics layout")
	}
	var data []byte
	if err := json.Unmarshal(raw, &data); err != nil {
		return nil, err
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || int64(cfg.Width)*int64(cfg.Height) > 16<<20 {
		return nil, errors.New("invalid kitty screenshot dimensions")
	}
	screen := image.Rect(0, 0, cfg.Width, cfg.Height)
	x := func(n float64) int { return int(math.Round((1 + n) * float64(cfg.Width) / 2)) }
	y := func(n float64) int { return int(math.Round((1 - n) * float64(cfg.Height) / 2)) }
	var box image.Rectangle
	var rects []image.Rectangle
	for _, layer := range grid.Layers {
		d := layer.Dest
		r := image.Rectangle{Min: image.Pt(x(d.Left), y(d.Top)), Max: image.Pt(x(d.Right), y(d.Bottom))}.Intersect(screen)
		if !r.Empty() {
			box = box.Union(r)
			rects = append(rects, r)
		}
	}
	if box.Empty() {
		return nil, nil
	}

	src, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	// Bound the WebSocket and WebView payload even for high-DPI displays.
	scale := min(1.0, 1280/float64(max(box.Dx(), box.Dy())))
	pixel := func(p image.Point) image.Point {
		return image.Pt(int(math.Round(float64(p.X)*scale)), int(math.Round(float64(p.Y)*scale)))
	}
	size := pixel(box.Size())
	dst := image.NewNRGBA(image.Rect(0, 0, max(1, size.X), max(1, size.Y)))
	for _, r := range rects {
		target := r.Sub(box.Min)
		if scale == 1 {
			draw.Draw(dst, target, src, r.Min, draw.Src)
		} else {
			draw.ApproxBiLinear.Scale(dst, image.Rectangle{Min: pixel(target.Min), Max: pixel(target.Max)}, src, r, draw.Src, nil)
		}
	}
	var buf bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.BestSpeed}
	if err := enc.Encode(&buf, dst); err != nil {
		return nil, err
	}
	col, row := float64(grid.Cols)/float64(cfg.Width), float64(grid.Rows)/float64(cfg.Height)
	return &Graphics{
		X: float64(box.Min.X) * col, Y: float64(box.Min.Y) * row,
		Width: float64(box.Dx()) * col, Height: float64(box.Dy()) * row, PNG: buf.Bytes(),
	}, nil
}
