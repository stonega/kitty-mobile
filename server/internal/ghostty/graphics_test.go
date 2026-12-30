//go:build darwin || linux

package ghostty

import (
	"bytes"
	"compress/zlib"
	"encoding/base64"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"charm.land/cvt"
	ansikitty "github.com/charmbracelet/x/ansi/kitty"
)

func makeTestPNG(t *testing.T, w, h int, c color.NRGBA) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func zlibCompress(t *testing.T, data []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zlib.NewWriter(&buf)
	if _, err := zw.Write(data); err != nil {
		t.Fatalf("zlib write: %v", err)
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("zlib close: %v", err)
	}
	return buf.Bytes()
}

func newTestEmuAndGfx(t *testing.T, cols, rows int, cellW, cellH float64) (*cvt.Emulator, *graphicsTracker) {
	t.Helper()
	emu := cvt.NewEmulator(cols, rows)
	emu.SetCellSize(int(cellW), int(cellH))
	go func() {
		_, _ = io.Copy(io.Discard, emu)
	}()
	t.Cleanup(func() { _ = emu.Close() })
	return emu, newGraphicsTracker(cellW, cellH)
}

func TestAPCStreamSplitterChunkBoundaries(t *testing.T) {
	var sp apcStreamSplitter
	var texts []string
	var apcs []string
	onText := func(b []byte) { texts = append(texts, string(b)) }
	onAPC := func(b []byte) { apcs = append(apcs, string(b)) }

	// Split across every possible boundary: ESC, _, G, payload, ESC, \, and BEL.
	chunks := []string{
		"hello\x1b[32mgreen\x1b",
		"_",
		"Ga=T,f=100;YW",
		"Jj\x1b",
		"\\mid\x1b_Xother\x1b\\\x1b_Ga=d,d=a\x07end",
	}
	for _, ch := range chunks {
		sp.feed([]byte(ch), onText, onAPC, nil)
	}
	gotText := strings.Join(texts, "")
	wantText := "hello\x1b[32mgreenmid\x1b_Xother\x1b\\end"
	if gotText != wantText {
		t.Fatalf("got text %q, want %q", gotText, wantText)
	}
	if len(apcs) != 2 || apcs[0] != "a=T,f=100;YWJj" || apcs[1] != "a=d,d=a" {
		t.Fatalf("unexpected APCs: %#v", apcs)
	}
}

