package ghostty

import (
	"bytes"
	"cmp"
	"compress/zlib"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"math"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"charm.land/cvt"
	"github.com/charmbracelet/x/ansi"
	ansikitty "github.com/charmbracelet/x/ansi/kitty"
	"github.com/stonega/kitty-mobile/server/internal/backend"
	"golang.org/x/image/draw"
)

const (
	defaultCellWidthPx  = 10.0
	defaultCellHeightPx = 20.0

	maxGraphicsFileBytes     = 16 << 20 // 16 MiB max t=f / t=t file read
	maxGraphicsTransferBytes = 32 << 20 // 32 MiB max single APC or chunked transfer buffer
	maxGraphicsImagePixels   = 16 << 20 // 16M pixels, matching internal/kitty/graphics.go
	maxGraphicsImageDim      = 10000    // max width or height in pixels
	maxGraphicsCacheBytes    = 32 << 20 // 32 MiB LRU image cache per wrap session
	maxGraphicsPlacements    = 1024     // max active placements per wrap session
	maxGraphicsCompositePx   = 1280     // max composite PNG dimension, matching kitty/graphics.go
	maxGraphicsSpanCells     = 1000     // safety clamp for placement span in cells
)

var kittyDiacriticIndex map[rune]int

func init() {
	kittyDiacriticIndex = make(map[rune]int, 300)
	for i := 0; i < 512; i++ {
		r := ansikitty.Diacritic(i)
		if _, exists := kittyDiacriticIndex[r]; exists {
			break
		}
		kittyDiacriticIndex[r] = i
	}
}

type kittyCmd struct {
	action           byte
	format           int
	transmission     byte
	compression      byte
	id               int
	number           int
	placementID      int
	imageWidth       int
	imageHeight      int
	size             int
	offset           int
	more             bool
	hasMore          bool
	x, y, w, h       int
	offsetX, offsetY int
	cols, rows       int
	z                int
	virtualPlacement bool
	doNotMoveCursor  bool
	deleteMode       byte
	deleteResources  bool
	quiet            int
}

func parseKittyControl(ctrl string) (kittyCmd, bool) {
	var c kittyCmd
	if ctrl == "" {
		return c, true
	}
	for _, part := range strings.Split(ctrl, ",") {
		if part == "" {
			continue
		}
		k, v, ok := strings.Cut(part, "=")
		if !ok || v == "" {
			continue
		}
		switch k {
		case "a":
			c.action = v[0]
		case "t":
			c.transmission = v[0]
		case "o":
			c.compression = v[0]
		case "d":
			dm := v[0]
			if dm >= 'A' && dm <= 'Z' {
				c.deleteResources = true
				dm = dm + ('a' - 'A')
			}
			c.deleteMode = dm
		case "f":
			n, err := strconv.Atoi(v)
			if err != nil {
				return c, false
			}
			c.format = n
		case "i":
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 || int64(n) > math.MaxUint32 {
				return c, false
			}
			c.id = n
		case "I":
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 || int64(n) > math.MaxUint32 {
				return c, false
			}
			c.number = n
		case "p":
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 || int64(n) > math.MaxUint32 {
				return c, false
			}
			c.placementID = n
		case "s":
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 || n > maxGraphicsImageDim {
				return c, false
			}
			c.imageWidth = n
		case "v":
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 || n > maxGraphicsImageDim {
				return c, false
			}
			c.imageHeight = n
		case "S":
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 {
				return c, false
			}
			c.size = n
		case "O":
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 {
				return c, false
			}
			c.offset = n
		case "m":
			n, err := strconv.Atoi(v)
			if err != nil {
				return c, false
			}
			c.hasMore = true
			c.more = n == 1
		case "x":
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 {
				return c, false
			}
			c.x = n
		case "y":
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 {
				return c, false
			}
			c.y = n
		case "w":
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 {
				return c, false
			}
			c.w = n
		case "h":
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 {
				return c, false
			}
			c.h = n
		case "X":
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 {
				return c, false
			}
			c.offsetX = n
		case "Y":
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 {
				return c, false
			}
			c.offsetY = n
		case "c":
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 {
				return c, false
			}
			c.cols = n
		case "r":
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 {
				return c, false
			}
			c.rows = n
		case "z":
			n, err := strconv.Atoi(v)
			if err != nil {
				return c, false
			}
			c.z = n
		case "U":
			n, err := strconv.Atoi(v)
			if err != nil {
				return c, false
			}
			c.virtualPlacement = n == 1
		case "C":
			n, err := strconv.Atoi(v)
			if err != nil {
				return c, false
			}
			c.doNotMoveCursor = n == 1
		case "q":
			n, err := strconv.Atoi(v)
			if err == nil {
				c.quiet = n
			}
		}
	}
	return c, true
}

// apcState is the streaming parser state for intercepting \x1b_G...(\x1b\\|\x07).
type apcState uint8

const (
	apcGround apcState = iota
	apcEsc
	apcUnderscore
	apcInKitty
	apcInKittyEsc
)

// apcStreamSplitter splits raw PTY output into ordered non-Kitty bytes and
// Kitty Graphics Protocol APC payloads (the bytes after "\x1b_G" and before
// ST "\x1b\\" or BEL "\x07").
type apcStreamSplitter struct {
	state    apcState
	buf      []byte
	overflow bool
}

func (p *apcStreamSplitter) resetBuf() {
	if cap(p.buf) > 64*1024 {
		p.buf = nil
	} else {
		p.buf = p.buf[:0]
	}
	p.overflow = false
}

