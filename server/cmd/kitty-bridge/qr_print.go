package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"os"
	"slices"
	"strings"

	lg "charm.land/lipgloss/v2"
	graphics "github.com/charmbracelet/x/ansi/kitty"
	"golang.org/x/term"
)

// Print a self-contained placement. Kitty advances the four frames even
// after setup has returned to the shell. Only the eye strip varies.
func kittyPairing(pair pairingPayload, cols int) string {
	img := pairingImage(pair)
	if img == nil {
		return ""
	}
	var buf bytes.Buffer
	id := rand.IntN(1<<30) + 1
	if err := graphics.EncodeGraphics(&buf, img, &graphics.Options{
		Action: graphics.TransmitAndPut, ID: id, Columns: cols, Quiet: 2, Transmission: graphics.Direct, Format: graphics.PNG, Chunk: true,
	}); err != nil {
		return ""
	}
	box := eyeStrip(img.Bounds().Dx())
	// In a frame command c=1 uses the root frame as the background and
	// z specifies the time before advancing to the next frame in ms.
	for i, gap := range blinkGaps[1:] {
		patch := eyePatch(img, box, i%2 == 0)
		if err := graphics.EncodeGraphics(&buf, patch, &graphics.Options{
			Action: graphics.Frame, ID: id, Columns: 1, X: box.Min.X, Y: box.Min.Y,
			Z: gap, Quiet: 2, Transmission: graphics.Direct, Format: graphics.PNG,
		}); err != nil {
			return ""
		}
	}
	fmt.Fprintf(&buf, "\x1b_Ga=a,q=2,i=%d,r=1,z=%d,s=3,v=1\x1b\\", id, blinkGaps[0])
	return buf.String()
}

func (w *setupWizard) pairingInstructions() string {
	t := w.t
	highlight := func(text string) string {
		if w.tty != nil && os.Getenv("NO_COLOR") == "" {
			return accent.Render(text)
		}
		return text
	}
	return strings.Join([]string{
		highlight("1") + "  " + t("Open Kitty Mobile → Settings → Add Server.", "打开 Kitty Mobile → 设置 → 新增服务器。"),
		highlight("2") + "  " + t("Tap Scan kitty-bridge Pairing QR and scan the code above.", "点「扫描 kitty-bridge 配对二维码」，扫描上方二维码。"),
		highlight("3") + "  " + t("New computer? Tap Test & Add. Tap Test & Update only if prompted.", "新电脑点「测试并添加」。已配对电脑会自动同步局域网地址，按需点「测试并更新」。"),
		highlight("kitty-bridge qrcode") + t("  Show QR again    ", "  再次显示配对码    ") + highlight("kitty-bridge stop") + t("  Stop bridge", "  停止桥接"),
	}, "\n")
}

func runningPairing(token string, zh bool) (pairingPayload, error) {
	return pairingForRoutes(token, zh, routesForToken(token))
}

func pairingForRoutes(token string, zh bool, routes []liveRoute) (pairingPayload, error) {
	ui := uiModel{zh: zh}
	if len(routes) == 0 || routes[0].url == "" {
		return pairingPayload{}, errors.New(ui.t("No pairing address. Run kitty-bridge start or kitty-bridge setup.", "暂无配对地址。请运行 kitty-bridge start 或 kitty-bridge setup。"))
	}
	d, err := loadDevice(token, false)
	if err != nil {
		return pairingPayload{}, err
	}
	pair := d.enrichFromRoutes(pairingPayload{URL: routes[0].url, Token: token}, routes)
	return pair, nil
}

func printRunningQR(out io.Writer, token string, zh bool) error {
	// Take one snapshot so a Wi-Fi change cannot put a different address
	// below the code than the one the phone will scan.
	routes := routesForToken(token)
	pair, err := pairingForRoutes(token, zh, routes)
	if err != nil {
		return err
	}
	width, _ := qrTerminalSize()
	color := term.IsTerminal(int(os.Stdout.Fd())) && os.Getenv("NO_COLOR") == ""
	return printPairing(out, pair, pairingDetails(pair, routes, zh, color, width-1))
}

func pairingDetails(pair pairingPayload, routes []liveRoute, zh, color bool, width int) string {
	routes = slices.Clone(routes)
	slices.SortStableFunc(routes, func(a, b liveRoute) int {
		return phonePriority(a.mode) - phonePriority(b.mode)
	})
	ui := uiModel{zh: zh}
	ui.base.Token = pair.Token
	style := func(s lg.Style, text string) string {
		if color {
			return s.Render(text)
		}
		return text
	}
	heading := ui.t("Phone connection order", "手机连接顺序")
	if name := ui.clean(strings.ReplaceAll(pair.Name, "\n", " ")); name != "" {
		heading = style(strong, name) + style(dim, "  ·  ") + heading
	}
	lines := []string{heading}
	labelWidth := 0
	for _, r := range routes {
		if r.url != "" {
			label, _ := ui.connectionLabel(r.mode)
			labelWidth = max(labelWidth, lg.Width(label))
		}
	}
	for _, r := range routes {
		if r.url == "" {
			continue
		}
		label, tint := ui.connectionLabel(r.mode)
		addr := ui.clean(r.url)
		prefix := fmt.Sprintf("%2d  ", len(lines))
		gap := strings.Repeat(" ", labelWidth-lg.Width(label)+2)
		if len(prefix)+labelWidth+2+lg.Width(addr) > width {
			gap = "\n    "
		}
		lines = append(lines, style(tint, prefix+label)+gap+addr)
	}
	return strings.Join(lines, "\n")
}

func qrTerminalSize() (int, int) {
	w, h, _ := term.GetSize(int(os.Stdout.Fd()))
	if w <= 0 || h <= 0 {
		return 80, 24
	}
	return w, h
}

func printPairing(out io.Writer, pair pairingPayload, instructions string) error {
	return printPairingAbove(out, pair, instructions, 0)
}

// Reserve space for an inline review prompt beneath the scannable image.
func printPairingAbove(out io.Writer, pair pairingPayload, instructions string, promptRows int) error {
	w, h := qrTerminalSize()
	// Leave space for the instructions and the shell prompt after setup exits.
	rows := h - 2 - promptRows
	if instructions != "" {
		footer := lg.Wrap(instructions, max(1, w-1), "")
		rows -= lg.Height(footer)
		defer fmt.Fprintln(out, footer)
	}
	rows = max(1, rows)
	if term.IsTerminal(int(os.Stdout.Fd())) && os.Getenv("TERM") == "xterm-kitty" && os.Getenv("TMUX") == "" {
		if cols := min(42, w-1, max(26, 2*rows)); cols >= 26 {
			if code := kittyPairing(pair, cols); code != "" {
				_, err := fmt.Fprintln(out, code)
				return err
			}
		}
	}
	code := pairingQR(pair, w, rows)
	if code == "" || lg.Width(code) > w {
		return errors.New("enlarge your terminal and run kitty-bridge qrcode")
	}
	_, err := fmt.Fprintln(out, lg.NewStyle().Foreground(paper).Background(ink).Render(code))
	return err
}
