package main

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/stonega/kitty-mobile/server/internal/api"
	"github.com/stonega/kitty-mobile/server/internal/kitty"
	"golang.org/x/sys/unix"
)

// Keep the reviewed contents in memory. Never display arbitrary kitty.conf
// lines, which may contain passwords, commands or terminal control characters.
type setupPlan struct {
	path, additions string
	original        []byte
	exists          bool
	conflict        string
	err             error
}

func kittyConfigPath() (string, error) {
	if path := os.Getenv("KITTY_CONF"); path != "" {
		return filepath.Abs(path)
	}
	dir := os.Getenv("KITTY_CONFIG_DIRECTORY")
	if dir == "" {
		base := os.Getenv("XDG_CONFIG_HOME")
		if base == "" {
			home, err := os.UserHomeDir()
			if err != nil {
				return "", err
			}
			base = filepath.Join(home, ".config")
		}
		dir = filepath.Join(base, "kitty")
	}
	return filepath.Abs(filepath.Join(dir, "kitty.conf"))
}

func inspectSetup(glob string) setupPlan {
	path, err := kittyConfigPath()
	p := setupPlan{path: path, err: err}
	if err != nil {
		return p
	}
	f, err := os.OpenFile(path, os.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0)
	switch {
	case err == nil:
		defer f.Close()
		info, err := f.Stat()
		if err != nil {
			p.err = err
			return p
		}
		if !info.Mode().IsRegular() {
			p.err = errors.New("expected a regular kitty.conf")
			return p
		}
		p.exists = true
		p.original, p.err = io.ReadAll(f)
		if p.err != nil {
			return p
		}
	case !errors.Is(err, os.ErrNotExist):
		p.err = err
		return p
	}

	var remote, listen string
	var includes bool
	for _, line := range strings.Split(string(p.original), "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		switch fields[0] {
		case "include", "globinclude", "geninclude", "envinclude":
			includes = true
		case "allow_remote_control", "listen_on":
			if len(fields) != 2 {
				p.conflict = fields[0]
				return p
			}
			if fields[0] == "allow_remote_control" {
				remote = fields[1]
			} else {
				listen = fields[1]
			}
		}
	}
	switch remote {
	case "yes", "socket", "socket-only":
	case "":
		p.additions = "allow_remote_control socket-only\n"
	default:
		p.conflict = "allow_remote_control"
	}
	if listen == "" {
		p.additions += "listen_on unix:/tmp/kitty\n"
		listen = "unix:/tmp/kitty"
	}
	// Kitty adds a process ID to Unix sockets configured in kitty.conf.
	match, _ := filepath.Match(glob, strings.TrimPrefix(listen, "unix:")+"-12345")
	if !strings.HasPrefix(listen, "unix:") || !match {
		p.conflict = "listen_on"
	}
	if includes && p.additions != "" {
		p.conflict = "include"
	}
	if p.conflict != "" {
		p.additions = ""
	}
	return p
}

// Append only the reviewed lines. An intervening edit requires another review.
// Use exclusive creation for new configs and a private backup for existing ones.
func (p setupPlan) apply() (string, error) {
	if p.additions == "" || p.err != nil || p.conflict != "" {
		return "", errors.New("no applicable changes")
	}
	if err := os.MkdirAll(filepath.Dir(p.path), 0700); err != nil {
		return "", err
	}
	flags := os.O_RDWR | os.O_APPEND | unix.O_NOFOLLOW | unix.O_NONBLOCK
	if !p.exists {
		flags |= os.O_CREATE | os.O_EXCL
	}
	f, err := os.OpenFile(p.path, flags, 0600)
	if err != nil {
		return "", err
	}
	defer f.Close()
	var backup string
	if p.exists {
		info, err := f.Stat()
		if err != nil {
			return "", err
		}
		if !info.Mode().IsRegular() {
			return "", errors.New("kitty.conf changed")
		}
		current, err := io.ReadAll(f)
		if err != nil {
			return "", err
		}
		if !bytes.Equal(current, p.original) {
			return "", errors.New("kitty.conf changed")
		}
		b, err := os.CreateTemp(filepath.Dir(p.path), filepath.Base(p.path)+".bak.*")
		if err != nil {
			return "", err
		}
		backup = b.Name()
		_, err = b.Write(current)
		if closeErr := b.Close(); err == nil {
			err = closeErr
		}
		if err != nil {
			return "", err
		}
	}
	block := "# Added by kitty-mobile\n" + p.additions
	if len(p.original) > 0 && p.original[len(p.original)-1] != '\n' {
		block = "\n" + block
	}
	if _, err := f.WriteString(block); err != nil {
		return backup, err
	}
	return backup, f.Sync()
}