func (p *apcStreamSplitter) feed(chunk []byte, onText func([]byte), onAPC func([]byte), onAbort func()) {
	i := 0
	for i < len(chunk) {
		switch p.state {
		case apcGround:
			// Fast path: scan forward until we see "\x1b_G" or a trailing "\x1b"/"\x1b_"
			// that could begin an APC across the next Read boundary.
			start := i
			for i < len(chunk) {
				esc := bytes.IndexByte(chunk[i:], 0x1b)
				if esc < 0 {
					i = len(chunk)
					break
				}
				idx := i + esc
				if idx+1 >= len(chunk) {
					if idx > start {
						onText(chunk[start:idx])
					}
					p.state = apcEsc
					i = len(chunk)
					goto nextIter
				}
				if chunk[idx+1] != '_' {
					i = idx + 1
					continue
				}
				if idx+2 >= len(chunk) {
					if idx > start {
						onText(chunk[start:idx])
					}
					p.state = apcUnderscore
					i = len(chunk)
					goto nextIter
				}
				if chunk[idx+2] != 'G' {
					i = idx + 2
					continue
				}
				// Found "\x1b_G".
				if idx > start {
					onText(chunk[start:idx])
				}
				p.state = apcInKitty
				p.resetBuf()
				i = idx + 3
				goto nextIter
			}
			if i > start {
				onText(chunk[start:i])
			}

		case apcEsc:
			b := chunk[i]
			i++
			if b == '_' {
				p.state = apcUnderscore
			} else if b == 0x1b {
				onText([]byte{0x1b})
				p.state = apcEsc
			} else {
				onText([]byte{0x1b, b})
				p.state = apcGround
			}

		case apcUnderscore:
			b := chunk[i]
			i++
			if b == 'G' {
				p.state = apcInKitty
				p.resetBuf()
			} else if b == 0x1b {
				onText([]byte{0x1b, '_'})
				p.state = apcEsc
			} else {
				onText([]byte{0x1b, '_', b})
				p.state = apcGround
			}

		case apcInKitty:
			// Scan for ESC (0x1b), BEL (0x07), CAN (0x18), or SUB (0x1a).
			start := i
			for i < len(chunk) && chunk[i] != 0x1b && chunk[i] != 0x07 && chunk[i] != 0x18 && chunk[i] != 0x1a {
				i++
			}
			if i > start && !p.overflow {
				seg := chunk[start:i]
				if len(p.buf)+len(seg) > maxGraphicsTransferBytes {
					p.resetBuf()
					p.overflow = true
				} else {
					p.buf = append(p.buf, seg...)
				}
			}
			if i < len(chunk) {
				b := chunk[i]
				i++
				switch b {
				case 0x07:
					if !p.overflow {
						onAPC(p.buf)
					}
					p.resetBuf()
					p.state = apcGround
				case 0x18, 0x1a:
					// CAN/SUB aborts an unterminated APC per VT500.
					p.resetBuf()
					if onAbort != nil {
						onAbort()
					}
					p.state = apcGround
				default:
					p.state = apcInKittyEsc
				}
			}

		case apcInKittyEsc:
			b := chunk[i]
			i++
			if b == '\\' {
				if !p.overflow {
					onAPC(p.buf)
				}
				p.resetBuf()
				p.state = apcGround
			} else {
				// ESC followed by anything other than '\' aborts the
				// unterminated APC and re-dispatches ESC + b per VT500.
				p.resetBuf()
				if onAbort != nil {
					onAbort()
				}
				switch b {
				case '_':
					p.state = apcUnderscore
				case 0x1b:
					onText([]byte{0x1b})
					p.state = apcEsc
				default:
					onText([]byte{0x1b, b})
					p.state = apcGround
				}
			}
		}
	nextIter:
	}
}

type storedImage struct {
	key      int // >0 for explicit/assigned ID, <0 for anonymous image
	id       int // 0 if anonymous
	number   int
	img      *image.NRGBA
	size     int
	gen      uint64
	seq      uint64
	lastUsed uint64
	refs     int
}

type trackedPlacement struct {
	token       uint32
	img         *storedImage
	placementID int
	altScreen   bool
	src         image.Rectangle
	offsetX     int
	offsetY     int
	exactWCells float64
	exactHCells float64
	spanCols    int
	spanRows    int
	cellW       float64
	cellH       float64
	z           int
	seq         uint64
}

type virtualKey struct {
	imgID   int
	placeID int
}

type virtualPlacement struct {
	img     *storedImage
	placeID int
	src     image.Rectangle
	cols    int
	rows    int
	seq     uint64
}

type pendingUpload struct {
	cmd      kittyCmd
	b64Buf   []byte
	overflow bool
}

// graphicsTracker intercepts Kitty Graphics Protocol sequences on a Ghostty
// wrap session's PTY output stream, maintains an LRU-bounded decoded image
// cache, syncs regular placement scrolling/clearing with cvt.Emulator via
// 4-byte synthetic markers, scans cvt cells for U=1 Unicode placeholders, and
// composites visible placements into a bounding-box transparent PNG.
//
// All methods must be called while holding WrapSession.emuMu.
type graphicsTracker struct {
	splitter apcStreamSplitter

	cellW float64
	cellH float64

	maxCacheBytes int

	images     map[int]*storedImage
	usedBytes  int
	nextAutoID int
	imgSeq     uint64
	imgGen     uint64
	lruClock   uint64

	placements map[uint32]*trackedPlacement
	virtuals   map[virtualKey]*virtualPlacement
	nextToken  uint32
	placeSeq   uint64

	upload *pendingUpload

	// Cached composite output keyed by lightweight layout fingerprint.
	lastKey      [32]byte
	hasCachedKey bool
	revision     uint64
	cachedGfx    *backend.Graphics
}

func newGraphicsTracker(cellW, cellH float64) *graphicsTracker {
	if cellW <= 0 {
		cellW = defaultCellWidthPx
	}
	if cellH <= 0 {
		cellH = defaultCellHeightPx
	}
	return &graphicsTracker{
		cellW:         cellW,
		cellH:         cellH,
		maxCacheBytes: maxGraphicsCacheBytes,
		images:        make(map[int]*storedImage),
		placements:    make(map[uint32]*trackedPlacement),
		virtuals:      make(map[virtualKey]*virtualPlacement),
		nextToken:     1,
	}
}

func (g *graphicsTracker) setCellSize(cellW, cellH float64) {
	if cellW > 0 {
		g.cellW = cellW
	}
	if cellH > 0 {
		g.cellH = cellH
	}
}

func (g *graphicsTracker) touch(im *storedImage) {
	g.lruClock++
	im.lastUsed = g.lruClock
}

// processOutput feeds raw PTY output bytes into the APC splitter, updating emu
// and graphics state in exact chronological order.
func (g *graphicsTracker) processOutput(emu *cvt.Emulator, chunk []byte) {
	g.splitter.feed(
		chunk,
		func(text []byte) {
			if len(text) > 0 {
				_, _ = emu.Write(text)
			}
		},
		func(apc []byte) {
			g.handleAPC(emu, apc)
		},
		func() {
			g.upload = nil
		},
	)
}

func isContinuationChunk(prev, cur kittyCmd) bool {
	if cur.format != 0 || cur.transmission != 0 || cur.imageWidth != 0 || cur.imageHeight != 0 || cur.compression != 0 {
		return false
	}
	if cur.id != 0 && cur.id != prev.id {
		return false
	}
	if cur.number != 0 && cur.number != prev.number {
		return false
	}
	if cur.action == 0 {
		return true
	}
	return cur.hasMore && cur.action == prev.action
}

