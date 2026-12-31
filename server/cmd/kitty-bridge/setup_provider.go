package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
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
func (w *setupWizard) configureProvider(reconfigure bool) string {
	t := w.t
	color := w.tty != nil && os.Getenv("NO_COLOR") == ""
	var cfTunnelName string
	var current tunnel.NamedRoute
	currentPort := w.port
	if reconfigure && w.mode == namedTunnel {
		if c := w.plan[namedTunnel]; c.Port != "" {
			currentPort = c.Port
		}
		current = tunnel.FindNamedRoute(currentPort)
		if w.tunnelEdit != nil {
			current = w.tunnelEdit.After
		}
	}
	for {
		w.check()
		_, running := w.matchingRoute()
		if !reconfigure && running && w.mode != tailnet {
			return "ready"
		}
		menu := providerMenu
		var info []string
		var cfTunnels []tunnel.CloudflaredTunnel
		var cfHasCert bool
		var cfShared bool
		var tsSuggestedPort string

		switch w.mode {
		case tailnet:
			ts := w.tsStatus
			switch {
			case reconfigure && ts.Connected:
				menu = tailscaleMenu
				if ts.URL != "" {
					info = append(info, t("Current connection · ", "当前连接 · ")+w.clean(ts.URL))
				}
				info = append(info, t("Signing in switches this computer's network immediately and may disconnect other sessions.",
					"登录会立即切换本机网络，可能中断其他会话。"))
			case ts.Err == nil || (running && errors.Is(ts.Err, tunnel.ErrTailscalePortBusy)):
				return "ready"
			case !ts.Installed:
				if runtime.GOOS == "linux" {
					menu = tailscaleInstallMenu
					info = append(info,
						t("Tailscale is not installed on this computer.", "本机尚未安装 Tailscale。"),
						t("Install automatically using the official script (may prompt for sudo), or download manually:", "可在下方直接运行官方安装脚本（可能需要输入 sudo 密码），或手动安装："),
						"  "+tailscaleInstallLink(color),
					)
				} else {
					info = append(info,
						t("Install Tailscale on your computer and phone:", "请在电脑和手机上安装 Tailscale："),
						"  "+tailscaleInstallLink(color),
						t("Then sign in on both devices and join the same tailnet.", "安装后在电脑和手机登录同一 Tailscale 私网。"),
					)
				}
			case errors.Is(ts.Err, tunnel.ErrTailscaleDisconnected):
				menu = tailscaleMenu
				info = append(info,
					fmt.Sprintf(t("Tailscale is not connected (%s).", "Tailscale 尚未连接（%s）。"), w.clean(ts.BackendState)),
					t("Connect this computer, and install Tailscale on your phone on the same tailnet:", "请先连接本机，并确保手机也安装并加入同一私网："),
					"  "+tailscaleInstallLink(color),
				)
			case errors.Is(ts.Err, tunnel.ErrTailscaleNoDNS):
				info = append(info,
					t("Tailscale is connected, but MagicDNS & HTTPS certificates are not enabled yet.", "Tailscale 已连接，但尚未开启 MagicDNS 与 HTTPS 证书。"),
					t("Enable both in your Tailscale admin console, then Recheck:", "请在 Tailscale 控制台开启后选择「重新检查」："),
					"  "+hyperlink(tailscaleAdminDNSURL, color),
				)
			case errors.Is(ts.Err, tunnel.ErrTailscalePermission):
				opCmd := "sudo tailscale set --operator=$USER"
				if user := strings.TrimSpace(os.Getenv("USER")); user != "" && !strings.ContainsAny(user, " \t\n'\"") {
					opCmd = "sudo tailscale set --operator=" + user
				}
				info = append(info,
					t("Your user account needs Tailscale operator permission to manage Serve.", "当前用户需要 Tailscale 操作员权限才能管理 Serve。"),
					t("Run this once in a terminal, then Recheck:", "在终端运行一次以下命令后选择「重新检查」："),
					"  "+w.command(opCmd),
				)
			case errors.Is(ts.Err, tunnel.ErrTailscalePortBusy):
				tsSuggestedPort = ts.SuggestedPort
				if tsSuggestedPort != "" {
					menu = tailscalePortMenu
				}
				info = append(info,
					fmt.Sprintf(t("Tailscale Serve already uses port %s.", "Tailscale Serve 端口 %s 已被占用。"), w.clean(w.port)),
					fmt.Sprintf(t("Choose a free port below or inspect %s.", "可在下方直接切换到空闲端口，或运行 %s 查看占用。"), w.command("tailscale serve status")),
				)
			default:
				detail := strings.ReplaceAll(w.clean(ts.Err.Error()), "tailscale serve status", w.command("tailscale serve status"))
				info = append(info,
					detail,
					t("Install Tailscale on both devices:", "请确保电脑和手机均已安装 Tailscale："),
					"  "+tailscaleInstallLink(color),
				)
			}

		case quickTunnel:
			if w.hasCF {
				return "ready"
			}
			menu = cloudflareInstallMenu
			info = append(info,
				t("cloudflared is required for Cloudflare Quick Tunnel.", "Cloudflare 临时隧道需要 cloudflared 组件。"),
				t("Download it automatically below, or install manually from:", "可在下方直接下载安装，或手动下载："),
				"  https://github.com/cloudflare/cloudflared/releases",
			)

		case namedTunnel:
			if reconfigure && current.Name == "" && w.named.Name != "" {
				current, currentPort = w.named, w.port
			}
			if !reconfigure && w.hasCF && w.named.Name != "" && w.named.CheckCredentials() == nil {
				return "ready"
			}
			if !w.hasCF {
				menu = cloudflareInstallMenu
				info = append(info,
					t("cloudflared is required for Cloudflare Named Tunnel.", "Cloudflare 固定域名隧道需要 cloudflared 组件。"),
					t("Download it automatically below, or install manually from:", "可在下方直接下载安装，或手动下载："),
					"  https://github.com/cloudflare/cloudflared/releases",
				)
			} else if !reconfigure && w.named.Name != "" {
				info = append(info, t("Check the credentials-file path in your Cloudflare tunnel config.", "请检查 Cloudflare 配置中 credentials-file 指向的凭据文件。"))
			} else if _, err := newTunnelConfigPath(); err == nil || (reconfigure && current.Name != "") {
				cfHasCert = tunnel.HasCloudflaredCert()
				cfShared = current.Name != "" && !current.CanSwitchTunnel()
				if cfShared {
					info = append(info, t("This config has other routes. You can edit the bridge hostname and port.",
						"配置中有其他转发规则。可修改桥接的域名和端口。"))
				} else {
					cfTunnels = tunnel.LocalCloudflaredTunnels()
					if cfHasCert && cfTunnelName == "" {
						cfTunnelName = tunnel.DefaultTunnelName()
					}
				}
				if !cfHasCert && len(cfTunnels) == 0 && current.Name == "" {
					menu = cloudflareLoginMenu
					info = append(info,
						t("Use a domain you manage in Cloudflare. Sign in first to authorize your domain.",
							"请使用你在 Cloudflare 托管的域名。先登录以授权域名。"),
					)
				} else {
					menu = cloudflareTunnelMenu
					if current.Name != "" {
						info = append(info, t("Current hostname · ", "当前域名 · ")+w.clean(current.Hostname))
					} else if len(cfTunnels) == 0 {
						info = append(info,
							t("Signed in to Cloudflare. Create a tunnel next — no manual UUID needed.",
								"已登录 Cloudflare。下一步自动创建隧道，无需手动复制 UUID。"),
						)
					} else {
						info = append(info,
							t("Select a local tunnel below (or create a new one), then enter your hostname.",
								"选择下方已有隧道（或新建隧道），然后输入要绑定的域名即可。"),
						)
					}
				}
			} else {
				info = append(info,
					t("Keep your existing ~/.cloudflared/config.yml or config.yaml. Match its port or add an ingress rule before the catch-all:",
						"保留已有的 ~/.cloudflared/config.yml 或 config.yaml。修改桥接端口，或在兜底规则前添加转发规则："),
					"  - hostname: kitty.example.com",
					"    service: http://127.0.0.1:"+w.port,
					fmt.Sprintf(t("Replace the example hostname with your own and validate with %s.",
						"请将示例域名换成自己的域名，再运行 %s 检查。"), w.command("cloudflared tunnel ingress validate")),
				)
			}
		}

		p := &setupPrompt{
			menu:            menu,
			providerInfo:    info,
			cfTunnels:       cfTunnels,
			cfHasCert:       cfHasCert,
			cfTunnelName:    cfTunnelName,
			cfCurrent:       current,
			cfShared:        cfShared,
			tsSuggestedPort: tsSuggestedPort,
			notice:          w.notice,
		}
		w.notice = ""
		answer := w.runPrompt(p)
		switch {
		case answer == "quit" || answer == "back":
			return answer
		case answer == "recheck" && menu == tailscaleMenu:
			reconfigure = false
		case answer == "port":
			if w.changePort() && w.mode == tailnet {
				reconfigure = false
			}
		case answer == "use-port":
			if tsSuggestedPort != "" {
				w.port = tsSuggestedPort
				w.notice = t("Switched to port ", "已切换至端口 ") + w.port
			}
		case answer == "install-ts":
			var stdin *os.File
			if w.tty != nil {
				stdin = w.tty
			}
			if err := tunnel.InstallTailscaleLinux(context.Background(), stdin, w.out); err != nil {
				fmt.Fprintln(w.out, t("Could not install Tailscale:", "安装 Tailscale 失败："), w.clean(err.Error()))
			} else {
				w.notice = t("Tailscale installed", "Tailscale 安装完成")
			}
		case answer == "connect" || answer == "connect-headscale":
			var serverURL string
			if answer == "connect-headscale" {
				serverURL = strings.TrimSpace(w.runPrompt(&setupPrompt{menu: headscaleServerMenu}))
				if serverURL == "quit" {
					return "quit"
				}
				if serverURL == "" || serverURL == "back" {
					continue
				}
				if !strings.Contains(serverURL, "://") {
					serverURL = "https://" + serverURL
				}
				if !tunnel.ValidLoginServer(serverURL) {
					fmt.Fprintln(w.out, t("Enter a valid Headscale URL (e.g. https://hs.example.com).", "请输入有效的 Headscale 地址（如 https://hs.example.com）。"))
					continue
				}
			}
			connect := tunnel.ConnectTailscaleWithServer
			if w.tsStatus.Connected {
				connect = tunnel.LoginTailscale
			}
			if err := connect(serverURL, w.out); err != nil {
				w.printTailscaleConnectErr(err)
			} else {
				reconfigure = false
			}
		case answer == "install-cf":
			path, err := tunnel.InstallCloudflared(context.Background(), w.out)
			if err != nil {
				fmt.Fprintln(w.out, t("Could not download cloudflared:", "下载 cloudflared 失败："), w.clean(err.Error()))
			} else {
				w.notice = t("Installed cloudflared at ", "已安装 cloudflared：") + w.clean(path)
			}
		case answer == "login":
			if err := tunnel.LoginCloudflared(w.out); err != nil {
				fmt.Fprintln(w.out, t("Cloudflare sign-in failed.", "Cloudflare 登录失败。"), w.clean(err.Error()))
			} else if tunnel.HasCloudflaredCert() {
				w.notice = t("Signed in to Cloudflare", "已登录 Cloudflare")
			}
		case answer == "create-tunnel" || answer == "current-tunnel" || strings.HasPrefix(answer, "tunnel:"):
			var selected tunnel.CloudflaredTunnel
			createdNew := answer == "create-tunnel"
			if createdNew {
				created, err := tunnel.CreateCloudflaredTunnel(cfTunnelName, w.out)
				if err != nil {
					fmt.Fprintln(w.out, w.clean(err.Error()))
					continue
				}
				selected = created
				cfTunnelName = ""
			} else if answer != "current-tunnel" {
				for _, tun := range cfTunnels {
					if answer == "tunnel:"+tun.ID {
						selected = tun
						break
					}
				}
			}
			result, err := w.finishTunnelConfig(current, currentPort, selected, cfHasCert, createdNew)
			if err != nil {
				fmt.Fprintln(w.out, w.clean(err.Error()))
				continue
			}
			if result != "" {
				return result
			}
		}
	}
}