func setupReport(zh bool, glob string) string {
	sockets, _ := kitty.DiscoverSockets(glob)
	m := uiModel{zh: zh, sockets: len(sockets)}
	body, _ := m.setupPanel(inspectSetup(glob))
	return body + "\n" + m.t("Dry run. Nothing changed.", "仅预览，未做任何更改。")
}

func (m *uiModel) setupPanel(p setupPlan) (string, string) {
	t := m.t
	lines := []string{t("[1/4] Kitty settings", "[1/4] Kitty 设置"), fmt.Sprintf("  %q", p.path)}
	help := t("R Recheck   S Skip   Q Quit", "R 重新检查   S 跳过   Q 退出")
	switch {
	case p.err != nil:
		lines = append(lines, t("Could not update Kitty settings. Check the file and press R.", "无法更新 Kitty 设置，请检查文件后按 R 重试。"), m.clean(p.err.Error()))
	case p.conflict != "":
		lines = append(lines, t("Custom settings left unchanged. Review ", "已保留自定义配置，请检查 ")+p.conflict+".")
		if p.conflict == "listen_on" {
			lines = append(lines, t("Set KITTY_SOCKET_GLOB to match your Unix socket.", "请用 KITTY_SOCKET_GLOB 指定与你的 Unix 套接字匹配的路径。"))
		}
	case p.additions != "":
		lines = append(lines, t("Allow the bridge to control Kitty through a local socket?", "允许桥接通过本机套接字控制 Kitty 吗？"))
		if p.exists {
			lines = append(lines, t("A private backup will be created before adding these lines.", "添加以下设置前会先创建私有备份。"))
		}
		lines = append(lines, strings.TrimSpace(p.additions))
		help = t("Y Apply   S Skip   R Recheck   Q Quit", "Y 应用   S 跳过   R 重新检查   Q 退出")
	default:
		lines = append(lines, t("Kitty settings ready.", "Kitty 设置已就绪。"))
		if m.sockets == 0 {
			lines = append(lines, t("Open a new Kitty process for the sessions you want to share.", "请新开一个 Kitty 进程，用它运行要共享的会话。"))
		}
		help = ""
	}
	return strings.Join(lines, "\n"), help
}

// The inline menus leave completed steps and the pairing code in scrollback.
type setupWizard struct {
	*uiModel
	plan             connectionPlan
	connectionCursor int
	input            *bufio.Scanner
	tty              *os.File
	out              io.Writer
}

func (w *setupWizard) ask(prompt string) string {
	fmt.Fprint(w.out, prompt, "  › ")
	if !w.input.Scan() {
		return "q"
	}
	return strings.ToLower(strings.TrimSpace(w.input.Text()))
}