func (g *graphicsTracker) handleAPC(emu *cvt.Emulator, body []byte) {
	ctrlBytes, payloadBytes, _ := bytes.Cut(body, []byte{';'})
	cmd, ok := parseKittyControl(string(ctrlBytes))
	if !ok {
		return
	}
	if cmd.id != 0 && cmd.number != 0 {
		return
	}

	// Query does not mutate state or interfere with an in-progress upload.
	if cmd.action == ansikitty.Query {
		return
	}

	// Continue an in-progress chunked upload only if this chunk is genuinely a
	// continuation; otherwise abandon the stale upload so a new single-shot or
	// chunked transfer is never poisoned by an interrupted m=1 stream.
	if g.upload != nil {
		if isContinuationChunk(g.upload.cmd, cmd) {
			g.continueUpload(emu, cmd, payloadBytes)
			return
		}
		g.upload = nil
	}

	switch cmd.action {
	case 0, ansikitty.Transmit, ansikitty.TransmitAndPut:
		if cmd.action == 0 {
			cmd.action = ansikitty.Transmit
		}
		g.startUpload(emu, cmd, payloadBytes)
	case ansikitty.Put:
		g.handlePut(emu, cmd)
	case ansikitty.Delete:
		g.upload = nil
		g.handleDelete(emu, cmd)
	}
}

func (g *graphicsTracker) startUpload(emu *cvt.Emulator, cmd kittyCmd, payload []byte) {
	if cmd.format == 0 {
		cmd.format = ansikitty.RGBA
	}
	if cmd.transmission == 0 {
		cmd.transmission = ansikitty.Direct
	}
	switch cmd.transmission {
	case ansikitty.Direct, ansikitty.File, ansikitty.TempFile:
	default:
		return
	}
	switch cmd.format {
	case ansikitty.PNG, ansikitty.RGB, ansikitty.RGBA:
	default:
		return
	}
	if cmd.compression != 0 && cmd.compression != ansikitty.Zlib {
		return
	}

	u := &pendingUpload{cmd: cmd}
	g.appendUploadPayload(u, payload)
	if cmd.more {
		g.upload = u
		return
	}
	g.finishUpload(emu, u)
}

func (g *graphicsTracker) continueUpload(emu *cvt.Emulator, cmd kittyCmd, payload []byte) {
	u := g.upload
	g.appendUploadPayload(u, payload)
	if cmd.more {
		return
	}
	g.upload = nil
	g.finishUpload(emu, u)
}

func (g *graphicsTracker) appendUploadPayload(u *pendingUpload, payload []byte) {
	if u.overflow || len(payload) == 0 {
		return
	}
	// Strip whitespace and internal padding so chunks split at any offset
	// decode cleanly once assembled.
	for _, b := range payload {
		if b == '\r' || b == '\n' || b == ' ' || b == '\t' || b == '=' {
			continue
		}
		if len(u.b64Buf) >= maxGraphicsTransferBytes {
			u.overflow = true
			u.b64Buf = nil
			return
		}
		u.b64Buf = append(u.b64Buf, b)
	}
}

func (g *graphicsTracker) finishUpload(emu *cvt.Emulator, u *pendingUpload) {
	if u == nil || u.overflow {
		return
	}
	decoded, err := base64.RawStdEncoding.DecodeString(string(u.b64Buf))
	if err != nil {
		return
	}

	cmd := u.cmd
	var rawData []byte
	switch cmd.transmission {
	case ansikitty.Direct:
		rawData = decoded
	case ansikitty.File, ansikitty.TempFile:
		filePath := string(decoded)
		rawData, err = readGraphicsFileSafe(filePath, cmd.offset, cmd.size)
		if err != nil {
			return
		}
	default:
		return
	}

	nrgba, err := decodeKittyImageData(cmd, rawData)
	if err != nil || nrgba == nil {
		return
	}

	im := g.storeImage(emu, cmd.id, cmd.number, nrgba)
	if im == nil {
		return
	}
	if cmd.action == ansikitty.TransmitAndPut {
		g.placeImage(emu, cmd, im)
	}
}

func decodeKittyImageData(cmd kittyCmd, data []byte) (*image.NRGBA, error) {
	isPNG := cmd.format == ansikitty.PNG
	bpp := 4
	if cmd.format == ansikitty.RGB {
		bpp = 3
	}

	var want int64
	if !isPNG {
		if cmd.imageWidth <= 0 || cmd.imageHeight <= 0 {
			return nil, errors.New("missing raw image dimensions")
		}
		pixels := int64(cmd.imageWidth) * int64(cmd.imageHeight)
		if pixels <= 0 || pixels > maxGraphicsImagePixels {
			return nil, errors.New("image pixel count exceeds limit")
		}
		want = pixels * int64(bpp)
	}

	if cmd.compression == ansikitty.Zlib {
		limit := want
		if isPNG {
			limit = maxGraphicsFileBytes
		}
		zr, err := zlib.NewReader(bytes.NewReader(data))
		if err != nil {
			return nil, err
		}
		inflated, err := io.ReadAll(io.LimitReader(zr, limit+1))
		_ = zr.Close()
		if err != nil {
			return nil, err
		}
		if int64(len(inflated)) > limit {
			return nil, errors.New("zlib payload exceeds limit")
		}
		data = inflated
	}

	if isPNG {
		cfg, err := png.DecodeConfig(bytes.NewReader(data))
		if err != nil {
			return nil, err
		}
		if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > maxGraphicsImageDim || cfg.Height > maxGraphicsImageDim {
			return nil, errors.New("invalid PNG dimensions")
		}
		if int64(cfg.Width)*int64(cfg.Height) > maxGraphicsImagePixels {
			return nil, errors.New("PNG pixel count exceeds limit")
		}
		src, err := png.Decode(bytes.NewReader(data))
		if err != nil {
			return nil, err
		}
		if n, ok := src.(*image.NRGBA); ok {
			if n.Rect.Min == (image.Point{}) {
				return n, nil
			}
		}
		b := src.Bounds()
		dst := image.NewNRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
		draw.Draw(dst, dst.Rect, src, b.Min, draw.Src)
		return dst, nil
	}

	if int64(len(data)) != want {
		return nil, fmt.Errorf("raw data size mismatch: got %d, want %d", len(data), want)
	}
	w, h := cmd.imageWidth, cmd.imageHeight
	if bpp == 4 {
		pix := make([]byte, len(data))
		copy(pix, data)
		return &image.NRGBA{Pix: pix, Stride: 4 * w, Rect: image.Rect(0, 0, w, h)}, nil
	}
	dst := image.NewNRGBA(image.Rect(0, 0, w, h))
	for i, j := 0, 0; i < len(dst.Pix); i, j = i+4, j+3 {
		dst.Pix[i] = data[j]
		dst.Pix[i+1] = data[j+1]
		dst.Pix[i+2] = data[j+2]
		dst.Pix[i+3] = 0xff
	}
	return dst, nil
}

