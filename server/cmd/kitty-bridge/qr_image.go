package main

import (
	"image"
	"image/color"
	"image/draw"

	"golang.org/x/image/vector"
	"rsc.io/qr/coding"
)

// Version 14 leaves the center clear of alignment marks. The 15×11 logo
// covers about 3% of the symbol. Keep four white modules on every side.
const (
	pictureVersion coding.Version = 14
	modulePixels                  = 10
	quietPixels                   = 4 * modulePixels
)

var (
	paper = color.RGBA{250, 253, 253, 255}
	ink   = color.RGBA{14, 36, 50, 255}
	teal  = color.RGBA{0, 119, 113, 255}
)

func pairingImage(pair pairingPayload) *image.RGBA {
	full, compact := pairingText(pair)
	for _, opt := range []struct {
		text  coding.String
		level coding.Level
	}{{full, coding.H}, {full, coding.Q}, {compact, coding.H}, {compact, coding.Q}} {
		if opt.text.Bits(pictureVersion) > pictureVersion.DataBytes(opt.level)*8 {
			continue
		}
		p, err := coding.NewPlan(pictureVersion, opt.level, 0)
		if err != nil {
			return nil
		}
		code, err := p.Encode(opt.text)
		if err != nil {
			return nil
		}
		return paintQR(code)
	}
	return nil // Fall back to the variable-size text renderer.
}

type qrCanvas struct {
	*vector.Rasterizer
	dst *image.RGBA
}

func (c qrCanvas) fill(col color.RGBA) {
	c.Draw(c.dst, c.dst.Bounds(), image.NewUniform(col), image.Point{})
	c.Reset(c.dst.Rect.Dx(), c.dst.Rect.Dy())
}

func (c qrCanvas) rect(x, y, w, h, r float32) {
	c.MoveTo(x+r, y)
	c.LineTo(x+w-r, y)
	c.QuadTo(x+w, y, x+w, y+r)
	c.LineTo(x+w, y+h-r)
	c.QuadTo(x+w, y+h, x+w-r, y+h)
	c.LineTo(x+r, y+h)
	c.QuadTo(x, y+h, x, y+h-r)
	c.LineTo(x, y+r)
	c.QuadTo(x, y, x+r, y)
	c.ClosePath()
}

func paintQR(code *coding.Code) *image.RGBA {
	side := code.Size*modulePixels + 2*quietPixels
	dst := image.NewRGBA(image.Rect(0, 0, side, side))
	c := qrCanvas{vector.NewRasterizer(side, side), dst}
	draw.Draw(dst, dst.Bounds(), image.NewUniform(paper), image.Point{}, draw.Src)

	// Connect neighboring modules, keeping a small radius on exposed corners.
	for y := 0; y < code.Size; y++ {
		for x := 0; x < code.Size; x++ {
			if !code.Black(x, y) || (y < 7 && (x < 7 || x >= code.Size-7)) || (x < 7 && y >= code.Size-7) {
				continue
			}
			left, top := float32(quietPixels+x*modulePixels), float32(quietPixels+y*modulePixels)
			w, h := float32(modulePixels), float32(modulePixels)
			if code.Black(x+1, y) {
				w += modulePixels
			}
			if code.Black(x, y+1) {
				h += modulePixels
			}
			c.rect(left, top, w, modulePixels, 2)
			if h > modulePixels {
				c.rect(left, top, modulePixels, h, 2)
			}
		}
	}
	c.fill(ink)
	// Preserve the 7:5:3 finder geometry at all three corners.
	const near = quietPixels
	far := float32(side - quietPixels - 7*modulePixels)
	for _, p := range [][2]float32{{near, near}, {far, near}, {near, far}} {
		c.rect(p[0], p[1], 70, 70, 10)
		c.fill(ink)
		c.rect(p[0]+10, p[1]+10, 50, 50, 6)
		c.fill(paper)
		c.rect(p[0]+20, p[1]+20, 30, 30, 4)
		c.fill(teal)
	}
	box := image.Rect(-75, -55, 75, 55).Add(image.Pt(side/2, side/2))
	logo := dst.SubImage(box).(*image.RGBA)
	cat := qrCanvas{vector.NewRasterizer(box.Dx(), box.Dy()), logo}
	cat.rect(0, 0, 150, 110, 9)
	cat.fill(paper)
	origin := kittyOrigin(side)
	for y, line := range kittyHead {
		for x, ch := range line {
			if ch == '#' {
				pos := origin.Add(image.Pt(x*kittyPixel, y*kittyPixel))
				draw.Draw(dst, image.Rectangle{Min: pos, Max: pos.Add(image.Pt(kittyPixel, kittyPixel))}, image.NewUniform(teal), image.Point{}, draw.Src)
			}
		}
	}
	return dst
}

// The original KittyLoader sprite. Blink by covering the top row of each
// two-pixel eye. The head and every data module stay still.
const kittyPixel = 6

var kittyHead = [...]string{
	"....#...........#....",
	"...###.........###...",
	"...#.##.......##.#...",
	"...#..#########..#...",
	"...##..#######..##...",
	"...###############...",
	"...###############...",
	"##.###..#####..###.##",
	"...###..#####..###...",
	"##.#######.#######.##",
	"...######.#.######...",
	"....#############....",
	"......#########......",
}

func kittyOrigin(side int) image.Point {
	return image.Pt((side-len(kittyHead[0])*kittyPixel)/2, (side-len(kittyHead)*kittyPixel)/2)
}

func eyeStrip(side int) image.Rectangle {
	return image.Rect(6*kittyPixel, 7*kittyPixel, 15*kittyPixel, 8*kittyPixel).Add(kittyOrigin(side))
}

// Copy only the cells around the eyelids. Never mutate pixels held by the
// terminal renderer, or re-encode the whole QR for an eye movement.
func eyePatch(src *image.RGBA, box image.Rectangle, closed bool) *image.RGBA {
	dst := image.NewRGBA(box)
	draw.Draw(dst, box, src, box.Min, draw.Src)
	if closed {
		eyes := eyeStrip(src.Bounds().Dx())
		draw.Draw(dst, eyes, image.NewUniform(teal), image.Point{}, draw.Src)
	}
	return dst
}
