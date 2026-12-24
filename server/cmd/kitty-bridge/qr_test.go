package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"os/exec"
	"strings"
	"testing"

	tea "charm.land/bubbletea/v2"
	lg "charm.land/lipgloss/v2"
	"golang.org/x/image/draw"
	"rsc.io/qr/coding"
)

func TestKittyBadgeLeavesAlignmentMarkersIntact(t *testing.T) {
	for v := coding.Version(4); v <= coding.MaxVersion; v++ {
		plan, err := coding.NewPlan(v, coding.M, 0)
		if err != nil {
			t.Fatal(err)
		}
		y, mid := kittyRow(plan), len(plan.Pixel)/2
		if y < 0 || y%2 != 0 || y+2 < mid-8 || y+2 > mid+8 {
			t.Fatalf("misplaced badge on %v at %d", v, y)
		}
		for _, row := range plan.Pixel[y : y+6] {
			for _, pixel := range row[mid-4 : mid+5] {
				if role := pixel.Role(); role != coding.Data && role != coding.Check {
					t.Fatalf("covered %s on %v", role, v)
				}
			}
		}
	}
}

func examplePair() pairingPayload {
	return pairingPayload{
		Version: 2, DeviceID: strings.Repeat("ab", 32), Name: "Test",
		Token: strings.Repeat("12", 24), URL: "https://four-sunny-words-today.trycloudflare.com",
		Endpoints: []string{"http://192.168.1.2:8787"},
	}
}

func TestPairingQR(t *testing.T) {
	pair := examplePair()
	full, _ := json.Marshal(pair)
	for _, tc := range []struct {
		width, height int
		want          string
	}{
		{80, 24, compactPairing(pair)},
		{96, 50, string(full)},
	} {
		qr := pairingQR(pair, tc.width, tc.height)
		if lg.Width(qr) > tc.width || lg.Height(qr) > tc.height ||
			strings.Count(qr, "=^.^=") != 1 || strings.Contains(qr, pair.Token) {
			t.Fatalf("bad pairing QR for %dx%d", tc.width, tc.height)
		}
		t.Run(fmt.Sprintf("decode_%dx%d", tc.width, tc.height), func(t *testing.T) {
			decoder, err := exec.LookPath("zbarimg")
			if err != nil {
				t.Skip("optional QR decoder zbarimg is unavailable")
			}
			cmd := exec.Command(decoder, "--quiet", "--raw", "--nodbus", "-")
			cmd.Stdin = rasterQR(qr)
			out, err := cmd.Output()
			if err != nil || strings.TrimSuffix(string(out), "\n") != tc.want {
				t.Fatalf("QR did not round-trip: %v", err)
			}
		})
	}
}

func TestKittyImagePairing(t *testing.T) {
	m := testModel(t)
	pair := examplePair()
	m.page = home
	m.routes = []liveRoute{{mode: quickTunnel, url: pair.URL}}
	m.info.pair = pair
	m.Update(tea.ImageSupportMsg{Protocol: tea.ImageProtocolKitty, CellWidth: 10, CellHeight: 20})
	view := m.View()
	if view.AltScreen || len(view.Images) != 1 || !strings.Contains(view.Content, "Scan in Kitty Mobile") ||
		strings.Contains(view.Content, "████") || strings.Contains(view.Content, m.info.pair.Token) {
		t.Fatal("expected one inline image and pairing instructions")
	}
	for _, size := range [][2]int{{96, 38}, {80, 24}, {64, 22}, {40, 26}, {32, 15}, {12, 6}} {
		m.Update(tea.WindowSizeMsg{Width: size[0], Height: size[1]})
		v := m.View()
		if lg.Width(v.Content) > m.width || lg.Height(v.Content) > m.height {
			t.Fatalf("pairing layout overflow at %v: got %dx%d", size, lg.Width(v.Content), lg.Height(v.Content))
		}
		for _, img := range v.Images {
			if img.X+img.Width > m.width || img.Y+img.Height > lg.Height(v.Content) ||
				img.Image != view.Images[0].Image {
				t.Fatalf("image clipped or re-encoded on resize at %v", size)
			}
		}
	}
	m.Update(tea.WindowSizeMsg{Width: 80, Height: 24})
	press(m, ' ')
	if m.qrImage != nil || len(m.View().Images) != 0 || !strings.Contains(m.View().Content, "Show QR") {
		t.Fatal("hidden pairing image still present")
	}
	press(m, ' ')
	imageBefore, textBefore := m.qrImage, m.qr
	press(m, 'v')
	if len(m.View().Images) != 1 || m.qrImage != imageBefore || m.qr != textBefore {
		t.Fatal("V should leave the device QR unchanged")
	}
	for _, zh := range []bool{true, false} {
		m.zh = zh
		wantQuit := "Quit"
		if zh {
			wantQuit = "退出"
		}
		if content := m.View().Content + m.homeFooter(80); strings.Contains(content, "V ") || !strings.Contains(content, wantQuit) {
			t.Fatal("unexpected pairing shortcuts")
		}
	}
	m.Update(tea.ImageSupportMsg{Protocol: tea.ImageProtocolHalfBlocks})
	if len(m.View().Images) != 0 || !strings.Contains(m.View().Content, "=^.^=") {
		t.Fatal("missing text fallback")
	}
	m.Update(tea.ImageSupportMsg{Protocol: tea.ImageProtocolKitty, CellWidth: 10, CellHeight: 20})
	press(m, 'q')
	if m.qrImage != nil || len(m.View().Images) != 0 {
		t.Fatal("pairing image survived quit")
	}
}