func TestGraphicsFormatsChunkedZlibAndFiles(t *testing.T) {
	emu, gt := newTestEmuAndGfx(t, 40, 20, 10, 20)

	// 1. Direct PNG (f=100) split into 3 chunks (m=1 -> m=1 -> m=0) including non-4-byte boundary.
	pngBytes := makeTestPNG(t, 20, 40, color.NRGBA{R: 250, G: 10, B: 20, A: 255})
	b64 := base64.StdEncoding.EncodeToString(pngBytes)
	c1 := b64[:15]
	c2 := b64[15:42]
	c3 := b64[42:]
	seq := fmt.Sprintf("\x1b_Ga=T,f=100,i=1,m=1;%s\x1b\\\x1b_Gm=1;%s\x1b\\\x1b_Gm=0;%s\x1b\\", c1, c2, c3)
	gt.processOutput(emu, []byte(seq))

	_, gfx := gt.snapshot(emu)
	if gfx == nil {
		t.Fatal("expected composited graphics for chunked PNG")
	}
	if gfx.X != 0 || gfx.Y != 0 || gfx.Width != 2 || gfx.Height != 2 {
		t.Fatalf("unexpected PNG cell rect: %+v", gfx)
	}
	decoded, err := png.Decode(bytes.NewReader(gfx.PNG))
	if err != nil {
		t.Fatalf("decode composite PNG: %v", err)
	}
	if got := color.NRGBAModel.Convert(decoded.At(5, 5)); got != (color.NRGBA{R: 250, G: 10, B: 20, A: 255}) {
		t.Fatalf("unexpected composite PNG pixel: %v", got)
	}

	// Clear before next format test.
	gt.processOutput(emu, []byte("\x1b_Ga=d,d=A\x1b\\"))
	if _, g := gt.snapshot(emu); g != nil {
		t.Fatalf("expected nil after d=A, got %+v", g)
	}

	// 2. Zlib-compressed RGB (f=24, o=z) with fractional cell size (15x25 on 10x20 cells -> 1.5 x 1.25).
	rgb := make([]byte, 15*25*3)
	for i := 0; i < len(rgb); i += 3 {
		rgb[i], rgb[i+1], rgb[i+2] = 10, 200, 30
	}
	zrgb := zlibCompress(t, rgb)
	gt.processOutput(emu, []byte(fmt.Sprintf("\x1b[H\x1b_Ga=T,f=24,s=15,v=25,o=z;%s\x1b\\", base64.StdEncoding.EncodeToString(zrgb))))
	_, gfx = gt.snapshot(emu)
	if gfx == nil {
		t.Fatal("expected graphics for zlib RGB")
	}
	if gfx.Width != 1.5 || gfx.Height != 1.25 {
		t.Fatalf("expected fractional 1.5x1.25 cells, got %.3fx%.3f", gfx.Width, gfx.Height)
	}
	decoded, err = png.Decode(bytes.NewReader(gfx.PNG))
	if err != nil {
		t.Fatalf("decode RGB composite: %v", err)
	}
	if got := color.NRGBAModel.Convert(decoded.At(4, 4)); got != (color.NRGBA{R: 10, G: 200, B: 30, A: 255}) {
		t.Fatalf("unexpected RGB pixel: %v", got)
	}

	// 3. Direct RGBA (f=32) with BEL terminator.
	gt.processOutput(emu, []byte("\x1b_Ga=d,d=A\x07"))
	rgba := bytes.Repeat([]byte{5, 6, 240, 255}, 10*20)
	gt.processOutput(emu, []byte(fmt.Sprintf("\x1b[H\x1b_Ga=T,f=32,s=10,v=20;%s\x07", base64.StdEncoding.EncodeToString(rgba))))
	_, gfx = gt.snapshot(emu)
	if gfx == nil || gfx.Width != 1 || gfx.Height != 1 {
		t.Fatalf("expected 1x1 RGBA graphic, got %+v", gfx)
	}

	// 4. t=f (file) with offset O= and size S=, and t=t (temp file must NOT be unlinked by wrap).
	gt.processOutput(emu, []byte("\x1b_Ga=d,d=A\x1b\\"))
	tmpDir := t.TempDir()
	pngPath := filepath.Join(tmpDir, "test-img.png")
	bluePNG := makeTestPNG(t, 10, 20, color.NRGBA{R: 0, G: 0, B: 255, A: 255})
	padded := append([]byte("PREFIX"), bluePNG...)
	padded = append(padded, []byte("SUFFIX")...)
	if err := os.WriteFile(pngPath, padded, 0o600); err != nil {
		t.Fatal(err)
	}
	gt.processOutput(emu, []byte(fmt.Sprintf("\x1b[H\x1b_Ga=T,f=100,t=f,O=6,S=%d;%s\x1b\\", len(bluePNG), base64.StdEncoding.EncodeToString([]byte(pngPath)))))
	_, gfx = gt.snapshot(emu)
	if gfx == nil {
		t.Fatal("expected graphics from t=f with offset/size")
	}

	gt.processOutput(emu, []byte("\x1b_Ga=d,d=A\x1b\\"))
	tempPNGPath := filepath.Join(tmpDir, "tty-graphics-protocol-tmp.png")
	if err := os.WriteFile(tempPNGPath, bluePNG, 0o600); err != nil {
		t.Fatal(err)
	}
	gt.processOutput(emu, []byte(fmt.Sprintf("\x1b[H\x1b_Ga=T,f=100,t=t;%s\x1b\\", base64.StdEncoding.EncodeToString([]byte(tempPNGPath)))))
	_, gfx = gt.snapshot(emu)
	if gfx == nil {
		t.Fatal("expected graphics from t=t temp file")
	}
	if _, err := os.Stat(tempPNGPath); err != nil {
		t.Fatalf("wrap must NEVER unlink t=t file (let Ghostty do it), stat err=%v", err)
	}
}

