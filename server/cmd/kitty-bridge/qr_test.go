package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os/exec"
	"strings"
	"testing"

	lg "charm.land/lipgloss/v2"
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

func TestPairingQR(t *testing.T) {
	pair := pairingPayload{
		Version: 2, DeviceID: strings.Repeat("ab", 32), Name: "Test",
		Token: strings.Repeat("12", 24), URL: "https://four-sunny-words-today.trycloudflare.com",
		Endpoints: []string{"http://192.168.1.2:8787"},
	}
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