func (g *graphicsTracker) allocFreeID() int {
	for {
		g.nextAutoID++
		if g.nextAutoID <= 0 {
			g.nextAutoID = 1
		}
		if _, exists := g.images[g.nextAutoID]; !exists {
			return g.nextAutoID
		}
	}
}

func (g *graphicsTracker) findByNumber(number int) *storedImage {
	var newest *storedImage
	for _, im := range g.images {
		if im.number == number && (newest == nil || im.seq > newest.seq) {
			newest = im
		}
	}
	return newest
}

func (g *graphicsTracker) storeImage(emu *cvt.Emulator, id, number int, img *image.NRGBA) *storedImage {
	if img == nil {
		return nil
	}
	size := len(img.Pix)
	if size <= 0 {
		return nil
	}
	if size > g.maxCacheBytes {
		return nil
	}

	if id == 0 && number != 0 {
		id = g.allocFreeID()
	}

	if id != 0 {
		if old, exists := g.images[id]; exists {
			g.removeImageAndPlacements(emu, old)
		}
	}

	g.imgSeq++
	g.imgGen++
	key := id
	if key == 0 {
		key = -int(g.imgSeq)
	}
	im := &storedImage{
		key:    key,
		id:     id,
		number: number,
		img:    img,
		size:   size,
		gen:    g.imgGen,
		seq:    g.imgSeq,
	}
	g.touch(im)
	g.images[key] = im
	g.usedBytes += size
	g.evictLRU(emu, im)
	return im
}

func (g *graphicsTracker) evictLRU(emu *cvt.Emulator, protect *storedImage) {
	for g.usedBytes > g.maxCacheBytes {
		var victim *storedImage
		for _, cand := range g.images {
			if cand == protect {
				continue
			}
			if victim == nil {
				victim = cand
				continue
			}
			// Prefer evicting unreferenced images first, then least recently used.
			candRef := min(cand.refs, 1)
			vicRef := min(victim.refs, 1)
			if cmp.Or(cmp.Compare(candRef, vicRef), cmp.Compare(cand.lastUsed, victim.lastUsed)) < 0 {
				victim = cand
			}
		}
		if victim == nil {
			break
		}
		g.removeImageAndPlacements(emu, victim)
	}
}

func (g *graphicsTracker) freeImage(im *storedImage) {
	if im == nil {
		return
	}
	if cur, ok := g.images[im.key]; ok && cur == im {
		delete(g.images, im.key)
		g.usedBytes -= im.size
		if g.usedBytes < 0 {
			g.usedBytes = 0
		}
	}
}

func (g *graphicsTracker) removeImageAndPlacements(emu *cvt.Emulator, im *storedImage) {
	if im == nil {
		return
	}
	for tok, tp := range g.placements {
		if tp.img == im {
			delete(g.placements, tok)
			if im.refs > 0 {
				im.refs--
			}
			g.deleteMarkerFromEmu(emu, tok)
		}
	}
	for vk, vp := range g.virtuals {
		if vp.img == im {
			delete(g.virtuals, vk)
			if im.refs > 0 {
				im.refs--
			}
		}
	}
	g.freeImage(im)
}

func (g *graphicsTracker) handlePut(emu *cvt.Emulator, cmd kittyCmd) {
	if cmd.id == 0 && cmd.number == 0 {
		return
	}
	var im *storedImage
	if cmd.id != 0 {
		im = g.images[cmd.id]
	} else {
		im = g.findByNumber(cmd.number)
	}
	if im == nil {
		return
	}
	g.placeImage(emu, cmd, im)
}

func (g *graphicsTracker) computeSrcRect(cmd kittyCmd, bounds image.Rectangle) image.Rectangle {
	w := cmd.w
	if w <= 0 {
		w = bounds.Dx()
	}
	h := cmd.h
	if h <= 0 {
		h = bounds.Dy()
	}
	x := min(cmd.x, bounds.Max.X)
	y := min(cmd.y, bounds.Max.Y)
	return image.Rect(x, y, x+min(w, bounds.Dx()), y+min(h, bounds.Dy())).Intersect(bounds)
}

func (g *graphicsTracker) computePlacementCells(src image.Rectangle, cmd kittyCmd) (exactW, exactH float64, spanCols, spanRows, ox, oy int) {
	cw := g.cellW
	ch := g.cellH
	if cw <= 0 {
		cw = defaultCellWidthPx
	}
	if ch <= 0 {
		ch = defaultCellHeightPx
	}
	maxOX := max(0, int(math.Floor(cw))-1)
	maxOY := max(0, int(math.Floor(ch))-1)
	ox = min(max(0, cmd.offsetX), maxOX)
	oy = min(max(0, cmd.offsetY), maxOY)

	sw := float64(src.Dx())
	sh := float64(src.Dy())
	cols := min(cmd.cols, maxGraphicsSpanCells)
	rows := min(cmd.rows, maxGraphicsSpanCells)

	switch {
	case cols > 0 && rows > 0:
		exactW = float64(cols)
		exactH = float64(rows)
		spanCols = cols
		spanRows = rows
	case cols > 0:
		exactW = float64(cols)
		exactH = (exactW * cw * (sh / sw)) / ch
		spanCols = cols
		spanRows = max(1, int(math.Ceil(exactH+float64(oy)/ch)))
	case rows > 0:
		exactH = float64(rows)
		exactW = (exactH * ch * (sw / sh)) / cw
		spanCols = max(1, int(math.Ceil(exactW+float64(ox)/cw)))
		spanRows = rows
	default:
		exactW = sw / cw
		exactH = sh / ch
		spanCols = max(1, int(math.Ceil((sw+float64(ox))/cw)))
		spanRows = max(1, int(math.Ceil((sh+float64(oy))/ch)))
	}
	spanCols = min(max(1, spanCols), maxGraphicsSpanCells)
	spanRows = min(max(1, spanRows), maxGraphicsSpanCells)
	return exactW, exactH, spanCols, spanRows, ox, oy
}