func TestReadGraphicsFileSafeSecurity(t *testing.T) {
	tmpDir := t.TempDir()

	// Relative path rejected.
	if _, err := readGraphicsFileSafe("relative/file.png", 0, 0); err == nil {
		t.Fatal("expected relative path to be rejected")
	}
	// NUL byte rejected.
	if _, err := readGraphicsFileSafe("/tmp/a\x00b", 0, 0); err == nil {
		t.Fatal("expected NUL byte path to be rejected")
	}
	// Non-regular device file rejected.
	if _, err := readGraphicsFileSafe("/dev/zero", 0, 0); err == nil {
		t.Fatal("expected /dev/zero to be rejected")
	}
	// FIFO (named pipe) rejected immediately without blocking!
	fifoPath := filepath.Join(tmpDir, "pipe.fifo")
	if err := syscall.Mkfifo(fifoPath, 0o600); err != nil {
		t.Fatalf("mkfifo: %v", err)
	}
	if _, err := readGraphicsFileSafe(fifoPath, 0, 0); err == nil {
		t.Fatal("expected FIFO to be rejected")
	}
	// Symlink to /dev/null rejected.
	symPath := filepath.Join(tmpDir, "sym-null")
	if err := os.Symlink("/dev/null", symPath); err != nil {
		t.Fatalf("symlink: %v", err)
	}
	if _, err := readGraphicsFileSafe(symPath, 0, 0); err == nil {
		t.Fatal("expected symlink to /dev/null to be rejected")
	}
	// File exceeding 16 MiB rejected.
	bigPath := filepath.Join(tmpDir, "huge.bin")
	f, err := os.Create(bigPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(maxGraphicsFileBytes + 1); err != nil {
		f.Close()
		t.Fatal(err)
	}
	f.Close()
	if _, err := readGraphicsFileSafe(bigPath, 0, 0); err == nil {
		t.Fatal("expected >16 MiB file to be rejected")
	}
	// Requested size > 16 MiB rejected.
	smallPath := filepath.Join(tmpDir, "small.bin")
	if err := os.WriteFile(smallPath, []byte("abc"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readGraphicsFileSafe(smallPath, 0, maxGraphicsFileBytes+1); err == nil {
		t.Fatal("expected requested size > 16 MiB to be rejected")
	}
}

func TestGraphicsTransmitPlaceAndDeleteModes(t *testing.T) {
	emu, gt := newTestEmuAndGfx(t, 40, 20, 10, 20)
	red := base64.StdEncoding.EncodeToString(makeTestPNG(t, 20, 20, color.NRGBA{R: 255, A: 255}))
	blue := base64.StdEncoding.EncodeToString(makeTestPNG(t, 20, 20, color.NRGBA{B: 255, A: 255}))

	// a=t stores image without displaying.
	gt.processOutput(emu, []byte(fmt.Sprintf("\x1b_Ga=t,f=100,i=10;%s\x1b\\", red)))
	if _, gfx := gt.snapshot(emu); gfx != nil {
		t.Fatalf("a=t should not display yet, got %+v", gfx)
	}

	// a=p displays stored image at (2, 1) with p=1, z=-1.
	gt.processOutput(emu, []byte("\x1b[2;3H\x1b_Ga=p,i=10,p=1,z=-1,C=1\x1b\\"))
	_, gfx := gt.snapshot(emu)
	if gfx == nil || gfx.X != 2 || gfx.Y != 1 || gfx.Width != 2 || gfx.Height != 1 {
		t.Fatalf("unexpected a=p placement: %+v", gfx)
	}

	// Store & place image 20 at (10, 5) with z=5.
	gt.processOutput(emu, []byte(fmt.Sprintf("\x1b[6;11H\x1b_Ga=T,f=100,i=20,p=2,z=5,C=1;%s\x1b\\", blue)))
	_, gfx = gt.snapshot(emu)
	if gfx == nil || gfx.X != 2 || gfx.Y != 1 || gfx.Width != 10 || gfx.Height != 5 {
		t.Fatalf("unexpected combined bounding box: %+v", gfx)
	}

	// Verify transparent gap between the two images!
	img, err := png.Decode(bytes.NewReader(gfx.PNG))
	if err != nil {
		t.Fatalf("decode composite: %v", err)
	}
	if gap := color.NRGBAModel.Convert(img.At(50, 50)); gap != (color.NRGBA{}) {
		t.Fatalf("expected fully transparent gap between placements, got %v", gap)
	}

	// d=z deletes z=5 (image 20), keeping image 10.
	gt.processOutput(emu, []byte("\x1b_Ga=d,d=z,z=5\x1b\\"))
	_, gfx = gt.snapshot(emu)
	if gfx == nil || gfx.X != 2 || gfx.Y != 1 || gfx.Width != 2 || gfx.Height != 1 {
		t.Fatalf("after d=z,z=5 expected only image 10, got %+v", gfx)
	}

	// Re-place image 20 at (10, 5) and test d=p (cell 1-based x=11, y=6).
	gt.processOutput(emu, []byte("\x1b[6;11H\x1b_Ga=p,i=20,p=2,C=1\x1b\\"))
	gt.processOutput(emu, []byte("\x1b_Ga=d,d=p,x=11,y=6\x1b\\"))
	_, gfx = gt.snapshot(emu)
	if gfx == nil || gfx.Width != 2 {
		t.Fatalf("after d=p expected only image 10, got %+v", gfx)
	}

	// Re-place image 20 and test d=x (column 11, 1-based).
	gt.processOutput(emu, []byte("\x1b[6;11H\x1b_Ga=p,i=20,p=2,C=1\x1b\\"))
	gt.processOutput(emu, []byte("\x1b_Ga=d,d=x,x=11\x1b\\"))
	_, gfx = gt.snapshot(emu)
	if gfx == nil || gfx.Width != 2 {
		t.Fatalf("after d=x expected only image 10, got %+v", gfx)
	}

	// Re-place image 20 and test d=y (row 6, 1-based).
	gt.processOutput(emu, []byte("\x1b[6;11H\x1b_Ga=p,i=20,p=2,C=1\x1b\\"))
	gt.processOutput(emu, []byte("\x1b_Ga=d,d=y,y=6\x1b\\"))
	_, gfx = gt.snapshot(emu)
	if gfx == nil || gfx.Width != 2 {
		t.Fatalf("after d=y expected only image 10, got %+v", gfx)
	}

	// Test d=c (at cursor: move cursor to row 2, col 3 -> 0-based (2, 1) which hits image 10).
	gt.processOutput(emu, []byte("\x1b[2;3H\x1b_Ga=d,d=c\x1b\\"))
	if _, gfx = gt.snapshot(emu); gfx != nil {
		t.Fatalf("after d=c expected nil, got %+v", gfx)
	}

	// Image 10 should still be stored (lowercase d=c kept resources), so a=p works again!
	gt.processOutput(emu, []byte("\x1b[1;1H\x1b_Ga=p,i=10,C=1\x1b\\"))
	if _, gfx = gt.snapshot(emu); gfx == nil {
		t.Fatal("expected lowercase d=c to keep image 10 cached for re-placement")
	}
	// Uppercase d=I deletes placement AND frees image 10.
	gt.processOutput(emu, []byte("\x1b_Ga=d,d=I,i=10\x1b\\"))
	gt.processOutput(emu, []byte("\x1b[1;1H\x1b_Ga=p,i=10,C=1\x1b\\"))
	if _, gfx = gt.snapshot(emu); gfx != nil {
		t.Fatalf("expected uppercase d=I to free image 10, got %+v", gfx)
	}
}

func TestGraphicsScrollClearAltScreenAndDownscale(t *testing.T) {
	emu, gt := newTestEmuAndGfx(t, 40, 10, 10, 20)
	green := base64.StdEncoding.EncodeToString(makeTestPNG(t, 20, 40, color.NRGBA{G: 255, A: 255}))

	// Place at row 5 (1-based row 6), height 2 rows -> Y=5..7.
	gt.processOutput(emu, []byte(fmt.Sprintf("\x1b[6;1H\x1b_Ga=T,f=100,i=1,C=1;%s\x1b\\", green)))
	_, gfx := gt.snapshot(emu)
	if gfx == nil || gfx.Y != 5 || gfx.Height != 2 {
		t.Fatalf("expected Y=5,H=2, got %+v", gfx)
	}

	// Move to bottom row and scroll up 3 lines -> placement shifts to Y=2!
	gt.processOutput(emu, []byte("\x1b[10;1H\n\n\n"))
	_, gfx = gt.snapshot(emu)
	if gfx == nil || gfx.Y != 2 || gfx.Height != 2 {
		t.Fatalf("after 3-line scroll expected Y=2,H=2, got %+v", gfx)
	}

	// Enter alt-screen -> main placement hidden.
	gt.processOutput(emu, []byte("\x1b[?1049h"))
	if _, gfx = gt.snapshot(emu); gfx != nil {
		t.Fatalf("expected nil on empty alt screen, got %+v", gfx)
	}
	// Exit alt-screen -> main placement restored at Y=2!
	gt.processOutput(emu, []byte("\x1b[?1049l"))
	_, gfx = gt.snapshot(emu)
	if gfx == nil || gfx.Y != 2 {
		t.Fatalf("expected restored main placement at Y=2, got %+v", gfx)
	}

	// Clear screen with CSI 2J -> disappears!
	gt.processOutput(emu, []byte("\x1b[2J"))
	if _, gfx = gt.snapshot(emu); gfx != nil {
		t.Fatalf("expected nil after CSI 2J, got %+v", gfx)
	}

	// Test downscaling large composite (>1280px).
	emuBig, gtBig := newTestEmuAndGfx(t, 80, 25, 32, 32)
	bigPNG := base64.StdEncoding.EncodeToString(makeTestPNG(t, 200, 100, color.NRGBA{R: 120, G: 130, B: 140, A: 255}))
	// 80 cells * 32px = 2560px wide, 25 cells * 32px = 800px tall -> downscales to 1280x400.
	gtBig.processOutput(emuBig, []byte(fmt.Sprintf("\x1b[1;1H\x1b_Ga=T,f=100,c=80,r=25,C=1;%s\x1b\\", bigPNG)))
	_, gfxBig := gtBig.snapshot(emuBig)
	if gfxBig == nil || gfxBig.Width != 80 || gfxBig.Height != 25 {
		t.Fatalf("unexpected big cell bounds: %+v", gfxBig)
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(gfxBig.PNG))
	if err != nil || cfg.Width != 1280 || cfg.Height != 400 {
		t.Fatalf("expected downscaled 1280x400 PNG, got %dx%d (err=%v)", cfg.Width, cfg.Height, err)
	}
}

func TestGraphicsUnicodePlaceholders(t *testing.T) {
	emu, gt := newTestEmuAndGfx(t, 30, 15, 10, 20)
	// Top half red, bottom half blue (20x40).
	img := image.NewNRGBA(image.Rect(0, 0, 20, 40))
	for y := 0; y < 40; y++ {
		c := color.NRGBA{R: 255, A: 255}
		if y >= 20 {
			c = color.NRGBA{B: 255, A: 255}
		}
		for x := 0; x < 20; x++ {
			img.SetNRGBA(x, y, c)
		}
	}
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, img); err != nil {
		t.Fatal(err)
	}
	b64 := base64.StdEncoding.EncodeToString(pngBuf.Bytes())

	// Create virtual placement U=1 with 32-bit ID = (1<<24) | 42 and placement ID = 7.
	imgID := (1 << 24) | 42
	gt.processOutput(emu, []byte(fmt.Sprintf("\x1b_Ga=T,f=100,U=1,i=%d,p=7,c=2,r=2;%s\x1b\\", imgID, b64)))
	// U=1 alone must not render until placeholder runes are written!
	if _, gfx := gt.snapshot(emu); gfx != nil {
		t.Fatalf("expected nil before placeholder runes written, got %+v", gfx)
	}

	// Write 2x2 Unicode placeholder grid at col 4, row 3 (1-based: row 4, col 5).
	// Use fg 24-bit RGB(0,0,42), underline color indexed 7, and MSB diacritic=1 on first cell of each row
	// + shorthand continuation cell (no diacritics) for second column!
	ph := string(ansikitty.Placeholder)
	r0 := string(ansikitty.Diacritic(0))
	r1 := string(ansikitty.Diacritic(1))
	c0 := string(ansikitty.Diacritic(0))
	msb1 := string(ansikitty.Diacritic(1))

	grid := fmt.Sprintf(
		"\x1b[38;2;0;0;42m\x1b[58;5;7m\x1b[4;5H%s%s%s%s%s\x1b[5;5H%s%s%s%s%s\x1b[0m",
		ph, r0, c0, msb1, ph,
		ph, r1, c0, msb1, ph,
	)
	gt.processOutput(emu, []byte(grid))

	_, gfx := gt.snapshot(emu)
	if gfx == nil {
		t.Fatal("expected composited graphic from U=1 Unicode placeholders")
	}
	if gfx.X != 4 || gfx.Y != 3 || gfx.Width != 2 || gfx.Height != 2 {
		t.Fatalf("unexpected U=1 bounds: %+v", gfx)
	}
	decoded, err := png.Decode(bytes.NewReader(gfx.PNG))
	if err != nil {
		t.Fatalf("decode U=1 composite: %v", err)
	}
	if top := color.NRGBAModel.Convert(decoded.At(5, 5)); top != (color.NRGBA{R: 255, A: 255}) {
		t.Fatalf("expected red top half, got %v", top)
	}
	if bot := color.NRGBAModel.Convert(decoded.At(5, 30)); bot != (color.NRGBA{B: 255, A: 255}) {
		t.Fatalf("expected blue bottom half, got %v", bot)
	}

	// Deleting image by ID clears U=1 rendering even if placeholder glyphs remain in cells.
	gt.processOutput(emu, []byte(fmt.Sprintf("\x1b_Ga=d,d=I,i=%d\x1b\\", imgID)))
	if _, gfx = gt.snapshot(emu); gfx != nil {
		t.Fatalf("expected nil after d=I on U=1 image, got %+v", gfx)
	}
}

func TestGraphicsPixelCapAndLRUEviction(t *testing.T) {
	emu, gt := newTestEmuAndGfx(t, 40, 20, 10, 20)

	// > 16M pixels raw image rejected without allocating.
	if _, err := decodeKittyImageData(kittyCmd{format: ansikitty.RGBA, imageWidth: 5000, imageHeight: 4000}, nil); err == nil {
		t.Fatal("expected >16M pixel image to be rejected")
	}

	// Configure tight 200-byte cache limit; each 5x5 RGBA image is 100 bytes.
	gt.maxCacheBytes = 200
	img5x5 := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{1, 2, 3, 255}, 5*5))

	gt.processOutput(emu, []byte(fmt.Sprintf("\x1b_Ga=t,f=32,s=5,v=5,i=1;%s\x1b\\", img5x5)))
	gt.processOutput(emu, []byte(fmt.Sprintf("\x1b_Ga=t,f=32,s=5,v=5,i=2;%s\x1b\\", img5x5)))
	// Touch image 1 via a=p so image 2 becomes least recently used (and unreferenced).
	gt.processOutput(emu, []byte("\x1b[1;1H\x1b_Ga=p,i=1,C=1\x1b\\"))
	// Insert image 3 (100 bytes) -> total would be 300 > 200, must evict image 2 (LRU) and keep image 1 + 3!
	gt.processOutput(emu, []byte(fmt.Sprintf("\x1b_Ga=t,f=32,s=5,v=5,i=3;%s\x1b\\", img5x5)))

	if _, ok := gt.images[2]; ok {
		t.Fatal("expected LRU image 2 to be evicted")
	}
	if _, ok := gt.images[1]; !ok {
		t.Fatal("expected recently used image 1 to be retained")
	}
	if _, ok := gt.images[3]; !ok {
		t.Fatal("expected newly stored image 3 to be retained")
	}
	if gt.usedBytes > gt.maxCacheBytes {
		t.Fatalf("usedBytes=%d exceeds maxCacheBytes=%d", gt.usedBytes, gt.maxCacheBytes)
	}
}