// Never shadow an existing config.yaml by creating config.yml.
func newTunnelConfigPath() (string, error) {
	dir, err := tunnel.CloudflaredDir()
	if err != nil {
		return "", err
	}
	for _, file := range []string{"config.yml", "config.yaml"} {
		if _, err := os.Lstat(filepath.Join(dir, file)); err == nil {
			return "", os.ErrExist
		} else if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
	}
	return filepath.Join(dir, "config.yml"), nil
}

func suggestedTunnelHostname(currentHost, tunnelName string, createdNew bool) string {
	currentHost = strings.ToLower(strings.TrimSpace(currentHost))
	tunnelName = strings.ToLower(strings.TrimSpace(tunnelName))
	if !createdNew || currentHost == "" || tunnelName == "" {
		return currentHost
	}
	if dot := strings.IndexByte(currentHost, '.'); dot > 0 {
		rest := currentHost[dot+1:]
		candidate := tunnelName + "." + currentHost
		if strings.Contains(rest, ".") {
			candidate = tunnelName + "." + rest
		}
		if tunnel.ValidHostname(candidate) {
			return candidate
		}
	}
	return currentHost
}

func (w *setupWizard) finishTunnelConfig(current tunnel.NamedRoute, currentPort string, tun tunnel.CloudflaredTunnel, hasCert, createdNew bool) (string, error) {
	t := w.t
	if tun.ID != "" {
		if info, err := os.Stat(tun.CredentialsPath); err != nil || !info.Mode().IsRegular() {
			return "", errors.New(t("Tunnel credentials file not found in ~/.cloudflared.", "在 ~/.cloudflared 中找不到隧道凭据文件。"))
		}
	}
	prompt := &setupPrompt{
		menu:          hostnameMenu,
		hostnameValue: suggestedTunnelHostname(current.Hostname, tun.Name, createdNew),
	}
	if createdNew {
		prompt.cfTunnelName = tun.Name
	}
	host := strings.ToLower(strings.TrimSpace(w.runPrompt(prompt)))
	if host == "quit" {
		return "quit", nil
	}
	if host == "" || host == "back" {
		return "", nil
	}
	if !tunnel.ValidHostname(host) {
		return "", errors.New(t("Enter a hostname without a scheme, wildcard or path.", "请输入不含协议、通配符和路径的域名。"))
	}
	if current.Name != "" {
		if tun.ID == "" && host == current.Hostname && w.port == currentPort {
			w.named = current
			return "ready", nil
		}
		// Edits stay in memory until Review & Apply. Always rebuild from the
		// original route when revisiting a pending edit.
		before := current
		if edit := w.tunnelEdit; edit != nil {
			before, currentPort = edit.Before, edit.OldPort
			if tun.ID == "" {
				tun = edit.Replacement
			}
		}
		edit, err := before.Edit(currentPort, w.port, host, tun)
		if err != nil {
			return "", err
		}
		// Preview only the affected fields. Other config values may be secret.
		preview := fmt.Sprintf("tunnel: %s\nhostname: %s\nservice: http://127.0.0.1:%s", w.clean(edit.After.Name), host, w.port)
		answer := w.runPrompt(&setupPrompt{menu: confirmTunnelConfigMenu, cfCurrent: current, configPreview: preview, cfHasCert: hasCert})
		if answer == "quit" {
			return "quit", nil
		}
		if answer != "save-config" {
			return "", nil
		}
		w.tunnelEdit = edit
		w.named = edit.After
		return "ready", nil
	}

	path, err := newTunnelConfigPath()
	if err != nil {
		return "", err
	}
	config := fmt.Sprintf("tunnel: %s\ncredentials-file: %q\ningress:\n  - hostname: %s\n    service: http://127.0.0.1:%s\n  - service: http_status:404\n", tun.ID, tun.CredentialsPath, host, w.port)
	confirm := w.runPrompt(&setupPrompt{
		menu:          confirmTunnelConfigMenu,
		configPreview: config,
		cfHasCert:     hasCert,
	})
	if confirm == "quit" {
		return "quit", nil
	}
	if confirm != "save-config" {
		return "", nil
	}
	if _, err := newTunnelConfigPath(); err != nil {
		return "", err
	}
	if err := createOnce(path, []byte(config)); err != nil {
		return "", err
	}
	w.named = tunnel.FindNamedRoute(w.port)
	if w.named.Name != tun.ID || w.named.Hostname != host {
		return "", errors.New(t("Cloudflare settings changed. Check the config and try again.", "Cloudflare 配置已改变，请检查后重试。"))
	}
	w.configureTunnelDNS(tun.ID, host, hasCert)
	return "ready", nil
}