func (g *graphicsTracker) placeImage(emu *cvt.Emulator, cmd kittyCmd, im *storedImage) {
	src := g.computeSrcRect(cmd, im.img.Bounds())
	if src.Empty() {
		return
	}
	g.touch(im)

	// Virtual placement (U=1) for Unicode placeholders: store metadata only,
	// do not draw directly or move the cursor.
	if cmd.virtualPlacement {
		if im.id == 0 {
			return
		}
		vk := virtualKey{imgID: im.id, placeID: cmd.placementID}
		if old, exists := g.virtuals[vk]; exists {
			if old.img.refs > 0 {
				old.img.refs--
			}
		}
		g.placeSeq++
		g.virtuals[vk] = &virtualPlacement{
			img:     im,
			placeID: cmd.placementID,
			src:     src,
			cols:    min(cmd.cols, maxGraphicsSpanCells),
			rows:    min(cmd.rows, maxGraphicsSpanCells),
			seq:     g.placeSeq,
		}
		im.refs++
		return
	}

	curAlt := emu.IsAltScreen()
	// Replacing an existing (img, placementID) placement on the same screen.
	if im.id != 0 && cmd.placementID != 0 {
		for tok, existing := range g.placements {
			if existing.img == im && existing.placementID == cmd.placementID && existing.altScreen == curAlt {
				delete(g.placements, tok)
				if im.refs > 0 {
					im.refs--
				}
				g.deleteMarkerFromEmu(emu, tok)
				break
			}
		}
	}

	exactW, exactH, spanCols, spanRows, ox, oy := g.computePlacementCells(src, cmd)

	token := g.nextToken
	g.nextToken++
	if g.nextToken == 0 || g.nextToken >= 0x7fffffff {
		g.nextToken = 1
	}

	g.placeSeq++
	tp := &trackedPlacement{
		token:       token,
		img:         im,
		placementID: cmd.placementID,
		altScreen:   curAlt,
		src:         src,
		offsetX:     ox,
		offsetY:     oy,
		exactWCells: exactW,
		exactHCells: exactH,
		spanCols:    spanCols,
		spanRows:    spanRows,
		cellW:       g.cellW,
		cellH:       g.cellH,
		z:           cmd.z,
		seq:         g.placeSeq,
	}
	g.placements[token] = tp
	im.refs++

	g.emitMarkerToEmu(emu, tp, cmd.doNotMoveCursor)
	g.trimPlacements(emu)
}

func (g *graphicsTracker) trimPlacements(emu *cvt.Emulator) {
	for len(g.placements) > maxGraphicsPlacements {
		var oldestTok uint32
		var oldest *trackedPlacement
		for tok, tp := range g.placements {
			if oldest == nil || tp.seq < oldest.seq {
				oldestTok = tok
				oldest = tp
			}
		}
		if oldest == nil {
			break
		}
		delete(g.placements, oldestTok)
		if oldest.img.refs > 0 {
			oldest.img.refs--
		}
		if oldest.img.refs == 0 && oldest.img.id == 0 {
			g.freeImage(oldest.img)
		}
		g.deleteMarkerFromEmu(emu, oldestTok)
	}
}

func (g *graphicsTracker) emitMarkerToEmu(emu *cvt.Emulator, tp *trackedPlacement, doNotMoveCursor bool) {
	if emu == nil || tp == nil {
		return
	}
	var pix [4]byte
	binary.BigEndian.PutUint32(pix[:], tp.token)
	b64 := base64.StdEncoding.EncodeToString(pix[:])
	var sb strings.Builder
	fmt.Fprintf(&sb, "\x1b_Ga=T,f=32,s=1,v=1,i=%d,c=%d,r=%d,z=%d,q=2",
		tp.token, tp.spanCols, tp.spanRows, tp.z)
	if tp.offsetX > 0 {
		fmt.Fprintf(&sb, ",X=%d", tp.offsetX)
	}
	if tp.offsetY > 0 {
		fmt.Fprintf(&sb, ",Y=%d", tp.offsetY)
	}
	if doNotMoveCursor {
		sb.WriteString(",C=1")
	}
	sb.WriteByte(';')
	sb.WriteString(b64)
	sb.WriteString("\x1b\\")
	_, _ = emu.WriteString(sb.String())
}

func (g *graphicsTracker) deleteMarkerFromEmu(emu *cvt.Emulator, token uint32) {
	if emu == nil || token == 0 {
		return
	}
	_, _ = emu.WriteString(fmt.Sprintf("\x1b_Ga=d,d=I,i=%d,q=2\x1b\\", token))
}

func markerTokenFromImage(img image.Image) (uint32, bool) {
	nrgba, ok := img.(*image.NRGBA)
	if !ok || len(nrgba.Pix) < 4 {
		return 0, false
	}
	return binary.BigEndian.Uint32(nrgba.Pix[:4]), true
}

// syncActiveMarkers returns live cvt marker bounds for the currently active
// screen and prunes any tracked placements on that screen that have scrolled
// off or been cleared (e.g. CSI 2J / 3J / RIS).
func (g *graphicsTracker) syncActiveMarkers(emu *cvt.Emulator) map[uint32]cvt.ImagePlacement {
	if emu == nil {
		return nil
	}
	emuImgs := emu.Images()
	live := make(map[uint32]cvt.ImagePlacement, len(emuImgs))
	for _, ip := range emuImgs {
		if tok, ok := markerTokenFromImage(ip.Image); ok {
			live[tok] = ip
		}
	}

	curAlt := emu.IsAltScreen()
	for tok, tp := range g.placements {
		if tp.altScreen != curAlt {
			continue
		}
		if _, ok := live[tok]; !ok {
			delete(g.placements, tok)
			if tp.img.refs > 0 {
				tp.img.refs--
			}
			if tp.img.refs == 0 && tp.img.id == 0 {
				g.freeImage(tp.img)
			}
		}
	}
	return live
}