func (w *setupWizard) reviewKitty() bool {
	t := w.t
	for {
		plan := inspectSetup(w.base.SocketGlob)
		body, help := w.setupPanel(plan)
		fmt.Fprintln(w.out, body)
		if help == "" {
			return true
		}
		switch w.ask(help + t("   L 中文", "   L English")) {
		case "q":
			return false
		case "l":
			w.zh = !w.zh
		case "s":
			fmt.Fprintln(w.out, t("Skipped. Kitty settings are unchanged.", "已跳过。Kitty 设置保持不变。"))
			return true
		case "y":
			if plan.additions == "" || plan.conflict != "" || plan.err != nil {
				continue
			}
			backup, err := plan.apply()
			if backup != "" {
				fmt.Fprintf(w.out, t("Backup  %q\n", "备份  %q\n"), backup)
			}
			if err != nil {
				fmt.Fprintln(w.out, w.clean(err.Error()))
				continue
			}
			fmt.Fprintln(w.out, t("Kitty settings ready. Open a new Kitty process for the sessions you want to share.", "Kitty 设置已就绪。请新开一个 Kitty 进程，用它运行要共享的会话。"))
			return true
		}
	}
}

func (w *setupWizard) changePort() {
	t := w.t
	raw := w.ask(t("Port (1–65535)", "端口 (1–65535)"))
	if n, err := strconv.ParseUint(raw, 10, 16); err == nil && n != 0 {
		w.port = strconv.Itoa(int(n))
		fmt.Fprintln(w.out, t("Port ", "端口 ")+w.port)
	} else {
		fmt.Fprintln(w.out, t("Invalid port.", "端口无效。"))
	}
}

func (w *setupWizard) configureConnections() bool {
	t := w.t
	for {
		previous := w.plan[lan].Port
		w.plan.ensureLAN(routesForToken(existingToken(w.base.Token)))
		if previous != "" && previous != w.plan[lan].Port {
			fmt.Fprintln(w.out, t("Named Tunnel needs that port. LAN will use port ", "命名隧道需要该端口。局域网将使用端口 ")+w.plan[lan].Port)
		}
		w.port = "8787"
		if entry, ok := w.plan[namedTunnel]; ok {
			w.port = entry.Port
		}
		w.check()
		answer := w.prompt(connectionMenu)
		switch answer {
		case "q":
			return false
		case "l":
			w.zh = !w.zh
			continue
		case "c":
			return true
		case "enable":
			w.mode = connectionOrder[w.connectionCursor]
		case "4":
			w.mode = lan
		case "1":
			w.mode = tailnet
		case "2":
			w.mode = namedTunnel
		case "3":
			w.mode = quickTunnel
		}
		w.port = "8787"
		if entry, ok := w.plan[w.mode]; ok {
			w.port = entry.Port
		}
		if answer == "enable" {
			if !w.enableConnection() {
				return false
			}
		} else if !w.editConnection() {
			return false
		}
	}
}

func (w *setupWizard) editConnection() bool {
	t := w.t
	for {
		switch w.prompt(editMenu) {
		case "q":
			return false
		case "b":
			return true
		case "p":
			w.changePort()
		case "d":
			entry := w.plan[w.mode]
			entry.Disabled = true
			w.plan[w.mode] = entry
			fmt.Fprintln(w.out, t("Disabled  ", "已停用  ")+w.title(w.mode))
			return true
		case "y":
			return w.enableConnection()
		}
	}
}

func (w *setupWizard) enableConnection() bool {
	if w.mode == tailnet || w.mode == namedTunnel {
		switch w.configureProvider() {
		case "b":
			return true
		case "q":
			return false
		}
	}
	c := setupChoice{Mode: w.mode, Port: w.port}
	if w.mode == namedTunnel {
		c.Named = w.named
	}
	w.plan[w.mode] = c
	fmt.Fprintln(w.out, w.t("Enabled  ", "已启用  ")+w.describeChoice(c))
	return true
}

func (w *setupWizard) describeChoice(c setupChoice) string {
	t := w.t
	label := w.title(c.Mode)
	switch c.Mode {
	case namedTunnel:
		label += " · https://" + w.clean(c.Named.Hostname) + t(" · All public routes start", " · 启动所有公网转发规则")
	case quickTunnel:
		return label + t(" · Public until stopped", " · 停止前一直对公网开放")
	case lan:
		label = t("LAN · Trusted networks only · HTTP on all interfaces", "局域网 · 仅限可信网络 · HTTP 监听所有网络接口")
	}
	return label + t(" · Port ", " · 端口 ") + w.clean(c.Port)
}