func TestAPCStreamSplitterUnterminatedRecoveryAndBufferRelease(t *testing.T) {
	emu, gt := newTestEmuAndGfx(t, 40, 10, 10, 20)

	// 1. Unterminated APC interrupted by CSI sequence (\x1b[32mPROMPT) must NOT
	// blackhole subsequent terminal output and must clear any pending upload.
	gt.processOutput(emu, []byte("\x1b_Ga=T,f=100,i=1,m=1;YWJj\x1b\\"))
	if gt.upload == nil {
		t.Fatal("expected pending upload before unterminated continuation")
	}
	gt.processOutput(emu, []byte("\x1b_Gm=1;ZGVm"))
	gt.processOutput(emu, []byte("\x1b[32mPROMPT\x1b[0m"))
	if !strings.Contains(emu.String(), "PROMPT") {
		t.Fatalf("expected PROMPT to render after interrupted APC, screen=%q", emu.String())
	}
	if gt.upload != nil {
		t.Fatal("expected pending upload to be cleared on APC abort")
	}

	// 2. Unterminated APC interrupted by CAN (0x18) or SUB (0x1a) recovers to ground.
	gt.processOutput(emu, []byte("\x1b_Ga=T,f=100;partial\x18AFTER_CAN\x1b_Ga=T;partial2\x1aAFTER_SUB"))
	screen := emu.String()
	if !strings.Contains(screen, "AFTER_CAN") || !strings.Contains(screen, "AFTER_SUB") {
		t.Fatalf("expected recovery after CAN/SUB, screen=%q", screen)
	}

	// 3. Unterminated APC interrupted by a brand-new \x1b_G... parses the new image cleanly.
	redPNG := base64.StdEncoding.EncodeToString(makeTestPNG(t, 20, 20, color.NRGBA{R: 255, A: 255}))
	gt.processOutput(emu, []byte("\x1b[2;1H\x1b_Ga=T,f=100;cut_off\x1b_Ga=T,f=100,i=9,C=1;"+redPNG+"\x1b\\"))
	if _, gfx := gt.snapshot(emu); gfx == nil {
		t.Fatal("expected new APC immediately following unterminated APC to render")
	}

	// 4. Large APC buffer (> 64 KiB) is released (not pinned) after completion.
	var sp apcStreamSplitter
	bigPayload := bytes.Repeat([]byte("A"), 128*1024)
	var gotLen int
	sp.feed(append(append([]byte("\x1b_G;"), bigPayload...), '\x1b', '\\'), func([]byte) {}, func(b []byte) { gotLen = len(b) }, nil)
	if gotLen != len(bigPayload)+1 {
		t.Fatalf("unexpected big APC length: %d", gotLen)
	}
	if cap(sp.buf) > 64*1024 {
		t.Fatalf("expected large APC buffer to be released, cap=%d", cap(sp.buf))
	}
}