func (g *graphicsTracker) handleDelete(emu *cvt.Emulator, cmd kittyCmd) {
	live := g.syncActiveMarkers(emu)
	curAlt := emu.IsAltScreen()
	mode := cmd.deleteMode
	if mode == 0 {
		mode = ansikitty.DeleteAll
	}

	var targetImg *storedImage
	switch mode {
	case ansikitty.DeleteID:
		if cmd.id == 0 {
			return
		}
		targetImg = g.images[cmd.id]
	case ansikitty.DeleteNumber:
		if cmd.number == 0 {
			return
		}
		targetImg = g.findByNumber(cmd.number)
	}

	pt := image.Pt(cmd.x-1, cmd.y-1)
	if mode == ansikitty.DeleteCursor {
		pos := emu.CursorPosition()
		pt = image.Pt(pos.X, pos.Y)
	}

	matchImage := func(im *storedImage) bool {
		switch mode {
		case ansikitty.DeleteID, ansikitty.DeleteNumber:
			return im == targetImg
		case ansikitty.DeleteRange:
			return im.id != 0 && cmd.x <= im.id && im.id <= cmd.y
		default:
			return false
		}
	}

	affectedImgs := make(map[*storedImage]bool)
	deleteAllOnScreen := mode == ansikitty.DeleteAll

	for tok, tp := range g.placements {
		if tp.altScreen != curAlt && mode != ansikitty.DeleteID && mode != ansikitty.DeleteNumber && mode != ansikitty.DeleteRange {
			continue
		}
		ip, isLive := live[tok]
		matched := false
		switch mode {
		case ansikitty.DeleteAll:
			matched = tp.altScreen == curAlt
		case ansikitty.DeleteID, ansikitty.DeleteNumber:
			matched = tp.img == targetImg && (cmd.placementID == 0 || tp.placementID == cmd.placementID)
		case ansikitty.DeleteRange:
			matched = matchImage(tp.img)
		case ansikitty.DeleteCursor, ansikitty.DeleteCell:
			matched = isLive && pt.In(ip.Bounds)
		case ansikitty.DeleteCellZ:
			matched = isLive && pt.In(ip.Bounds) && tp.z == cmd.z
		case ansikitty.DeleteColumn:
			matched = isLive && ip.Bounds.Min.X <= pt.X && pt.X < ip.Bounds.Max.X
		case ansikitty.DeleteRow:
			matched = isLive && ip.Bounds.Min.Y <= pt.Y && pt.Y < ip.Bounds.Max.Y
		case ansikitty.DeleteZ:
			matched = isLive && tp.z == cmd.z
		}
		if matched {
			delete(g.placements, tok)
			if tp.img.refs > 0 {
				tp.img.refs--
			}
			affectedImgs[tp.img] = true
			if !deleteAllOnScreen {
				g.deleteMarkerFromEmu(emu, tok)
			}
		}
	}

	if deleteAllOnScreen {
		_, _ = emu.WriteString("\x1b_Ga=d,d=A,q=2\x1b\\")
	}

	// Also delete matching virtual placements (for U=1 Unicode placeholders).
	for vk, vp := range g.virtuals {
		matched := false
		switch mode {
		case ansikitty.DeleteAll:
			matched = true
		case ansikitty.DeleteID, ansikitty.DeleteNumber:
			matched = vp.img == targetImg && (cmd.placementID == 0 || vp.placeID == cmd.placementID)
		case ansikitty.DeleteRange:
			matched = matchImage(vp.img)
		}
		if matched {
			delete(g.virtuals, vk)
			if vp.img.refs > 0 {
				vp.img.refs--
			}
			affectedImgs[vp.img] = true
		}
	}

	if cmd.deleteResources {
		switch mode {
		case ansikitty.DeleteAll:
			for _, im := range g.images {
				if im.refs == 0 {
					g.freeImage(im)
				}
			}
		case ansikitty.DeleteID, ansikitty.DeleteNumber:
			if targetImg != nil && cmd.placementID == 0 && targetImg.refs == 0 {
				g.freeImage(targetImg)
			}
		case ansikitty.DeleteRange:
			for _, im := range g.images {
				if matchImage(im) && im.refs == 0 {
					g.freeImage(im)
				}
			}
		default:
			for im := range affectedImgs {
				if im.refs == 0 {
					g.freeImage(im)
				}
			}
		}
	} else {
		// Anonymous images with 0 placements can never be referenced again.
		for im := range affectedImgs {
			if im.refs == 0 && im.id == 0 {
				g.freeImage(im)
			}
		}
	}
}

type renderLayer struct {
	img       *storedImage
	src       image.Rectangle
	visLeft   float64
	visTop    float64
	visRight  float64
	visBottom float64
	z         int
	seq       uint64
}

// snapshot computes (or returns the cached) composite transparent PNG overlay
// for all currently visible regular and U=1 Unicode placeholder placements.
func (g *graphicsTracker) snapshot(emu *cvt.Emulator) (uint64, *backend.Graphics) {
	if emu == nil {
		return g.revision, nil
	}
	if len(g.placements) == 0 && len(g.virtuals) == 0 && len(g.images) == 0 {
		if g.cachedGfx != nil {
			g.revision++
			g.cachedGfx = nil
			g.hasCachedKey = false
		}
		return g.revision, nil
	}

	screenCols := emu.Width()
	screenRows := emu.Height()
	if screenCols <= 0 || screenRows <= 0 {
		return g.revision, nil
	}

	layers := g.collectVisibleLayers(emu, screenCols, screenRows)
	if len(layers) == 0 {
		if g.cachedGfx != nil {
			g.revision++
			g.cachedGfx = nil
			g.hasCachedKey = false
		}
		return g.revision, nil
	}

	slices.SortStableFunc(layers, func(a, b renderLayer) int {
		return cmp.Or(cmp.Compare(a.z, b.z), cmp.Compare(a.seq, b.seq))
	})

	key := g.layoutFingerprint(screenCols, screenRows, layers)
	if g.hasCachedKey && key == g.lastKey && g.cachedGfx != nil {
		return g.revision, g.cachedGfx
	}

	gfx := g.compositeLayers(layers)
	g.lastKey = key
	g.hasCachedKey = true
	g.revision++
	g.cachedGfx = gfx
	return g.revision, gfx
}

func (g *graphicsTracker) collectVisibleLayers(emu *cvt.Emulator, screenCols, screenRows int) []renderLayer {
	live := g.syncActiveMarkers(emu)
	var layers []renderLayer

	maxX := float64(screenCols)
	maxY := float64(screenRows)

	for tok, ip := range live {
		tp, ok := g.placements[tok]
		if !ok || tp.img == nil || tp.img.img == nil {
			continue
		}
		cw := tp.cellW
		ch := tp.cellH
		if cw <= 0 {
			cw = g.cellW
		}
		if ch <= 0 {
			ch = g.cellH
		}

		left := float64(ip.Bounds.Min.X) + float64(tp.offsetX)/cw
		top := float64(ip.Bounds.Min.Y) + float64(tp.offsetY)/ch
		right := left + tp.exactWCells
		bottom := top + tp.exactHCells

		layer, visible := clipLayerToScreen(tp.img, tp.src, left, top, right, bottom, maxX, maxY, tp.z, tp.seq)
		if visible {
			g.touch(tp.img)
			layers = append(layers, layer)
		}
	}

	// Scan viewport cells for Kitty Unicode placeholders (\U0010eeee).
	if len(g.virtuals) > 0 || len(g.images) > 0 {
		uLayers := g.scanUnicodePlaceholders(emu, screenCols, screenRows)
		layers = append(layers, uLayers...)
	}

	return layers
}

