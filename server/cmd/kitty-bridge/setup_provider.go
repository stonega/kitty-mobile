package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/stonega/kitty-mobile/server/internal/tunnel"
)

// Match the provider colors in the connection menu. Keep copied commands
// free of prompt characters and leave non-terminal output unstyled.
func providerCommand(command string, color bool) string {
	if !color || os.Getenv("NO_COLOR") != "" {
		return command
	}
	if strings.HasPrefix(command, "cloudflared ") {
		return warn.Render(command)
	}
	return accent.Render(command)
}

func (w *setupWizard) command(command string) string {
	return providerCommand(command, w.tty != nil)
}

// Check only the selected provider. No listener or tunnel starts during setup.
func (w *setupWizard) configureProvider() string {
	t := w.t
	for {
		w.check()
		if _, ok := w.matchingRoute(); ok {
			return "ready"
		}
		menu := providerMenu
		switch w.mode {
		case tailnet:
			err := tunnel.CheckTailscale(w.port, false)
			if err == nil {
				return "ready"
			}
			fmt.Fprintln(w.out, t("\nSet up Tailscale", "\n配置 Tailscale"))
			fmt.Fprintln(w.out, t("Install Tailscale on your computer and phone.", "请在电脑和手机上安装 Tailscale。"))
			fmt.Fprintln(w.out, tailscaleInstallLink(w.tty != nil && os.Getenv("NO_COLOR") == ""))
			if w.hasTS {
				detail := strings.ReplaceAll(w.clean(err.Error()), "tailscale serve status", w.command("tailscale serve status"))
				fmt.Fprintln(w.out, detail)
				if errors.Is(err, tunnel.ErrTailscaleDisconnected) {
					menu = tailscaleMenu
				}
			}
			fmt.Fprintf(w.out, t("Connect both devices to the same tailnet. On Linux, run %s if needed.\n",
				"请让两台设备加入同一私网。Linux 上可运行 %s 连接。\n"), w.command("tailscale up"))
		case namedTunnel:
			if w.hasCF && w.named.Name != "" && w.named.CheckCredentials() == nil {
				return "ready"
			}
			fmt.Fprintln(w.out, t("\nSet up Cloudflare Named Tunnel", "\n配置 Cloudflare 命名隧道"))
			if !w.hasCF {
				fmt.Fprintln(w.out, t("Install cloudflared in PATH or ~/.local/bin.", "请把 cloudflared 安装到 PATH 或 ~/.local/bin。"))
				fmt.Fprintln(w.out, "https://github.com/cloudflare/cloudflared/releases")
			} else if w.named.Name != "" {
				fmt.Fprintln(w.out, t("Check the credentials-file path in your Cloudflare tunnel config.", "请检查 Cloudflare 配置中 credentials-file 指向的凭据文件。"))
			} else if _, err := newTunnelConfigPath(); err == nil {
				menu = cloudflareMenu
				fmt.Fprintln(w.out, t("Use a domain you manage in Cloudflare. For a new tunnel, run in another terminal",
					"请使用你在 Cloudflare 管理的域名。如需新隧道，在另一个终端运行"))
				fmt.Fprintf(w.out, "  %s\n  %s\n", w.command("cloudflared tunnel login"), w.command("cloudflared tunnel create kitty-mobile"))
				fmt.Fprintln(w.out, t("Keep the tunnel UUID. Choose Create config to link its hostname.",
					"记下隧道 UUID，选择「新建配置」关联域名。"))
			} else {
				fmt.Fprintln(w.out, t("Keep your existing ~/.cloudflared/config.yml or config.yaml. Match its port or add an ingress rule before the catch-all.",
					"保留已有的 ~/.cloudflared/config.yml 或 config.yaml。修改桥接端口，或在兜底规则前添加转发规则。"))
				fmt.Fprintln(w.out, "  - hostname: kitty.example.com\n    service: http://127.0.0.1:"+w.port)
				fmt.Fprintf(w.out, t("Replace the example hostname with your own and validate with %s.\n",
					"请将示例域名换成自己的域名，再运行 %s 检查。\n"), w.command("cloudflared tunnel ingress validate"))
			}
		}
		switch answer := w.prompt(menu); answer {
		case "q", "b":
			return answer
		case "p":
			w.changePort()
		case "u":
			if err := tunnel.ConnectTailscale(w.out); err != nil {
				fmt.Fprintln(w.out, t("Could not connect. Check Tailscale permissions.", "连接失败，请检查 Tailscale 权限。"), w.clean(err.Error()))
			}
		case "c":
			if err := w.createTunnelConfig(); err != nil {
				fmt.Fprintln(w.out, w.clean(err.Error()))
			}
		}
	}
}

// Never shadow an existing config.yaml by creating config.yml.
func newTunnelConfigPath() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(home, ".cloudflared")
	for _, file := range []string{"config.yml", "config.yaml"} {
		if _, err := os.Lstat(filepath.Join(dir, file)); err == nil {
			return "", os.ErrExist
		} else if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
	}
	return filepath.Join(dir, "config.yml"), nil
}

var tunnelUUID = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

func (w *setupWizard) createTunnelConfig() error {
	t := w.t
	id := w.ask(t("Tunnel UUID", "隧道 UUID"))
	if id == "q" {
		return nil
	}
	if !tunnelUUID.MatchString(id) {
		return errors.New(t("Enter the UUID printed by cloudflared tunnel create.", "请输入 cloudflared tunnel create 输出的 UUID。"))
	}
	path, err := newTunnelConfigPath()
	if err != nil {
		return err
	}
	credentials := filepath.Join(filepath.Dir(path), id+".json")
	if info, err := os.Stat(credentials); err != nil || !info.Mode().IsRegular() {
		return errors.New(t("No credentials file for this UUID in ~/.cloudflared.", "在 ~/.cloudflared 中找不到该 UUID 的凭据文件。"))
	}
	host := w.ask(t("Public hostname (e.g. kitty.example.com)", "公网域名（如 kitty.example.com）"))
	if host == "q" {
		return nil
	}
	if !tunnel.ValidHostname(host) {
		return errors.New(t("Enter a hostname without a scheme, wildcard or path.", "请输入不含协议、通配符和路径的域名。"))
	}
	config := fmt.Sprintf("tunnel: %s\ncredentials-file: %q\ningress:\n  - hostname: %s\n    service: http://127.0.0.1:%s\n  - service: http_status:404\n", id, credentials, host, w.port)
	fmt.Fprintln(w.out, t("Proposed ~/.cloudflared/config.yml", "将创建 ~/.cloudflared/config.yml"))
	fmt.Fprint(w.out, config)
	if w.ask(t("Create this file? [y/N]", "创建此文件吗？[y/N]")) != "y" {
		return nil
	}
	if _, err := newTunnelConfigPath(); err != nil {
		return err
	}
	if err := createOnce(path, []byte(config)); err != nil {
		return err
	}
	fmt.Fprintln(w.out, t("Config saved. If the DNS record is missing, run in another terminal before starting",
		"配置已保存。如尚未创建 DNS 记录，请在启动前在另一个终端运行"))
	fmt.Fprintln(w.out, "  "+w.command("cloudflared tunnel route dns "+id+" "+host))
	return nil
}