func TestKittyImageSquareBorder(t *testing.T) {
	img := pairingImage(examplePair())
	last := img.Rect.Dx() - 1
	for _, x := range []int{0, last} {
		for _, y := range []int{0, last} {
			if img.RGBAAt(x, y) != paper {
				t.Fatal("the quiet zone must extend to all four corners")
			}
		}
	}
}

func TestKittyImageDecodes(t *testing.T) {
	decoder, err := exec.LookPath("zbarimg")
	if err != nil {
		t.Skip("optional QR decoder zbarimg is unavailable")
	}
	pair := examplePair()
	plain, _ := json.Marshal(pair)
	for i := range 2 {
		want := string(plain)
		if i == 1 {
			pair.Endpoints = append(pair.Endpoints, "https://another-long-remote-address.example.test:8787", "https://box.demo.ts.net:8787")
			want = compactPairing(pair)
		}
		img := pairingImage(pair)
		if img == nil {
			t.Fatal("no image")
		}
		for _, closed := range []bool{false, true} {
			frame := eyePatch(img, img.Bounds(), closed)
			for _, side := range []int{243, 420} {
				scaled := image.NewRGBA(image.Rect(0, 0, side, side))
				draw.CatmullRom.Scale(scaled, scaled.Bounds(), frame, frame.Bounds(), draw.Src, nil)
				var buf bytes.Buffer
				if err := png.Encode(&buf, scaled); err != nil {
					t.Fatal(err)
				}
				cmd := exec.Command(decoder, "--quiet", "--raw", "--nodbus", "-")
				cmd.Stdin = &buf
				got, err := cmd.Output()
				if err != nil || strings.TrimSuffix(string(got), "\n") != want {
					t.Fatalf("image did not round-trip at %dpx (closed %v): %v", side, closed, err)
				}
			}
		}
	}
}

// Expand each terminal cell to two modules in a grayscale image. Treat the
// kitty text as a solid dark patch so the test doesn't depend on a font.
func rasterQR(qr string) *bytes.Buffer {
	const scale = 6
	var img bytes.Buffer
	fmt.Fprintf(&img, "P5\n%d %d\n255\n", lg.Width(qr)*scale, lg.Height(qr)*2*scale)
	for _, row := range strings.Split(qr, "\n") {
		for _, half := range "▀▄" {
			var line []byte
			for _, r := range row {
				var shade byte
				if r == '█' || r == half {
					shade = 255
				}
				line = append(line, bytes.Repeat([]byte{shade}, scale)...)
			}
			img.Write(bytes.Repeat(line, scale))
		}
	}
	return &img
}

func TestLoaderBlink(t *testing.T) {
	m := testModel(t)
	pair := examplePair()
	m.page = home
	m.routes = []liveRoute{{mode: quickTunnel, url: pair.URL}}
	m.info.pair = pair
	_, cmd := m.Update(tea.ImageSupportMsg{Protocol: tea.ImageProtocolKitty, CellWidth: 10, CellHeight: 20})
	if cmd == nil || !m.blinking {
		t.Fatal("no blink scheduled")
	}
	base := m.qrImage
	box := eyeStrip(base.Rect.Dx())
	if base.RGBAAt(box.Min.X, box.Min.Y) != paper {
		t.Fatal("eyes must start open")
	}
	for _, index := range []int{1, 2, 3, 0} {
		frame := blinkFrame{m.blink.generation, index}
		m.Update(frame)
		v := m.View()
		if v.Images[0].Image != base || len(v.Images) != 1+index%2 {
			t.Fatal("blink replaced the base QR or skipped an eyelid")
		}
		if index%2 == 1 {
			patch := v.Images[1].Image.(*image.RGBA)
			if !box.In(patch.Rect) || patch.RGBAAt(box.Min.X, box.Min.Y) != teal {
				t.Fatal("eyelid does not cover the top of the eye")
			}
		}
	}
	old := blinkFrame{m.blink.generation, 1}
	press(m, ' ')
	_, cmd = m.Update(old)
	if cmd != nil || m.blinking || len(m.View().Images) > 0 {
		t.Fatal("hidden QR must not keep animating")
	}
	press(m, ' ')
	m.Update(old)
	if len(m.View().Images) != 1 {
		t.Fatal("stale frame affected a new QR")
	}
}

func TestPrintedKittyAnimation(t *testing.T) {
	pair := examplePair()
	s := kittyPairing(pair, 42)
	if strings.Count(s, "a=f") != 3 || !strings.Contains(s, "z=1200,s=3,v=1") || strings.Contains(s, pair.Token) {
		t.Fatal("expected self-contained Kitty double blink")
	}
	for _, gap := range blinkGaps[1:] {
		if !strings.Contains(s, fmt.Sprintf("z=%d,c=1,a=f;", gap)) {
			t.Fatal("missing partial frame with loader timing", gap)
		}
	}
}