func clipLayerToScreen(
	im *storedImage,
	src image.Rectangle,
	left, top, right, bottom float64,
	maxX, maxY float64,
	z int,
	seq uint64,
) (renderLayer, bool) {
	if right <= left || bottom <= top || src.Empty() {
		return renderLayer{}, false
	}
	visLeft := math.Max(0, left)
	visTop := math.Max(0, top)
	visRight := math.Min(maxX, right)
	visBottom := math.Min(maxY, bottom)
	if visRight <= visLeft || visBottom <= visTop {
		return renderLayer{}, false
	}

	totalW := right - left
	totalH := bottom - top
	srcW := float64(src.Dx())
	srcH := float64(src.Dy())

	sMinX := src.Min.X + int(math.Floor(((visLeft-left)/totalW)*srcW))
	sMaxX := src.Min.X + int(math.Ceil(((visRight-left)/totalW)*srcW))
	sMinY := src.Min.Y + int(math.Floor(((visTop-top)/totalH)*srcH))
	sMaxY := src.Min.Y + int(math.Ceil(((visBottom-top)/totalH)*srcH))

	clippedSrc := image.Rect(sMinX, sMinY, sMaxX, sMaxY).Intersect(src)
	if clippedSrc.Empty() {
		return renderLayer{}, false
	}
	return renderLayer{
		img:       im,
		src:       clippedSrc,
		visLeft:   visLeft,
		visTop:    visTop,
		visRight:  visRight,
		visBottom: visBottom,
		z:         z,
		seq:       seq,
	}, true
}

func colorToUint24(c color.Color) (uint32, bool) {
	if c == nil {
		return 0, false
	}
	switch v := c.(type) {
	case ansi.BasicColor:
		return uint32(v), true
	case ansi.IndexedColor:
		return uint32(v), true
	case ansi.RGBColor:
		return (uint32(v.R) << 16) | (uint32(v.G) << 8) | uint32(v.B), true
	case color.RGBA:
		return (uint32(v.R) << 16) | (uint32(v.G) << 8) | uint32(v.B), true
	case color.NRGBA:
		return (uint32(v.R) << 16) | (uint32(v.G) << 8) | uint32(v.B), true
	default:
		r, gr, b, _ := c.RGBA()
		return (uint32(r>>8) << 16) | (uint32(gr>>8) << 8) | uint32(b>>8), true
	}
}

type placeholderCell struct {
	imgID   int
	low24   uint32
	placeID int
	hasRow  bool
	srcRow  int
	hasCol  bool
	srcCol  int
	hasMSB  bool
}

func parsePlaceholderCell(content string, fg, ul color.Color) (placeholderCell, bool) {
	if content == "" {
		return placeholderCell{}, false
	}
	first, size := utf8.DecodeRuneInString(content)
	if first != ansikitty.Placeholder {
		return placeholderCell{}, false
	}
	low24, ok := colorToUint24(fg)
	if !ok {
		return placeholderCell{}, false
	}
	placeID, _ := colorToUint24(ul)

	var (
		hasRow, hasCol, hasMSB bool
		srcRow, srcCol         int
		msb                    uint32
		diacIdx                int
	)
	rest := content[size:]
	for len(rest) > 0 {
		r, n := utf8.DecodeRuneInString(rest)
		rest = rest[n:]
		idx, ok := kittyDiacriticIndex[r]
		if !ok {
			continue
		}
		switch diacIdx {
		case 0:
			hasRow = true
			srcRow = idx
		case 1:
			hasCol = true
			srcCol = idx
		case 2:
			hasMSB = true
			msb = uint32(idx)
		}
		diacIdx++
	}

	fullID := (msb << 24) | low24
	if fullID == 0 {
		return placeholderCell{}, false
	}
	return placeholderCell{
		imgID:   int(fullID),
		low24:   low24,
		placeID: int(placeID),
		hasRow:  hasRow,
		srcRow:  srcRow,
		hasCol:  hasCol,
		srcCol:  srcCol,
		hasMSB:  hasMSB,
	}, true
}

type placeholderRun struct {
	imgID   int
	low24   uint32
	placeID int
	x       int
	y       int
	w       int
	srcRow  int
	srcCol  int
}

type placeholderBlock struct {
	imgID   int
	placeID int
	x       int
	y       int
	w       int
	h       int
	srcRow  int
	srcCol  int
}