func (w *setupWizard) applyTunnelEdit() error {
	edit := w.tunnelEdit
	if edit == nil || w.plan[namedTunnel].Named != edit.After {
		return nil
	}
	if !w.plan.enabled(namedTunnel) {
		w.plan[namedTunnel] = setupChoice{Mode: namedTunnel, Named: edit.Before, Port: edit.OldPort, Disabled: true}
		w.tunnelEdit = nil
		return nil
	}
	backup, err := edit.Apply()
	if err != nil {
		return err
	}
	fmt.Fprintf(w.out, w.t("Backup  %q\n", "备份  %q\n"), backup)
	w.tunnelEdit = nil
	if edit.Before.Name != edit.After.Name || edit.Before.Hostname != edit.After.Hostname {
		w.configureTunnelDNS(edit.After.Name, edit.After.Hostname, tunnel.HasCloudflaredCert())
	}
	return nil
}

func (w *setupWizard) configureTunnelDNS(id, host string, hasCert bool) {
	t := w.t
	if hasCert {
		if err := tunnel.RouteCloudflaredDNS(id, host, w.out); err != nil {
			if errors.Is(err, tunnel.ErrCloudflaredDNSExists) {
				choice := w.runPrompt(&setupPrompt{
					menu: confirmOverwriteDNSMenu,
					providerInfo: []string{
						fmt.Sprintf(t("A DNS record for %s already exists in Cloudflare.", "Cloudflare 中已存在 %s 的 DNS 记录。"), w.clean(host)),
						t("Overwrite it only if it belonged to an old tunnel you no longer use.", "仅在该记录属于已弃用的旧隧道时选择覆盖。"),
					},
				})
				if choice == "overwrite-dns" {
					if err := tunnel.RouteCloudflaredDNSOverwrite(id, host, w.out); err != nil {
						fmt.Fprintln(w.out, t("Config saved, but overwriting DNS failed:", "配置已保存，但覆盖 DNS 记录失败："), w.clean(err.Error()))
						fmt.Fprintln(w.out, "  "+w.command("cloudflared tunnel route dns --overwrite-dns "+id+" "+host))
						w.notice = t("Config saved — check DNS record", "配置已保存 — 请检查 DNS 记录")
					} else {
						w.notice = t("Config saved & DNS updated for ", "配置已保存并已更新域名 ") + host
					}
					return
				}
				w.notice = t("Config saved — existing DNS record kept", "配置已保存 — 已保留原有 DNS 记录")
				return
			}
			fmt.Fprintln(w.out, t("Config saved, but automatic DNS routing did not complete:", "配置已保存，但自动配置 DNS 未完成："), w.clean(err.Error()))
			fmt.Fprintln(w.out, "  "+w.command("cloudflared tunnel route dns "+id+" "+host))
			w.notice = t("Config saved — check DNS record", "配置已保存 — 请检查 DNS 记录")
		} else {
			w.notice = t("Config saved & DNS configured for ", "配置已保存并自动绑定域名 ") + host
		}
		return
	}
	fmt.Fprintln(w.out, t("Config saved. If the DNS record is missing, run:",
		"配置已保存。如尚未创建 DNS 记录，请运行："))
	fmt.Fprintln(w.out, "  "+w.command("cloudflared tunnel route dns "+id+" "+host))
	w.notice = t("Config saved for ", "已保存配置：") + host
}

func (w *setupWizard) printTailscaleConnectErr(err error) {
	t := w.t
	if errors.Is(err, tunnel.ErrTailscalePermission) {
		opCmd := "sudo tailscale set --operator=$USER"
		if user := strings.TrimSpace(os.Getenv("USER")); user != "" && !strings.ContainsAny(user, " \t\n'\"") {
			opCmd = "sudo tailscale set --operator=" + user
		}
		fmt.Fprintln(w.out, t("Could not connect: operator permission required. Run:", "连接失败：需要操作员权限，请运行："))
		fmt.Fprintln(w.out, "  "+w.command(opCmd))
		return
	}
	fmt.Fprintln(w.out, t("Could not connect. Check Tailscale permissions.", "连接失败，请检查 Tailscale 权限。"), w.clean(err.Error()))
}
