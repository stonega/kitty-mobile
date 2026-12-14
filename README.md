# Kitty Mobile

Control your [Kitty](https://sw.kovidgoyal.net/kitty/) terminal sessions from your phone. Check on a running command, reply to a coding agent, or pick up where you left off.

[Manual setup](#manual-setup) · [Agent setup](#agent-setup) · [Cloudflare Tunnel](#cloudflare-tunnel) · [中文快速上手](docs/quickstart.zh-CN.md)

## Quick start

You need Kitty on **Linux or macOS** (Intel or ARM64) and an Android phone or iPhone. Start on the same trusted Wi-Fi. Choose one desktop setup below, then [pair your phone](#pair-your-phone).

### Manual setup

Run **one** command on the computer that runs Kitty. Use your regular account, without `sudo`.

**Same Wi-Fi only** works without a Cloudflare account or an internet-facing URL.

```sh
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --lan
```

**Wi-Fi and mobile data** adds a public HTTPS address through [Cloudflare Tunnel](#cloudflare-tunnel).

```sh
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --tunnel
```

The [installer](scripts/install.sh) puts `kitty-bridge` in `~/.local/bin`, backs up an existing `kitty.conf` before adding missing settings, and starts the bridge in your terminal. Keep the terminal open. If it finds conflicting Kitty settings or `--tunnel` detects an existing Cloudflare configuration, follow the printed instructions before starting.

Both modes listen on all interfaces on port `8787`. LAN traffic uses HTTP. Use a trusted network and keep the port closed on your router.

### Agent setup

Paste this into a coding agent running **on your computer**. For mobile data, change “LAN only” to “LAN and Cloudflare Tunnel”.

```text
Set up https://github.com/stonega/kitty-mobile for LAN only on this computer.
Read scripts/install.sh, check my OS and Kitty settings, and run the installer
with --configure-kitty. Add --with-cloudflared only if I requested remote access.
Keep my existing settings and sessions. Flag conflicts instead of overwriting them.
Verify ~/.local/bin/kitty-bridge -version. Don't start a service or tunnel,
display a QR code, or read any tokens. Tell me whether to open a new Kitty
process and give me the exact command to start pairing in my own terminal.
```

Run the command the agent gives you in a private terminal. Keep that terminal open.

### Pair your phone

1. **Open a new Kitty process** if the installer changed your configuration. A new tab in an old process keeps the old settings. You can leave existing work running.
2. **Open Kitty Mobile** on your phone. If you don't have the app yet, use [Expo Go](#run-the-app-with-expo-go).
3. **Scan the bridge QR code** in Kitty Mobile under **Settings → Add Server → Scan kitty-bridge Pairing QR**. Allow camera access, then tap **Test & Add**.
4. **Open a session** on the phone. Run `pwd` in an idle desktop shell and check that the same output appears on your phone.

Keep the pairing QR private. It contains the token that grants access to your terminal. Press `Ctrl+C` in the bridge terminal to stop sharing.

### Use one computer on several networks

In **Settings**, edit the server and tap **Add LAN address** to enter the computer's address on another network, such as `http://10.0.0.3:8787`. If you scan a bridge QR with the same remote URL, the app opens the existing server and adds any new LAN address. Review the list and tap **Test & Update**.

The app checks all saved LAN addresses in parallel and uses the first one that responds. If none respond, it tries the remote URL when configured.

### Preview files in terminal output

Update both Kitty Mobile and kitty-bridge. Tap a file, select the file or a folder, then request read-only access. On the computer, verify the path in the new Kitty window. Press **→** to select **Allow**, then **Enter** to open the preview on your phone. **Deny** is selected by default. Press **Esc** or close the window to decline. Press **L** to switch languages.

The default `ask` policy requires a graphical desktop. If Kitty cannot start, the bridge tries Zenity on Linux or a system dialog on macOS. Temporary grants last up to one hour and end when the bridge stops. Manage remembered paths and pending requests in **Settings → File preview access**. Devices sharing a pairing token share these permissions.

For automatic previews under the live Kitty working directory, append `-preview-policy auto` to your bridge command. Other paths still require approval. For a fixed allowlist, use `-preview-policy manual -preview-root "$HOME/path/to/project"`. Choose small, trusted project folders that contain no secrets.

Tap a path such as `./README.md`, `src/app.ts:42:7`, `./output.png` or `./demo.mp4` in a terminal or Reader. Long-press a terminal path to copy it. Markdown links resolve beside the document. Relative paths in old output may refer to a different working directory, so check the proposed path in Reader or Scrollback. Tap the filename to copy its path. Back returns to the document or terminal.

The [preview guide](docs/file-preview-plan.zh-CN.md) lists the 16 built-in categories and size limits. Media support depends on device codecs. For PDFs, unsupported formats or files over the preview limit, tap **Open with system**. This downloads a full temporary copy to your phone for an Android viewer or iOS Quick Look. If no viewer is available, choose **Save or share**.

### Preview a website or Expo project

Update both the desktop bridge and the [native app](docs/reference.md#mobile-builds). Start a development server in Kitty. With **Settings → Development previews** enabled, the foreground app checks every few seconds and shows buttons on the matching session card and in its terminal. The bridge checks local listeners owned by Kitty processes, uses terminal URLs as hints and probes `/` or `/_expo/open`. Detached servers, SSH sessions and containers may not be detected.

- Tap **Preview** to open a local HTTP site, including one bound to `127.0.0.1`. Same-origin HTTP and WebSocket traffic uses the existing bridge. Use relative API paths because other hard-coded localhost ports stay on the phone.
- For compatible Expo projects, run `bunx expo start --go` in Kitty and install the matching Expo Go on the phone. On Android, **Expo Go** forwards Metro on the same port, including with `--localhost`. On iPhone, use a reachable LAN address or an independent Expo tunnel with `bunx expo start --go --tunnel`. Development builds with custom native modules still require their own client.

### Connect Android debugging over the bridge

Use a native Kitty Mobile build on Android 11 or later. Install Android SDK Platform-Tools on the computer and make `adb` available to the bridge. Use HTTPS outside your trusted LAN. The phone can be on a different Wi-Fi network from the computer. Android may turn off wireless debugging on mobile data alone.

1. Enable **Wireless debugging** in Android Developer options. In Kitty Mobile, open **Settings → Development previews → Remote ADB → Pair device**. Verify the computer address before approving.
2. Open **Pair device with pairing code** in Android settings. Keep that dialog open and reply to the Kitty notification with the pairing port, a space and the six-digit code. Split-screen entry also works.
3. If automatic detection fails, enter the separate connection port from **IP address & port** and tap **Connect**. For subsequent sessions, tap **Connect** directly.
4. Run `adb devices` on the computer. The loopback serial shown in the app should be listed as `device`. It may change on reconnect.

Only pair trusted computers. ADB grants shell, app installation and screenshot access. Stop ADB and Metro individually from the notification or Settings. Each Android relay expires after an hour. Forget the computer in Android's wireless debugging settings to revoke authorization. Running Kitty Mobile itself in Expo Go omits the native relays.

### Resume a draft

You can keep typing while disconnected or switch windows mid-prompt. **Filter → With drafts** shows windows with unsent text or an image. The app keeps drafts in memory until you send them, close the window from the app, change the server connection details, remove the profile or quit the app. Long-press the image button to paste a clipboard image again.

Reconnecting never sends a draft. If a send is unconfirmed, check the desktop terminal before trying again. Kitty may have received the input even if the reply was lost.

### Dictate a prompt

In a [native build](docs/reference.md#mobile-builds), tap the microphone beside the image button. Choose a language at the top of the screen, download its pack, then tap **Start dictation**. The next time you tap the microphone, a cached pack starts listening immediately. Switch languages before speaking.

Turn on **Voice input by default** in Settings to replace the empty prompt field with a wide microphone button. Tap the keyboard icon to type. Existing text drafts stay visible until sent or cleared.

The button shows download progress and then a live waveform during dictation. When recording begins, Kitty Mobile asks other players to pause. Each player decides whether to resume when recording ends.

The title changes to **Listening** while the dot-matrix display previews your words. When the send icon appears beside the waveform, tap anywhere on the button to send the final text along with the current draft and any attached image. This respects the input bar's Enter setting. While disconnected, the save icon means the button keeps the result as a draft for manual sending. Closing the display or leaving the app cancels dictation. Audio stays on the phone. RAW mode and Expo Go keep keyboard input only.

### Run the app with Expo Go

Install [Expo Go](https://expo.dev/go) on your phone. With Git, Node.js and [Bun](https://bun.sh/) installed on your computer, run these commands in a **second terminal**.

```sh
git clone https://github.com/stonega/kitty-mobile.git
cd kitty-mobile/mobile
bun install
bun run start
```

Scan the **Expo QR** with Expo Go on Android or Camera on iOS to load the app. Leave Expo running. Inside Kitty Mobile, [scan the bridge QR](#pair-your-phone) from the first terminal to connect to your computer. You can also [build a standalone app](docs/reference.md#mobile-builds).

## Cloudflare Tunnel

**For a temporary address**, use the `--tunnel` install command above. It installs `cloudflared` if needed. With no existing tunnel configuration, the bridge starts a Quick Tunnel without a login or domain. The QR contains both your LAN address and a public `https://….trycloudflare.com` address. Scan again when that address changes.

**To check remote access**, turn off Wi-Fi on the phone and refresh the session list. Look for `REMOTE`. On your home Wi-Fi the app prefers `LAN`.

<details>
<summary><strong>Use a fixed hostname with a named tunnel</strong></summary>

Use a domain you manage in Cloudflare. Stop any foreground bridge with `Ctrl+C` first. These steps use a [locally managed tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/create-local-tunnel/). If you already have a tunnel, see the next section before changing anything.

1. Install `cloudflared` with the installer option `--with-cloudflared` if needed. Sign in and create a tunnel. Save the UUID and the full path to the credentials file printed by the command.

   ```sh
   export PATH="$HOME/.local/bin:$PATH"
   cloudflared tunnel login
   cloudflared tunnel create kitty-mobile
   ```

2. Create `~/.cloudflared/config.yml`. Replace the UUID, credentials path and hostname with your own values. Keep the final catch-all rule.

   ```yaml
   tunnel: YOUR_TUNNEL_UUID
   credentials-file: /absolute/path/to/YOUR_TUNNEL_UUID.json
   ingress:
     - hostname: kitty.example.com
       service: http://127.0.0.1:8787
     - service: http_status:404
   ```

3. Replace `kitty.example.com` below with the same hostname. Validate the rules, create the DNS record once, and start the bridge.

   ```sh
   cloudflared tunnel ingress validate
   cloudflared tunnel route dns kitty-mobile kitty.example.com
   ~/.local/bin/kitty-bridge -tunnel
   ```

4. Check that the QR heading shows your hostname. Open `https://kitty.example.com/api/health` with your hostname and look for `"ok":true`. Pair again to save the new address.

</details>

<details>
<summary><strong>Reuse an existing tunnel</strong></summary>

The `--tunnel` installer skips automatic startup if it finds `~/.cloudflared/config.yml` or `config.yaml`. Keep existing configurations intact.

- **Bridge starts the tunnel.** `kitty-bridge -tunnel` reads the tunnel ID and first ingress hostname from `~/.cloudflared/config.yml`. Make sure that hostname routes to `http://127.0.0.1:8787`. For a different ingress rule, pass `-tunnel-name YOUR_TUNNEL_UUID -public-url https://kitty.example.com`.
- **Cloudflared is already running.** Route your chosen hostname to `http://127.0.0.1:8787` in your existing tunnel. Run `~/.local/bin/kitty-bridge -public-url https://kitty.example.com` with your hostname. Add `-addr 0.0.0.0:8787` for direct LAN access on trusted networks.

</details>

## Reconnect and troubleshoot

After installation, start the bridge directly. Use `~/.local/bin/kitty-bridge -addr 0.0.0.0:8787` for LAN or `~/.local/bin/kitty-bridge -tunnel` for Cloudflare.

| Symptom | What to check |
| --- | --- |
| No QR code | Run the printed start command in a private terminal. Output redirection skips automatic pairing. The bare bridge listens only on the computer. |
| Phone can't connect | Open `http://YOUR_LAN_IP:8787/api/health` on the phone using the computer's Wi-Fi IP. Check local network permissions, guest Wi-Fi isolation and your firewall. |
| Connected but no sessions | Check for `allow_remote_control socket-only` and `listen_on unix:/tmp/kitty` in `kitty.conf`. Open a new Kitty process and refresh. For custom socket paths, set `KITTY_SOCKET_GLOB`. |
| Port 8787 is busy | Check `~/.local/bin/kitty-bridge -service-status` and any open bridge terminals before starting another copy. |

[Installer and CLI options](docs/reference.md) · [Autostart](docs/reference.md#background-service) · [Uninstall](docs/reference.md#uninstall) · [API](docs/reference.md#api-overview) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