func (g *graphicsTracker) scanUnicodePlaceholders(emu *cvt.Emulator, screenCols, screenRows int) []renderLayer {
	var runs []placeholderRun
	for y := 0; y < screenRows; y++ {
		var cur *placeholderRun
		for x := 0; x < screenCols; x++ {
			cell := emu.CellAt(x, y)
			if cell == nil || cell.Content == "" {
				cur = nil
				continue
			}
			pc, ok := parsePlaceholderCell(cell.Content, cell.Style.Fg, cell.Style.UnderlineColor)
			if !ok {
				cur = nil
				continue
			}
			sameID := cur != nil && ((pc.hasMSB && cur.imgID == pc.imgID) || (!pc.hasMSB && cur.low24 == pc.low24))
			if cur != nil &&
				sameID &&
				cur.placeID == pc.placeID &&
				cur.x+cur.w == x &&
				((!pc.hasRow && !pc.hasCol) ||
					(pc.hasRow && pc.srcRow == cur.srcRow && (!pc.hasCol || pc.srcCol == cur.srcCol+cur.w))) {
				cur.w++
				continue
			}
			r := placeholderRun{
				imgID:   pc.imgID,
				low24:   pc.low24,
				placeID: pc.placeID,
				x:       x,
				y:       y,
				w:       1,
				srcRow:  pc.srcRow,
				srcCol:  pc.srcCol,
			}
			runs = append(runs, r)
			cur = &runs[len(runs)-1]
		}
	}
	if len(runs) == 0 {
		return nil
	}

	// Merge contiguous vertical rows with identical x, width, imgID, placeID,
	// srcCol, and consecutive srcRow into rectangular blocks.
	var blocks []placeholderBlock
	for _, r := range runs {
		merged := false
		for i := len(blocks) - 1; i >= 0; i-- {
			b := &blocks[i]
			if b.y+b.h == r.y &&
				b.x == r.x &&
				b.w == r.w &&
				b.imgID == r.imgID &&
				b.placeID == r.placeID &&
				b.srcCol == r.srcCol &&
				b.srcRow+b.h == r.srcRow {
				b.h++
				merged = true
				break
			}
		}
		if !merged {
			blocks = append(blocks, placeholderBlock{
				imgID:   r.imgID,
				placeID: r.placeID,
				x:       r.x,
				y:       r.y,
				w:       r.w,
				h:       1,
				srcRow:  r.srcRow,
				srcCol:  r.srcCol,
			})
		}
	}

	// Compute inferred grid dimensions per (imgID, placeID) as fallback when
	// virtual placement omitted c= or r=.
	type dimPair struct{ cols, rows int }
	inferred := make(map[virtualKey]dimPair)
	for _, b := range blocks {
		k := virtualKey{imgID: b.imgID, placeID: b.placeID}
		d := inferred[k]
		if b.srcCol+b.w > d.cols {
			d.cols = b.srcCol + b.w
		}
		if b.srcRow+b.h > d.rows {
			d.rows = b.srcRow + b.h
		}
		inferred[k] = d
	}

	var layers []renderLayer
	for _, b := range blocks {
		vk := virtualKey{imgID: b.imgID, placeID: b.placeID}
		vp := g.virtuals[vk]
		if vp == nil && b.placeID != 0 {
			vp = g.virtuals[virtualKey{imgID: b.imgID, placeID: 0}]
		}
		var (
			im       *storedImage
			baseSrc  image.Rectangle
			virtCols int
			virtRows int
			seq      uint64
		)
		if vp != nil && vp.img != nil && vp.img.img != nil {
			im = vp.img
			baseSrc = vp.src
			virtCols = vp.cols
			virtRows = vp.rows
			seq = vp.seq
		} else if stored := g.images[b.imgID]; stored != nil && stored.img != nil {
			im = stored
			baseSrc = stored.img.Bounds()
			seq = stored.seq
		} else {
			continue
		}

		inf := inferred[vk]
		if virtCols <= 0 {
			virtCols = max(1, inf.cols)
		}
		if virtRows <= 0 {
			virtRows = max(1, inf.rows)
		}

		sMinX := baseSrc.Min.X + int(math.Floor(float64(b.srcCol)/float64(virtCols)*float64(baseSrc.Dx())))
		sMaxX := baseSrc.Min.X + int(math.Ceil(float64(b.srcCol+b.w)/float64(virtCols)*float64(baseSrc.Dx())))
		sMinY := baseSrc.Min.Y + int(math.Floor(float64(b.srcRow)/float64(virtRows)*float64(baseSrc.Dy())))
		sMaxY := baseSrc.Min.Y + int(math.Ceil(float64(b.srcRow+b.h)/float64(virtRows)*float64(baseSrc.Dy())))
		subSrc := image.Rect(sMinX, sMinY, sMaxX, sMaxY).Intersect(baseSrc)
		if subSrc.Empty() {
			continue
		}

		g.touch(im)
		layers = append(layers, renderLayer{
			img:       im,
			src:       subSrc,
			visLeft:   float64(b.x),
			visTop:    float64(b.y),
			visRight:  float64(b.x + b.w),
			visBottom: float64(b.y + b.h),
			z:         0,
			seq:       seq,
		})
	}
	return layers
}

func (g *graphicsTracker) layoutFingerprint(screenCols, screenRows int, layers []renderLayer) [32]byte {
	h := sha256.New()
	var buf [8]byte
	writeU64 := func(v uint64) {
		binary.LittleEndian.PutUint64(buf[:], v)
		_, _ = h.Write(buf[:])
	}
	writeU64(uint64(screenCols))
	writeU64(uint64(screenRows))
	writeU64(math.Float64bits(g.cellW))
	writeU64(math.Float64bits(g.cellH))
	writeU64(uint64(len(layers)))
	for _, l := range layers {
		writeU64(l.img.gen)
		writeU64(uint64(l.src.Min.X))
		writeU64(uint64(l.src.Min.Y))
		writeU64(uint64(l.src.Max.X))
		writeU64(uint64(l.src.Max.Y))
		writeU64(math.Float64bits(l.visLeft))
		writeU64(math.Float64bits(l.visTop))
		writeU64(math.Float64bits(l.visRight))
		writeU64(math.Float64bits(l.visBottom))
		writeU64(uint64(l.z))
	}
	var out [32]byte
	h.Sum(out[:0])
	return out
}

func (g *graphicsTracker) compositeLayers(layers []renderLayer) *backend.Graphics {
	if len(layers) == 0 {
		return nil
	}
	boxLeft := layers[0].visLeft
	boxTop := layers[0].visTop
	boxRight := layers[0].visRight
	boxBottom := layers[0].visBottom
	for _, l := range layers[1:] {
		if l.visLeft < boxLeft {
			boxLeft = l.visLeft
		}
		if l.visTop < boxTop {
			boxTop = l.visTop
		}
		if l.visRight > boxRight {
			boxRight = l.visRight
		}
		if l.visBottom > boxBottom {
			boxBottom = l.visBottom
		}
	}

	cw := g.cellW
	ch := g.cellH
	if cw <= 0 {
		cw = defaultCellWidthPx
	}
	if ch <= 0 {
		ch = defaultCellHeightPx
	}

	boxPxW := max(1, int(math.Round((boxRight-boxLeft)*cw)))
	boxPxH := max(1, int(math.Round((boxBottom-boxTop)*ch)))
	scale := min(1.0, float64(maxGraphicsCompositePx)/float64(max(boxPxW, boxPxH)))

	dstW := max(1, int(math.Round(float64(boxPxW)*scale)))
	dstH := max(1, int(math.Round(float64(boxPxH)*scale)))
	dst := image.NewNRGBA(image.Rect(0, 0, dstW, dstH))

	for _, l := range layers {
		x0 := int(math.Round((l.visLeft - boxLeft) * cw * scale))
		y0 := int(math.Round((l.visTop - boxTop) * ch * scale))
		x1 := int(math.Round((l.visRight - boxLeft) * cw * scale))
		y1 := int(math.Round((l.visBottom - boxTop) * ch * scale))
		if x1 <= x0 {
			x1 = x0 + 1
		}
		if y1 <= y0 {
			y1 = y0 + 1
		}
		target := image.Rect(x0, y0, x1, y1).Intersect(dst.Bounds())
		if target.Empty() {
			continue
		}
		if target.Size() == l.src.Size() {
			draw.Draw(dst, target, l.img.img, l.src.Min, draw.Over)
		} else {
			draw.ApproxBiLinear.Scale(dst, target, l.img.img, l.src, draw.Over, nil)
		}
	}

	var buf bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.BestSpeed}
	if err := enc.Encode(&buf, dst); err != nil {
		return nil
	}
	return &backend.Graphics{
		X:      boxLeft,
		Y:      boxTop,
		Width:  boxRight - boxLeft,
		Height: boxBottom - boxTop,
		PNG:    buf.Bytes(),
	}
}