func (w *setupWizard) matchingRoute() (liveRoute, bool) {
	for _, r := range routesForToken(existingToken(w.base.Token)) {
		if (w.mode == lan && r.mode == lan && strings.HasSuffix(r.listener, ":"+w.port)) ||
			(w.mode == quickTunnel && r.mode == quickTunnel) ||
			(w.mode == namedTunnel && w.namedRunning && r.url == "https://"+w.named.Hostname) ||
			(w.mode == tailnet && r.mode == tailnet && r.servePort() == w.port) {
			return r, true
		}
	}
	return liveRoute{}, false
}

func (w *setupWizard) confirmStart() setupMenu {
	choices := w.plan.ordered(false)
	if len(choices) == 0 {
		return disableMenu
	}
	slices.SortStableFunc(choices, func(a, b setupChoice) int {
		return phonePriority(a.Mode) - phonePriority(b.Mode)
	})
	fmt.Fprintln(w.out, w.t("\nReview connections · Phone priority order", "\n确认连接 · 手机尝试顺序"))
	allForeground := true
	for _, choice := range choices {
		w.mode, w.port = choice.Mode, choice.Port
		w.check()
		r, ok := w.matchingRoute()
		state := w.t("[pending] ", "[待启动] ")
		if ok && r.url != "" {
			state = w.t("[running] ", "[运行中] ")
		}
		fmt.Fprintln(w.out, "  "+state+w.describeChoice(choice))
		if !ok || r.background {
			allForeground = false
		}
	}
	for _, r := range routesForToken(existingToken(w.base.Token)) {
		if r.background {
			return restartMenu
		}
	}
	if allForeground {
		return pairMenu
	}
	return startMenu
}

func (w *setupWizard) reviewQR(menu setupMenu) string {
	if menu == disableMenu {
		return ""
	}
	pair, err := runningPairing(existingToken(w.base.Token), w.zh)
	if err != nil {
		fmt.Fprintln(w.out, w.t("Your pairing QR will appear after startup.", "启动成功后会显示配对二维码。"))
		return ""
	}
	fmt.Fprintln(w.out, w.t("\nCurrent pairing QR · Running connections only · Keep private", "\n当前配对二维码 · 仅含运行中的连接 · 请勿分享"))
	fmt.Fprintln(w.out, w.t("Start or restart to include pending changes.", "启动或重启后，新配置才会加入配对码。"))
	if err := printPairingAbove(w.out, pair, "", 8); err != nil {
		fmt.Fprintln(w.out, w.clean(err.Error()))
		return ""
	}
	full, _ := pairingText(pair)
	return string(full)
}

