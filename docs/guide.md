# Kitty Mobile user guide

[Quick start](../README.md#quick-start) · [CLI reference](reference.md) · [中文快速上手](quickstart.zh-CN.md)

| Task | Jump to |
| --- | --- |
| Set up | [Manual setup](#manual-setup) · [Agent setup](#agent-setup) · [Expo Go](#run-the-app-with-expo-go) · [Pair your phone](#pair-your-phone) |
| Connect | [Multiple networks](#use-one-computer-on-several-networks) · [Tailscale](#tailscale) · [Cloudflare Tunnel](#cloudflare-tunnel) |
| Send input | [Prompt templates](#reuse-a-prompt) · [Drafts](#resume-a-draft) · [Dictation](#dictate-a-prompt) |
| Preview and debug | [Images](#see-inline-terminal-images) · [Files](#preview-files-in-terminal-output) · [Web and Expo](#preview-a-website-or-expo-project) · [Remote ADB](#connect-android-debugging-over-the-bridge) |
| Maintain | [Bridge commands and uninstall](#manage-the-bridge) · [Troubleshooting](#reconnect-and-troubleshoot) |

## Setup

You need [Kitty](https://sw.kovidgoyal.net/kitty/) on Linux or macOS (x86-64 or ARM64) and an Android phone or iPhone. Set up the desktop bridge manually or with a coding agent, then pair your phone.

### Manual setup

Use your regular account on the computer running Kitty. **No sign-up or domain is required** for Wi-Fi or temporary remote access.

```sh
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --setup
```

The [installer](../scripts/install.sh) installs `kitty-bridge` and runs `kitty-bridge setup` in your current terminal (`cloudflared` is downloaded on demand only if you enable Cloudflare). Use **↑/↓** to select an option and press **Enter** to confirm.

1. **Step 1 · Kitty:** Review any proposed changes to `kitty.conf`. Choose **Allow and continue** to proceed or **Cancel setup** to exit without changes. If settings may conflict, a second prompt defaults to **Cancel setup**; choose **Confirm override** to override the listed settings. Setup backs up an existing file before appending the changes. Restart Kitty afterward so the new socket settings take effect.
2. **Step 2 · Connections:** Use **↑/↓** to move, **Space** to toggle a connection, and **Enter** to edit its port or provider settings. **LAN · Same Wi-Fi** is listed first and enabled by default for trusted networks. For LAN only, leave remote connections off and choose **Continue to review →**. Setup guides you through any missing Tailscale or Cloudflare settings.
3. **Step 3 · Review & Apply:** Check your enabled connections in phone priority order, then choose **Save and start bridge** (or **Save and restart bridge** if already running), **Save only**, or **Back to connections** to adjust.
4. **Step 4 · Done:** Scan the [pairing QR](#pair-your-phone) when it appears. Setup prints scanning instructions and returns to the shell. The pixel cat blinks in Kitty. Other terminals show a text QR. Keep the QR and terminal history private.

The installer finishes by showing the installation folder (default `~/.local/bin`). If the folder is missing from `PATH`, run the printed `export` command now. Add the same line to `~/.zshrc` for zsh or `~/.bashrc` for bash so new terminals can find `kitty-bridge`.

You can close the setup terminal. The background bridge runs until you run `kitty-bridge stop` (and enables login autostart when systemd or launchd is available). If you saved the settings for later, run `kitty-bridge start` and then `kitty-bridge` to pair. For service details, see [Background service](reference.md#background-service).

Already installed? Run `~/.local/bin/kitty-bridge` for the **View UI** (status & pairing QR) and press **Enter** to open the **↑/↓** menu (start/stop/restart, run setup, autostart, language, maintenance) or **Space** to hide/show the QR. Run `~/.local/bin/kitty-bridge setup --dry-run` to check settings or `~/.local/bin/kitty-bridge setup` for the step-by-step **Setup UI**.

| Connection | `setup` | Regular picker | When to use it |
| --- | --- | --- | --- |
| Tailscale | **1** | **4** | Private HTTPS requires a [Tailscale](#tailscale) account and the app on both devices. Connect them to the same tailnet. |
| Cloudflare · Named Tunnel | **2** | **3** | A [fixed hostname](#cloudflare-tunnel) requires a Cloudflare account and a domain managed by Cloudflare. Starting the tunnel activates all its public routes. |
| Cloudflare · Quick Tunnel | **3** | **2** | Temporary [public HTTPS](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) without an account, domain or phone VPN. Scan again if the address changes and no other route works. |
| LAN · Same Wi-Fi | **4** (on by default) | **1** | Direct HTTP on a trusted network. The bridge listens on all interfaces. Keep the port closed on your router. |

In the regular foreground picker, press **L** for English or Chinese, **P** to change ports and **R** to recheck prerequisites. During pairing, **P** hides or reveals the QR. For a bridge started in this terminal, it hides automatically after the first authenticated request. **M** stops sharing after confirmation and returns to the picker. **Q** quits. Keep the terminal open while connected.

For a local client or a proxy you manage, press **A** in the regular picker for **Advanced settings → This computer only**. Press **Enter** to listen on loopback without a phone QR, or **Esc** to go back.

For a direct start without the picker see [installer and CLI flags](reference.md#installer). Use `--lan` to install without downloading cloudflared.

### Agent setup

Paste this into a coding agent running **on your computer**. For mobile data, change “LAN only” to “Tailscale” or “LAN and Cloudflare Tunnel”.

```text
Set up https://github.com/stonega/kitty-mobile for LAN only on this computer.
Read scripts/install.sh, check my OS and Kitty settings, and run the installer
with --configure-kitty. Add --with-cloudflared only if I requested Cloudflare.
For Tailscale, check the CLI and use kitty-bridge -tailscale for pairing.
Keep my existing settings and sessions. Flag conflicts instead of overwriting them.
Verify ~/.local/bin/kitty-bridge -version. Don't start a service or tunnel,
display a QR code, or read any tokens. Tell me whether to open a new Kitty
process and give me the exact command to start pairing in my own terminal.
```

Run the command the agent gives you in a private terminal. Keep that terminal open.

### Run the app with Expo Go

Install [Expo Go](https://expo.dev/go) on your phone. With Git, Node.js and [Bun](https://bun.sh/) installed on your computer, run these commands in a **second terminal**.

```sh
git clone https://github.com/stonega/kitty-mobile.git
cd kitty-mobile/mobile
bun install
bun run start
```

Scan the **Expo QR** with Expo Go on Android or Camera on iOS to load the app. Leave Expo running. Inside Kitty Mobile, [scan the bridge QR](#pair-your-phone) from the first terminal to connect to your computer. You can also [build a standalone app](reference.md#mobile-builds).

### Pair your phone

1. **Use the new Kitty window** for sessions you want to share. If setup changed your configuration and no window appeared, start a separate Kitty process with `open -na kitty` on macOS or `kitty --detach` on Linux. Existing sessions can keep running. New tabs in an old process still use its original socket settings.
2. **Open Kitty Mobile** on your phone. You can install the [Android APK](https://github.com/stonega/kitty-mobile/releases/latest), use [Expo Go](#run-the-app-with-expo-go) or [build the app](reference.md#mobile-builds).
3. **Scan the bridge QR code** in Kitty Mobile under **Settings → Add Server → Scan kitty-bridge Pairing QR**. Allow camera access, then tap **Test & Add**.
4. **Open a session** on the phone. Run `pwd` in an idle desktop shell and check that the same output appears on your phone.

Keep the pairing QR and terminal history private. The QR contains the token that grants access to your terminal. Run `kitty-bridge stop` to stop a background bridge. For a foreground bridge press `Ctrl+C` in its terminal.

## Connections

### Use one computer on several networks

With an updated bridge and app, scan once for each computer. Its device key stays the same across restarts, address changes and token rotation. Running bridges under the same user configuration and token can advertise multiple addresses. The phone tries **LAN (same Wi-Fi) → Tailscale → Cloudflare Named Tunnel → Quick Tunnel**. If LAN works, the phone connects directly without probing a remote address for that computer.

**When the computer changes Wi-Fi**, leave the LAN bridge running. The phone learns its new LAN address through any reachable Tailscale or Cloudflare connection, even for other paired computers. It checks when the app returns to the foreground and every 30 seconds while open, pausing while you edit a server. A verified update replaces the old IP and keeps your custom name. If a remote connection reveals a new LAN address, the app tries it immediately. An open terminal keeps its remote connection until the LAN socket is ready.

**If you only use LAN**, join the computer’s new Wi-Fi, run `kitty-bridge` again and scan the new code from **Settings → Add Server**. With the same device key and token, the app verifies and saves the new LAN address automatically. An old QR left in terminal history still contains the previous address.

**No Tailscale on your phone yet?** You can still add the computer. The app tries other available addresses. If none are reachable, it saves the new device and verifies it automatically when reachable. Install Tailscale on your phone and join the same network as the computer to use its private address. A rejected device signature prevents pairing.

**If the token changed or the QR has no LAN address**, scan a fresh QR and tap **Test & Update**. The app matches the device key and preserves your custom name. A new device uses **Test & Add**. A failed test leaves the previous record intact.

Older profiles support manual LAN addresses and one remote URL. If exactly one older profile matches the token, scanning the device QR lets you upgrade that profile.

### Tailscale

[Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) gives the bridge a private HTTPS URL like `https://laptop.example.ts.net:8787`. It works over Wi-Fi or mobile data while both devices are connected to the same tailnet. Your phone must be able to run the [Tailscale VPN](https://tailscale.com/docs/reference/faq/other-vpns).

1. With the bridge installed, run `~/.local/bin/kitty-bridge -tailscale` to start or reconnect. Stop any other tunnels forwarding to port 8787 first. You can also choose **4** in the picker.
2. Follow any first-use prompt for [MagicDNS and HTTPS](https://tailscale.com/docs/how-to/set-up-https-certificates). Issuing a certificate records your device's full DNS name in public certificate logs. Access to the bridge stays private.
3. [Pair your phone](#pair-your-phone). Keep Tailscale connected, turn off Wi-Fi on the phone and refresh the sessions. Look for `REMOTE`. Press `Ctrl+C` on the computer to stop the bridge and its Serve session. The address stays the same across restarts unless the DNS name or port changes.

If all previous routes are offline, scan the Tailscale QR and tap **Test & Update** if prompted.

If the bridge predates `-tailscale`, start `tailscale serve --https=8787 8787` in a separate terminal. Use the HTTPS URL it prints with `~/.local/bin/kitty-bridge -addr 127.0.0.1:8787 -public-url https://laptop.example.ts.net:8787`, replacing the example URL. See [permissions, existing Serve configurations and autostart](reference.md#tailscale-serve).

### Cloudflare Tunnel

**For a temporary address**, choose **2** in the picker or run `~/.local/bin/kitty-bridge -quick`. The bridge uses a free loopback port and skips existing named tunnel settings. If the address changes and all other routes are unavailable, scan again from **Add Server** and tap **Test & Update** if prompted. Quick Tunnels are intended for temporary use and have no uptime guarantee.

**For a fixed address**, choose **3**. The picker checks the local Cloudflare configuration for a hostname routed to the bridge port. Use **P** to match a custom port. Verify the hostname before pressing **Enter**. This starts every route in that tunnel. If no route matches, the picker shows setup help. If the same named tunnel is already running, **Enter** shows its pairing QR immediately. Closing this view leaves the existing service running.

For **LAN and a tunnel together**, enable the tunnel in `kitty-bridge setup`. LAN is on by default. The installer's `--tunnel` option and bridge's `-tunnel` flag still support dual-address pairing. Check existing named tunnel settings first.

**To check remote access**, turn off Wi-Fi on the phone and refresh the session list. Look for `REMOTE`. Turn Wi-Fi back on and refresh. The app switches to `LAN` when the local address is reachable.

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

3. Replace `kitty.example.com` below with the same hostname. Validate the rules, create the DNS record once, and open the picker.

   ```sh
   cloudflared tunnel ingress validate
   cloudflared tunnel route dns kitty-mobile kitty.example.com
   ~/.local/bin/kitty-bridge
   ```

4. Choose **3**, check your hostname and press **Enter**. Open `https://kitty.example.com/api/health` with your hostname and look for `"ok":true`. Pair again to save the new address.

</details>

<details>
<summary><strong>Reuse an existing tunnel</strong></summary>

The `--tunnel` installer skips automatic startup if it finds `~/.cloudflared/config.yml` or `config.yaml`. Keep existing configurations intact.

- **Bridge starts the tunnel.** `kitty-bridge -tunnel` reads the tunnel ID and first ingress hostname from `~/.cloudflared/config.yml`. Make sure that hostname routes to `http://127.0.0.1:8787`. For a different ingress rule, pass `-tunnel-name YOUR_TUNNEL_UUID -public-url https://kitty.example.com`.
- **Cloudflared is already running.** Route your chosen hostname to `http://127.0.0.1:8787` in your existing tunnel. Run `~/.local/bin/kitty-bridge -public-url https://kitty.example.com` with your hostname. Add `-addr 0.0.0.0:8787` for direct LAN access on trusted networks.

</details>

## Terminal input

### Reuse a prompt

Open **Prompt Templates** in a session. Tap a template to send it immediately, or tap **Aa** to insert it for editing. Use **New** to save a prompt of your own.

### Resume a draft

You can keep typing while disconnected or switch windows mid-prompt. **Filter → With drafts** shows windows with unsent text, an image, or a file. The app keeps drafts in memory until you send them, close the window from the app, change the server connection details, remove the profile or quit the app. Tap the paperclip button to attach a photo, choose a file (up to 50 MB), or paste a clipboard image; long-press it to paste a clipboard image directly.

Reconnecting never sends a draft. If a send is unconfirmed, check the desktop terminal before trying again. Kitty may have received the input even if the reply was lost.

### Dictate a prompt

In a [native build](reference.md#mobile-builds), tap the microphone beside the image button. Choose a language at the top of the screen, download its pack, then tap **Start dictation**. The next time you tap the microphone, a cached pack starts listening immediately. Switch languages before speaking.

Turn on **Voice input by default** in Settings to replace the empty prompt field with a wide microphone button. Tap the keyboard icon to type. Existing text drafts stay visible until sent or cleared.

The button shows download progress and then a live waveform during dictation. When recording begins, Kitty Mobile asks other players to pause. Each player decides whether to resume when recording ends.

The title changes to **Listening** while the dot-matrix display previews your words. When the send icon appears beside the waveform, tap anywhere on the button to send the final text along with the current draft and any attached image. This respects the input bar's Enter setting. While disconnected, the save icon means the button keeps the result as a draft for manual sending. Closing the display or leaving the app cancels dictation. Audio stays on the phone. RAW mode and Expo Go keep keyboard input only.

## Previews and debugging

### See inline terminal images

Update both Kitty Mobile and kitty-bridge. In a visible desktop Kitty pane, run `kitten icat ./photo.png` with an image you have. Open the same pane on your phone. The image appears alongside the terminal text and scales with the font.

Images require Kitty's `kitten` and [`screenshot`](https://sw.kovidgoyal.net/kitty/remote-control/#kitten-screenshot) remote control commands. Keep the pane visible in its active desktop tab. Use the desktop scroll controls on the phone to revisit older pictures. Reader and Scrollback show text only.

### Preview files in terminal output

Update both Kitty Mobile and kitty-bridge. Your existing pairing still works. Tap a file path to open a read-only preview directly on your phone. The computer can run without a graphical desktop.

**Pair only devices you trust.** By default, a paired device can request ordinary files the bridge can read, including paths outside the current project and paths that never appeared in the terminal. To limit previews to a project, add `-preview-root "$HOME/path/to/project"` to the bridge command. Repeat the flag for multiple directories. These limits apply to previews only. Paired devices can still run terminal commands.

Tap a path such as `./README.md`, `src/app.ts:42:7`, `./output.png` or `./demo.mp4` in a terminal or Reader. Long-press a path or link to open its menu, copy the target, or share it. If two links are close together, choose one from the list. Tap **Links** in the toolbar to browse the current terminal screen or the results in Reader. Web links show their destination before opening. A localhost URL needs a matching development service in the current window. Markdown links resolve beside the document. Relative paths in old output may refer to a different working directory, so check the proposed path in Reader or Scrollback. Tap the filename to copy its path. Back returns to the document or terminal.

The [preview guide](file-preview-plan.zh-CN.md) lists the 16 built-in categories and size limits. Media support depends on device codecs. For PDFs, unsupported formats or files over the preview limit, tap **Open with system**. This downloads a full temporary copy to your phone for an Android viewer or iOS Quick Look. If no viewer is available, choose **Save or share**.

### Preview a website or Expo project

Update both the desktop bridge and the [native app](reference.md#mobile-builds). Start a development server in Kitty. With **Settings → Development previews** enabled, the foreground app checks every few seconds and shows buttons on the matching session card and in its terminal. The bridge checks local listeners owned by Kitty processes, uses terminal URLs as hints and probes `/` or `/_expo/open`. Detached servers, SSH sessions and containers may not be detected.

- Tap **Preview** to open a local HTTP site, including one bound to `127.0.0.1`. Same-origin HTTP and WebSocket traffic uses the existing bridge. Use relative API paths because other hard-coded localhost ports stay on the phone.
- For compatible Expo projects, run `bunx expo start --go` in Kitty and install the matching Expo Go on the phone. On Android, **Expo Go** forwards Metro on the same port, including with `--localhost`. On iPhone, use a reachable LAN address or an independent Expo tunnel with `bunx expo start --go --tunnel`. Development builds with custom native modules still require their own client.

### Connect Android debugging over the bridge

Use a native Kitty Mobile build on Android 11 or later. Install Android SDK Platform-Tools on the computer and make `adb` available to the bridge. Use HTTPS outside your trusted LAN. The phone can be on a different Wi-Fi network from the computer. Android may turn off wireless debugging on mobile data alone.

1. Enable **Wireless debugging** in Android Developer options. In Kitty Mobile, open **Settings → Development previews → Remote ADB → Pair device**. Verify the computer address before approving.
2. Open **Pair device with pairing code** in Android settings. Keep that dialog open and reply to the Kitty notification with the pairing port, a space and the six-digit code. Split-screen entry also works.
3. If automatic detection fails, enter the separate connection port from **IP address & port** and tap **Connect**. For subsequent sessions, tap **Connect** directly.
4. Run `adb devices` on the computer. The loopback serial shown in the app should be listed as `device`. It may change on reconnect.

Only pair trusted computers. ADB grants shell, app installation and screenshot access. Stop ADB and Metro individually from the notification or Settings. Each Android relay expires after an hour. Forget the computer in Android's wireless debugging settings to revoke authorization. Running Kitty Mobile itself in Expo Go omits the native relays.

## Manage the bridge

| Command | Effect |
| --- | --- |
| `kitty-bridge start` | Start the saved background connections. Older setup profiles also gain LAN by default unless explicitly disabled. Run `kitty-bridge setup` first on a new computer. |
| `kitty-bridge restart` | Restart the background connections, or start them if stopped. A Quick Tunnel gets a new address. |
| `kitty-bridge stop` | Stop the background connections and keep their settings. |
| `kitty-bridge` | Open the View UI showing live status, pairing QR, and active connections in phone priority order. Press **Enter** to open the **↑/↓** menu (start/stop/restart, run setup, autostart, language, maintenance), **Space** to hide/show the QR, or **Q** to quit while leaving the bridge running. |

These commands manage the background connections for the current token together. With no setup connections, the start, restart and stop commands control the [installed user service](reference.md#background-service) if present.

Run `kitty-bridge`, press **Enter** and choose **Maintenance…**, or run one command below. Stop any foreground bridges first. Add `--dry-run` to review an action without changing anything.

| Command | Effect |
| --- | --- |
| `kitty-bridge reinstall` | Reinstall the current build locally and restart the running service. Keep pairing, settings and autostart preferences. |
| `kitty-bridge -uninstall-service` | Immediately stop and remove only the background service. |
| `kitty-bridge reset-config` | Remove autostart and move settings and credentials into a private backup. Keep the program and pair again. |
| `kitty-bridge uninstall` | Remove the background service and program. Keep settings and pairing. |
| `kitty-bridge uninstall --purge-config` | Also permanently delete the current bridge configuration. Type `PURGE` to confirm. |

To install again after removal, follow [Manual setup](#manual-setup). The [standalone uninstall script](reference.md#uninstall) also works after the binary is gone. Kitty, Cloudflare and Tailscale settings are left alone.

## Reconnect and troubleshoot

Run `~/.local/bin/kitty-bridge` to reopen the picker. For direct startup, use `~/.local/bin/kitty-bridge -addr 0.0.0.0:8787` for LAN, `~/.local/bin/kitty-bridge -tailscale` for Tailscale or `~/.local/bin/kitty-bridge -tunnel` for Cloudflare.

| Symptom | What to check |
| --- | --- |
| No QR code | Run the printed start command in a private terminal. Output redirection skips automatic pairing. Press P to reveal a hidden QR. **This computer only** has no QR. |
| Phone can't connect | Open `http://YOUR_LAN_IP:8787/api/health` on the phone using the computer's Wi-Fi IP. Check local network permissions, guest Wi-Fi isolation and your firewall. |
| Connected but no sessions | Check for `allow_remote_control socket-only` and `listen_on unix:/tmp/kitty` in `kitty.conf`. Open a new Kitty process and refresh. For custom socket paths, set `KITTY_SOCKET_GLOB`. |
| Port 8787 is busy | If the picker marks **Same Wi-Fi** or **Named Tunnel** as **Running**, select it and press **Enter**, then **P** to pair with the existing bridge. Otherwise check `~/.local/bin/kitty-bridge -service-status` and any open bridge terminals. |
