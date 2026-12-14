package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/stonega/kitty-mobile/server/internal/kitty"
	"golang.org/x/sys/unix"
)

// Keep the reviewed contents in memory. Never display arbitrary kitty.conf
// lines, which may contain passwords, commands or terminal control characters.
type setupPlan struct {
	path, additions, backup string
	original                []byte
	exists                  bool
	applied                 bool
	conflict                string
	err                     error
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

func (m *uiModel) setupKey(key string) {
	switch key {
	case "r":
		m.setup = inspectSetup(m.base.SocketGlob)
		m.check()
	case "y":
		if m.setup.additions == "" || m.setup.err != nil || !m.setupFits() {
			return
		}
		backup, err := m.setup.apply()
		if err != nil {
			m.setup.err = err
		} else {
			m.setup = inspectSetup(m.base.SocketGlob)
			m.setup.applied = true
			m.check()
		}
		m.setup.backup = backup
	case "enter", "s":
		// Skip allows users with includes or a custom socket to continue.
		if key == "enter" && (m.setup.err != nil || m.setup.conflict != "" || m.setup.additions != "") {
			return
		}
		m.setup = setupPlan{}
		m.setupRemote = true
		m.mode = quickTunnel
		m.page = picker
		m.check()
	}
}

func setupReport(zh bool, glob string) string {
	sockets, _ := kitty.DiscoverSockets(glob)
	m := uiModel{zh: zh, setup: inspectSetup(glob), sockets: len(sockets)}
	body, _ := m.setupPanel()
	return body + "\n" + m.t("Dry run. Nothing changed.", "仅预览，未做任何更改。")
}

func (m *uiModel) setupPanel() (string, string) {
	t, p := m.t, m.setup
	lines := []string{t("Set up Kitty Mobile", "初始化 Kitty Mobile"), fmt.Sprintf("  %q", p.path)}
	if p.backup != "" {
		lines = append(lines, fmt.Sprintf(t("Backup  %q", "备份  %q"), p.backup))
	}
	help := t("R Recheck   S Skip   Esc Cancel", "R 重新检查   S 跳过   Esc 取消")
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
		help = t("Y Apply   S Skip   R Recheck   Esc Cancel", "Y 应用   S 跳过   R 重新检查   Esc 取消")
	default:
		lines = append(lines, t("Kitty settings ready.", "Kitty 设置已就绪。"))
		if m.sockets == 0 || p.applied {
			lines = append(lines, t("Open a new Kitty process for the sessions you want to share.", "请新开一个 Kitty 进程，用它运行要共享的会话。"))
		}
		lines = append(lines, t("Choose remote access or skip it to pair on the same Wi-Fi.", "下一步选择远程连接，或跳过远程连接，仅在同一 Wi-Fi 下配对。"))
		help = t("Enter Continue   R Recheck   Esc Cancel", "Enter 继续   R 重新检查   Esc 取消")
	}
	return strings.Join(lines, "\n"), help
}