func (w *setupWizard) applyPlan(menu setupMenu, start bool) error {
	t := w.t
	token, err := loadOrCreateToken(w.base.Token)
	if err != nil {
		return err
	}
	if token != existingToken(w.base.Token) {
		return errors.New(t("Could not save the pairing token.", "无法保存配对令牌。"))
	}
	unlock, err := lockControl(token)
	if err != nil {
		return err
	}
	defer unlock()
	if err := saveConnections(token, w.plan.ordered(true)); err != nil {
		return err
	}
	if menu == disableMenu {
		if start {
			if err := stopSetupBridges(token); err != nil {
				return err
			}
			fmt.Fprintln(w.out, t("Settings saved. Background bridge stopped.", "配置已保存。后台桥接已停止。"))
		} else {
			fmt.Fprintln(w.out, t("Settings saved. Use kitty-bridge stop to stop running connections.", "配置已保存。运行 kitty-bridge stop 可停止当前连接。"))
		}
		return nil
	}
	if !start {
		fmt.Fprintln(w.out, t("Settings saved. No new bridge was started.", "配置已保存。未启动新的桥接。"))
		if menu == restartMenu {
			fmt.Fprintln(w.out, t("Existing connections are unchanged. Run kitty-bridge restart to apply the settings.", "当前连接保持不变。运行 kitty-bridge restart 应用保存的配置。"))
		} else {
			fmt.Fprintln(w.out, t("Run kitty-bridge start when ready, then kitty-bridge qrcode to pair.", "需要时运行 kitty-bridge start，再运行 kitty-bridge qrcode 扫码配对。"))
		}
		return nil
	}
	var pending []setupChoice
	for _, c := range w.plan.ordered(false) {
		w.mode, w.port = c.Mode, c.Port
		w.check()
		// Never take over a foreground process. It already contributes
		// its address to the signed list while it remains alive.
		if r, ok := w.matchingRoute(); ok && (!r.background || menu != restartMenu) {
			continue
		}
		pending = append(pending, c)
	}
	if menu == restartMenu {
		fmt.Fprintln(w.out, t("Restarting the background bridge…", "正在重启后台桥接…"))
	} else {
		fmt.Fprintln(w.out, t("Starting the background bridge…", "正在启动后台桥接…"))
	}
	m := uiModel{base: w.base, zh: w.zh}
	m.base.Token = token
	if err := m.launchConnections(pending, menu == restartMenu, w.out); err != nil {
		return err
	}
	fmt.Fprintln(w.out, t("Background bridge ready. You can close this terminal.", "后台桥接已就绪，可以关闭此终端。"))
	return nil
}

func runSetup(base api.Config, in io.Reader, out io.Writer, zh bool) error {
	tty, _ := in.(*os.File)
	w := setupWizard{uiModel: &uiModel{base: base, port: "8787", zh: zh}, input: bufio.NewScanner(in), tty: tty, out: out}
	t := w.t
	fmt.Fprintln(out, "kitty-bridge setup")
	fmt.Fprintln(out, t("Press Enter to confirm each choice.", "按 Enter 确认每一步的选择。"))
	sockets, _ := kitty.DiscoverSockets(base.SocketGlob)
	w.sockets = len(sockets)
	if w.reviewKitty() {
		token := existingToken(base.Token)
		active, err := runningChoices(token)
		if err != nil {
			fmt.Fprintln(out, w.clean(err.Error()))
		}
		saved, err := savedConnections(token)
		if err != nil {
			fmt.Fprintln(out, w.clean(err.Error()))
		}
		w.plan = mergeConnections(active, saved)
		for w.configureConnections() {
			menu := w.confirmStart()
			reviewed := w.reviewQR(menu)
			answer := w.prompt(menu)
			if answer == "q" {
				break
			}
			if answer == "n" || menu == disableMenu {
				return w.applyPlan(menu, answer == "y")
			}
			if answer == "y" && menu != pairMenu {
				if err := w.applyPlan(menu, true); err != nil {
					fmt.Fprintln(out, w.clean(err.Error()))
					continue
				}
			}
			pair, err := runningPairing(existingToken(base.Token), w.zh)
			if err != nil {
				fmt.Fprintln(out, w.clean(err.Error()))
				continue
			}
			fmt.Fprintln(out, t("\n[4/4] Pair your phone", "\n[4/4] 手机配对"))
			fmt.Fprintln(out, pair.URL)
			fmt.Fprintln(out, t("Setup complete. Keep this QR private.", "设置完成。请勿分享此配对码。"))
			if answer == "r" || menu == pairMenu {
				if full, _ := pairingText(pair); reviewed == string(full) {
					fmt.Fprintln(out, w.pairingInstructions())
					return nil
				}
			}
			return printPairing(out, pair, w.pairingInstructions())
		}
	}
	fmt.Fprintln(out, t("Setup cancelled.", "已取消设置。"))
	return w.input.Err()
}