func TestGraphicsAbandonedChunkedUploadRecovery(t *testing.T) {
	emu, gt := newTestEmuAndGfx(t, 40, 10, 10, 20)

	// Start a chunked m=1 upload (terminated with ST) that is abandoned before m=0 ever arrives.
	gt.processOutput(emu, []byte("\x1b_Ga=T,f=100,i=1,m=1;iVBORw0KGgo=\x1b\\"))
	if gt.upload == nil {
		t.Fatal("expected pending upload after m=1")
	}

	// A subsequent single-shot image (different ID) must discard the abandoned
	// upload and render cleanly instead of concatenating onto stale data.
	bluePNG := base64.StdEncoding.EncodeToString(makeTestPNG(t, 20, 20, color.NRGBA{B: 255, A: 255}))
	gt.processOutput(emu, []byte(fmt.Sprintf("\x1b[1;1H\x1b_Ga=T,f=100,i=2,C=1;%s\x1b\\", bluePNG)))
	if gt.upload != nil {
		t.Fatal("expected abandoned upload to be cleared after single-shot image")
	}
	_, gfx := gt.snapshot(emu)
	if gfx == nil {
		t.Fatal("expected single-shot image after abandoned m=1 to render")
	}
	decoded, err := png.Decode(bytes.NewReader(gfx.PNG))
	if err != nil {
		t.Fatalf("decode composite: %v", err)
	}
	if px := color.NRGBAModel.Convert(decoded.At(5, 5)); px != (color.NRGBA{B: 255, A: 255}) {
		t.Fatalf("expected blue pixel from recovered image, got %v", px)
	}

	// Also verify abandoned m=1 followed by a new single-shot for the SAME ID works.
	gt.processOutput(emu, []byte("\x1b_Ga=d,d=A\x1b\\"))
	gt.processOutput(emu, []byte("\x1b_Ga=T,f=100,i=2,m=1;STALE_CHUNK\x1b\\"))
	if gt.upload == nil {
		t.Fatal("expected pending upload after same-ID m=1")
	}
	greenPNG := base64.StdEncoding.EncodeToString(makeTestPNG(t, 20, 20, color.NRGBA{G: 255, A: 255}))
	gt.processOutput(emu, []byte(fmt.Sprintf("\x1b[1;1H\x1b_Ga=T,f=100,i=2,C=1;%s\x1b\\", greenPNG)))
	_, gfx = gt.snapshot(emu)
	if gfx == nil {
		t.Fatal("expected same-ID single-shot image after abandoned m=1 to render")
	}
	decoded, err = png.Decode(bytes.NewReader(gfx.PNG))
	if err != nil {
		t.Fatalf("decode composite: %v", err)
	}
	if px := color.NRGBAModel.Convert(decoded.At(5, 5)); px != (color.NRGBA{G: 255, A: 255}) {
		t.Fatalf("expected green pixel from same-ID recovered image, got %v", px)
	}
}
