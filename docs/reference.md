# Kitty Mobile reference

[Quick start](../README.md) · [Tailscale Serve](#tailscale-serve) · [Cloudflare Tunnel](guide.md#cloudflare-tunnel) · [API](#api-overview)

## Installer

Run `sh scripts/install.sh --help` from a checkout for all options. Without flags the installer downloads the prebuilt bridge for your OS and CPU from [GitHub Releases](https://github.com/stonega/kitty-mobile/releases/latest), installs it and prints the next steps. It checks the download against `checksums.txt` before replacing an existing binary. If the download or verification fails, the installer stops. No Go toolchain is required.

Starting with v0.16.0, each release includes standalone `kitty-bridge_<os>_<arch>` files for Linux and macOS (`darwin`) on `amd64` and `arm64`. Older pinned versions use the prebuilt binary in the release archive.

| Flag | Environment Variable | Default | Description |
| :--- | :--- | :--- | :--- |
| `--install-dir DIR` | `INSTALL_DIR` | `$HOME/.local/bin` | Binary installation directory |
| `--setup` |  | off | Install cloudflared if missing and run `kitty-bridge setup`. Without a terminal, print the command and leave Kitty settings unchanged. |
| `--lan` |  | off | Configure Kitty and start foreground pairing on a trusted LAN |
| `--tailscale` |  | off | Configure Kitty and pair over private HTTPS through an installed Tailscale client. Connect both devices to one tailnet first. |
| `--tunnel` |  | off | Add cloudflared and start foreground pairing over LAN and a public Quick Tunnel. Review existing Cloudflare configs manually. |
| `--version TAG` | `KITTY_MOBILE_VERSION` | `latest` | Release tag to install (e.g. `v0.16.0`) |
| `--repo OWNER/REPO` | `KITTY_MOBILE_REPO` | `stonega/kitty-mobile` | GitHub repository for releases |
| `--with-cloudflared` | `KITTY_MOBILE_WITH_CLOUDFLARED` | `0` | Download and install official `cloudflared` into `INSTALL_DIR` (skips if already installed) |
| `--configure-kitty` | `KITTY_CONF` | `$HOME/.config/kitty/kitty.conf` | Add missing remote control settings with a backup. Respects `KITTY_CONFIG_DIRECTORY` and `XDG_CONFIG_HOME`. |
| `--service` |  | off | Install & enable `systemd --user` (Linux) or `launchd` (macOS) service |
| `--no-verify` |  | off | Skip SHA-256 checksum verification |
| `-h`, `--help` |  |  | Show installer usage |

Quick start requires terminal output for pairing. For an install-only script, use `--configure-kitty` with optional `--with-cloudflared`. Developers can build and install from a checkout separately with `make install-local`.

### Uninstall

Run `kitty-bridge uninstall --dry-run` to see the affected paths, then `kitty-bridge uninstall` to remove the installed program and its user service. This keeps the pairing token, device key and environment file. To also remove the current configuration directory, run `kitty-bridge uninstall --purge-config` and type `PURGE`. Previous backups remain private and separate.

The default installation directory is `~/.local/bin`. Use `--install-dir DIR` for a custom installation. On Linux, configuration lives under `${XDG_CONFIG_HOME:-$HOME/.config}/kitty-mobile`. On macOS, the native bridge uses `~/Library/Application Support/kitty-mobile`. Stop foreground instances before resetting or purging. The bridge refuses to clear a linked configuration directory or one containing subdirectories.

The standalone script also works after the executable is gone. Its `--purge-config` option removes the entire Unix configuration directory without an interactive prompt.

```sh
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/uninstall.sh | sh
# Also remove ~/.config/kitty-mobile (saved auth token):
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/uninstall.sh | sh -s -- --purge-config
```

`scripts/uninstall.sh` supports `--install-dir DIR` (or `INSTALL_DIR`), `--purge-config`, and `-h`/`--help`.

## Bridge CLI

| Flag | Env Var | Default | Description |
| :--- | :--- | :--- | :--- |
| `-reinstall` | | off | Copy the running build into the install directory without downloading a release. Restart an active user service and preserve its options. |
| `-reset-config` | | off | Remove the user service and move configuration into a private sibling backup. Run `kitty-bridge` to pair again. |
| `-uninstall` | | off | Remove the user service and installed program, keeping configuration by default. |
| `-purge-config` | | off | Only valid with `-uninstall`. Permanently remove the current configuration, including credentials. |
| `-install-dir DIR` | | `~/.local/bin` | Select the directory for reinstall or uninstall. |
| `-dry-run` | | off | Preview setup or a maintenance action without writing files. |
| `-yes` | | off | Explicitly confirm a maintenance action in a script, including permanent deletion if selected. |
| `-start` | | off | Start the saved background connections or installed user service. |
| `-restart` | | off | Restart the background connections or installed user service. |
| `-stop` | | off | Stop the background connections or installed user service. |
| `-setup` | | off | Run `kitty-bridge setup` to review Kitty settings and choose a connection. |
| `-quick` | | off | Temporary Cloudflare HTTPS without an account, domain or existing tunnel config. Uses a free loopback port by default. |
| `-addr` | `KITTY_BRIDGE_ADDR` | `127.0.0.1:8787` (`0.0.0.0:8787` with `-tunnel`) | HTTP listen address |
| `-tailscale` | `KITTY_BRIDGE_TAILSCALE` | `false` | Run Tailscale Serve on the same port as the loopback HTTP listener. Use the private HTTPS address as the primary pairing route. |
| `-tunnel` | `KITTY_BRIDGE_TUNNEL` | `false` | Smart Cloudflare Tunnel mode: auto-detects `~/.cloudflared/config.yml` named tunnel or falls back to a Quick Tunnel (`trycloudflare.com`, with automatic proxy-bypass retry on HTTP 429) and emits a dual-URL QR code |
| `-tunnel-name` | `KITTY_BRIDGE_TUNNEL_NAME` |  | Automatically start a managed named Cloudflare Tunnel (`cloudflared tunnel run <name>`) |
| `-token` | `KITTY_BRIDGE_TOKEN` | auto-generated | Bearer auth token (persisted in `~/.config/kitty-mobile/token`) |
| `-socket-glob` | `KITTY_SOCKET_GLOB` | `/tmp/kitty-*` | Glob pattern of allowed Kitty Unix sockets |
| `-preview-policy` | `KITTY_PREVIEW_POLICY` | `auto` | Open eligible files directly. `manual` requires at least one preview root and disables previews if none are set. Legacy `ask` behaves like `auto` |
| `-preview-root` | `KITTY_PREVIEW_ROOTS` | none | Restrict previews to these directories and their subdirectories. Repeat the flag or use colon-separated paths in the environment. Both preview flags work with `-install-service` |
| `-public-url` | `KITTY_BRIDGE_PUBLIC_URL` | auto-detected tunnel or LAN URL | Remote URL for a separately managed HTTPS proxy or tunnel |
| `-qr` |  | `true` | Print a pairing QR code when reachable from a phone (`url`, `local_url`, and `token`) |
| `-version` |  |  | Print `kitty-bridge` version (e.g. `v0.12.0`) and exit |
| `-print-token` |  |  | Print the current persisted auth token and exit |
| `-rotate-token` |  |  | Generate and persist a new auth token, print it, and exit |
| `-install-service` |  |  | Install and enable the autostart background service (`systemd --user` on Linux, `launchd` on macOS) and exit |
| `-uninstall-service` |  |  | Stop and remove the autostart background service and exit |
| `-service-status` |  |  | Print the current autostart background service status and exit |

### Managing the installation

`reinstall`, `reset-config`, `uninstall` and `uninstall-service` also work as subcommands without a leading dash. Choose one at a time. The interactive picker offers these under **A → M**. Review the path, type `yes` to confirm or press Enter to cancel. Permanent deletion requires `PURGE`. Noninteractive use needs `--yes` unless previewing with `--dry-run`. The existing `-uninstall-service` command continues to run immediately.

Reinstalling requires a copy of the executable. From a checkout, run `make build-server` then `./server/bin/kitty-bridge reinstall`. To install a published version, use the [installer](#installer).

### Device pairing and recovery

The bridge stores an Ed25519 seed in `device.key` beside the token. Keep this file private and preserve it when updating the bridge. Deleting it creates a new device identity on the next start. A different computer should have its own key.

A v2 JSON QR keeps `url`, `local_url` (when applicable) and `token`. It adds `v`, `device_id` (public key), `name` and any additional live origins in `endpoints`. On small terminals, the compact `km2:` QR carries the key, credential and all live origins separated by `|`. A Quick Tunnel in a multi-address code uses `~slug` for `https://slug.trycloudflare.com`. The app verifies a signed list through the first reachable permitted address.

For a running LAN bridge on all interfaces, the bridge looks up the current private IPv4 address whenever it generates a QR or signs an address list. A visible QR in `kitty-bridge` refreshes automatically when Wi-Fi changes.

The app checks paired computers on foreground entry and every 30 seconds while active, pausing during server edits. It uses permitted remote addresses for inactive computers. [Rescan to recover](guide.md#use-one-computer-on-several-networks) if all saved addresses are offline. With the same device key and token, a QR containing a LAN address triggers automatic verification and saving. Keep the original device key when rotating credentials. Restart all bridge processes after rotation. Only processes with the same token contribute to the same address list.

### Interactive startup

Run `kitty-bridge setup` in a private terminal to review `kitty.conf` and pair a phone. Use **↑/↓** or a letter or number shortcut to select a menu item and press **Enter** to confirm. Each result stays in scrollback. To check settings without changing them or opening a listener, use `kitty-bridge setup --dry-run`. From a checkout, run `make build-server` and use `./server/bin/kitty-bridge setup`.

Setup checks `KITTY_CONF` first, then `KITTY_CONFIG_DIRECTORY/kitty.conf`, then `kitty/kitty.conf` under `XDG_CONFIG_HOME` or `~/.config`. Review the proposed `allow_remote_control socket-only` and `listen_on unix:/tmp/kitty` lines. Choose **Y · Allow** to proceed or **Q · Quit** to exit without changes.

If the proposed lines could override existing or included settings, setup asks for confirmation with **Quit** selected. Choose **Y · Confirm** and press **Enter** to proceed. Setup backs up an existing `kitty.conf` and appends the reviewed lines, leaving included files untouched. If only **Quit** is available, check the reported issue and run setup again.

Kitty creates its remote control socket at startup. After writing `kitty.conf`, interactive setup and the installer try to open a separate Kitty process with the updated file. Existing sessions stay open. Continue setup in the original terminal and use the new window for shared sessions. SSH sessions and noninteractive installs skip the automatic launch. If no window appears, [start a new Kitty process](guide.md#pair-your-phone) on the desktop.

**Configure connections** lists **1** Tailscale, **2** Cloudflare Named Tunnel, **3** Cloudflare Quick Tunnel and **4** LAN. These numbers are setup shortcuts. Review and the QR details show LAN first to match the phone. Use **↑↓** to move, **Space** to toggle the highlighted connection and **Enter** to edit it. Toggling preserves the port and hostname and leaves running connections alone until you confirm changes. In the editor, use **P** to change the port where available. Use **L** to switch languages and **Q** to quit. Select **C · Continue** to review the whole list.

LAN is enabled by default and tried first. For LAN only, continue with the three remote connections off. Select **4** to change the LAN port or disable LAN. The review step shows running and pending connections. It displays a private QR for the live addresses before confirmation. Starting or restarting refreshes the QR. When no address is live, the first QR appears after startup.

Enabled connections run together. A Quick Tunnel remains public until stopped, even while your phone uses another route. Tailscale Serve uses a separate local port. If Wi-Fi would occupy the named tunnel port, the wizard shows a different Wi-Fi port before you confirm. Wi-Fi uses HTTP on all interfaces, so use it only on a trusted network.

If a provider needs setup, follow the instructions and select **Recheck** to continue, **Change port** to try another port or **Back** to change providers.

- For Tailscale, install the client on both devices and connect to the same tailnet. **Connect** runs [`tailscale up`](https://tailscale.com/docs/reference/tailscale-cli) when sign-in is needed. Setup checks the device name and Serve port before starting the bridge.
- For Cloudflare, follow the steps for a [locally managed tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/create-local-tunnel/). If neither configuration file exists, **Create config** uses a tunnel UUID, its credentials file in `~/.cloudflared` and your hostname. Review the proposed `config.yml` before confirming. Create the DNS record in a separate terminal if needed. Existing configurations are preserved. Starting a named tunnel activates all its public routes.

Review the enabled connections and press **Y** followed by **Enter** to start them together in the background. Choose **N** to save the configuration for later and exit without starting a bridge or printing a QR. Run `kitty-bridge start` and then `kitty-bridge` when ready. If the bridge is running, `kitty-bridge restart` applies the saved settings. **Q** exits without saving connection edits. Changes already applied to `kitty.conf` remain in place.

For a running background bridge, select **Restart now** to apply all changes, **Keep running** to show the current QR without saving edits or **Quit** to leave without pairing. For a foreground bridge or a bridge managed outside setup, you can show its QR and leave its process running. Setup prints the private QR and exits. Kitty animates the pixel cat’s eyes independently. The QR remains in terminal history. Closing the setup terminal leaves the bridge running. To stop it, run `kitty-bridge stop`. Setup leaves login autostart unchanged. Use the [user service](#background-service) for persistent autostart.

For later starts, run `kitty-bridge` in a terminal to [pick a connection](guide.md#manual-setup). Interactive startup checks the latest published release before initializing the auth token and asks whether to update first. The `-no-update-check` flag skips this check. The picker appears inline. No port opens until you choose. With redirected I/O, `TERM=dumb`, `-qr=false`, a connection flag or configured network settings, normal startup runs without a picker. Without network settings it listens on loopback. Service and token commands bypass the picker. Explicit `setup` requires a terminal unless previewing and lets you choose a connection independently of inherited network settings.

Keys **1–4** select phone connections. Press **A** to open **Advanced settings → This computer only**. Check the loopback address, optionally change its port with **P**, then press **Enter** to start. This mode runs without a tunnel or pairing QR. Press **Esc** before starting to restore the previous selection.

Both Cloudflare options listen on loopback. Review the public access notice in the picker. Pressing **Enter** starts the selected tunnel immediately. Keep the QR private. It contains the bearer token.

- **2 · Quick Tunnel** uses `-quick` and bypasses named tunnel settings. Scan again after each restart.
- **3 · Named Tunnel** checks `~/.cloudflared/config.yml`, or `config.yaml` if the first file is absent. It looks for an explicit hostname without a path restriction that routes to `http://127.0.0.1:PORT` or `http://localhost:PORT`. The default port is 8787. Review the hostname before confirming. The entire configured tunnel starts. Missing or unmatched configuration never starts a Quick Tunnel. Press **R** to check again after editing your configuration.

When this version of the bridge is already running, choose **1** for its LAN address or **3** for its configured named tunnel. Select a row marked **Running** and press **Enter** to display its pairing QR. The picker checks per-user locks for a matching listener or named tunnel, port and token. A loopback-only bridge cannot be used for direct Wi-Fi pairing. This pairing view closes after one minute. Press **Esc** to return or **Q** to quit while leaving the existing service running.

The older `-tunnel` mode retains its LAN listener and named tunnel detection.

### Pairing and bridge commands

Run `kitty-bridge` in a private terminal to open the pairing QR UI directly. Alongside the code, it shows the computer name, each live connection type and URL in phone priority order, Kitty socket count, and autostart status. Saved connections that are still pending are omitted. Press **C** to update connections, **P** to hide/show the QR, **S** to start/stop, **M** to manage autostart or installation, or **Q** to quit while leaving the bridge running.

| Command | Action |
| --- | --- |
| `kitty-bridge start` | Start missing enabled connections saved by `setup`. Leave running ones in place. Start and restart add LAN to older setup profiles unless disabled explicitly. |
| `kitty-bridge restart` | Restart the connections with their saved settings. Start them if stopped. A Quick Tunnel gets a new address, so you may need to scan again. |
| `kitty-bridge stop` | Stop the background connections and keep their settings for next time. |

The commands manage all background connections started by `setup` for the current token together. With no running or saved setup connections, they control an installed user service if present. On a new installation, run `kitty-bridge setup` first. Stop foreground bridges in their own terminals.

### Background service

Pair in the foreground first. Stop that process with Ctrl+C before installing the user service. For Tailscale, use [the private service command below](#tailscale-serve).

```sh
~/.local/bin/kitty-bridge -install-service
~/.local/bin/kitty-bridge -service-status
```

The built-in installer can enable tunnels when it finds `~/.cloudflared/config.yml`. Foreground flags do not carry over automatically. On Linux, check `~/.config/kitty-mobile/env` before enabling autostart. For LAN access on a trusted network set `KITTY_BRIDGE_ADDR=0.0.0.0:8787` and `KITTY_BRIDGE_TUNNEL=0` in that file, leaving the tunnel name, Tailscale and public URL unset. Restart the service after changes. Use `~/.local/bin/kitty-bridge -uninstall-service` to remove it.

### Tailscale Serve

Follow the [Tailscale quick start](guide.md#tailscale). The bridge runs [foreground Serve](https://tailscale.com/docs/reference/tailscale-cli/serve) with `--https=8787` targeting `http://127.0.0.1:8787`. It checks the local node name and existing port mappings before starting. It never invokes Funnel, resets Serve or changes Tailscale permissions. Stop any independent public proxies that point at the same local port.

- **Permissions**. Use a current Tailscale CLI. On Linux your account needs [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission) to manage Serve. On macOS the bridge also checks the [bundled CLI](https://tailscale.com/docs/reference/tailscale-cli?tab=macos).
- **Connection**. Check `tailscale status`, MagicDNS, HTTPS and tailnet access rules for TCP port 8787. On the phone open the printed HTTPS address followed by `/api/health`. The pairing QR still contains a secret. Keep it private.
- **Port conflict**. Inspect `tailscale serve status`. Run `kitty-bridge -tailscale -addr 127.0.0.1:9876` to change both ports, then scan the new QR. Use only a loopback IPv4 listener. Clear any `-tunnel`, `-tunnel-name` and `-public-url` flags and their environment equivalents.
- **Keep an existing bridge running.** If the background service uses 8787, select **4** and press **P** in the menu or on the Tailscale error screen. Type a free port such as `9876`, press **Enter** to apply, then **Enter** again to start. Leave that terminal open for Tailscale. The background bridge and its existing routes stay active. Installing a Tailscale service would replace the existing user service.
- **Existing Serve proxy**. If a separate Serve process already forwards to this bridge, leave it running. Supply its actual URL with `kitty-bridge -addr 127.0.0.1:8787 -public-url https://machine.example.ts.net`.

For **private autostart**, first finish HTTPS approval and pair in the foreground. Stop that foreground bridge, then run the following as your desktop user.

```sh
~/.local/bin/kitty-bridge -install-service -tailscale
~/.local/bin/kitty-bridge -service-status
```

Use the same `-addr 127.0.0.1:PORT` when installing if you paired on a custom port. The generated systemd or launchd service explicitly selects Tailscale and disables Cloudflare, preserving any existing environment file. Tailscale must be connected for Serve to start.

## Mobile builds

### On-device dictation

Native builds need Git and [rustup](https://rustup.rs/) on the build host. The Android Gradle task and the iOS local pod run [the build script](../mobile/modules/kitty-dictation/native/build.sh). The first build fetches the pinned TinyASR source, installs Rust 1.99.1 and the requested targets through rustup if missing, and builds the static library. The iOS build also needs Xcode and CocoaPods. The [EAS pre-install hook](../mobile/scripts/eas-pre-install.sh) installs rustup if the worker lacks it. Rebuild the native app after changing this module. Expo Go omits the microphone button.

The app downloads only the [selected language pack and shared voice activity detector](../mobile/src/lib/dictation.ts) from the pinned upstream revision on GitHub. Files are verified with SHA-256 before installation in the app cache. Simplified and traditional Chinese share the same model. The first Chinese download is 37.4 MiB including the detector. Clearing the cache or system storage pressure can require another download.

Microphone access is requested when starting dictation. Audio is processed in memory on the phone. **Done & send** waits for the final transcript and sends the combined draft through the same confirmed delivery path as typed prompts. Disconnected sessions, a draft changed during dictation or the ten-minute limit leave the text in the editor for manual sending. Backgrounding the app cancels the session.

**Distribution.** [TinyASR and its model files](https://github.com/dkaraush/tinyasr/tree/70ba462fabf7683f1da0252f8223a94396aca4f6#license) use GPL-3.0-or-later. Native builds include [the license and notices](../mobile/modules/kitty-dictation/licenses). Before distributing a linked build, review the combined application's license, corresponding source and store terms. The repository's MIT notice alone does not cover these dependencies.

### Publishing a release

The [release workflow](../.github/workflows/release.yml) runs on version tags. Set `expo.version` in [app.json](../mobile/app.json) to match the tag before pushing it. For example, `v1.2.3` and `v1.2.3-rc.1` both require `1.2.3`. [EAS](https://expo.dev/accounts/stonegate/projects/kitty-mobile) increments the Android version code and iOS build number remotely for each production build.

1. Save a dedicated [Expo access token](https://expo.dev/settings/access-tokens) as the [Actions secret](https://github.com/stonega/kitty-mobile/settings/secrets/actions) `EXPO_TOKEN`. Limit access to the account that owns the project.
2. Push the version tag. After the desktop release succeeds, EAS signs a universal Android APK with the project's keystore. GitHub Actions adds `kitty-mobile-<tag>-android.apk` and its `.sha256` file to the [same release](https://github.com/stonega/kitty-mobile/releases). Keep using the same signing key for updates.
3. If a mobile job fails, rerun that job in GitHub Actions. The desktop binaries, archives and `checksums.txt` stay in place.

For a manual Android release without an `EXPO_TOKEN` in Actions, run `bunx eas-cli@28.3.1 build -p android -e production` from `mobile/` on the exact release commit. Check the EAS commit and version, then attach `kitty-mobile-<tag>-android.apk` and its `sha256sum` output in `kitty-mobile-<tag>-android.apk.sha256` to the release. The Android job requires both files and verifies the checksum, APK structure and signature. Rerun the Android job if you attach the files after it starts.

**Enable iOS once the app exists in App Store Connect**

Until `submit.production.ios.ascAppId` is set in [eas.json](../mobile/eas.json), tags only build Android for mobile. To enable iOS on subsequent tags, including prereleases, complete these steps.

1. Register `com.stone.kittymobile` and create the app in [App Store Connect](https://appstoreconnect.apple.com/apps).
2. From `mobile/`, run `bunx eas-cli credentials:configure-build -p ios -e production` for distribution signing. Then run `bunx eas-cli credentials -p ios` and assign an [App Store Connect API key](https://docs.expo.dev/submit/ios/) for EAS Submit.
3. Copy the numeric Apple ID from **App Information** into `submit.production.ios.ascAppId` as a string and commit the change.

The iOS job builds for the App Store and uploads to App Store Connect. After Apple processes the build, select it in App Store Connect, complete the store listing and submit it for App Review. [EAS Submit](https://docs.expo.dev/deploy/submit-to-app-stores/) makes the build available in TestFlight. Public release requires Apple's review.

### Manual builds

These commands only create builds. They leave GitHub Releases and App Store Connect unchanged.

```sh
cd mobile
# Internal sideloadable Android APK
bunx eas-cli build --platform android --profile preview

# Production APK and iOS App Store build
bunx eas-cli build --platform all --profile production
```

**Local Android Release APK (requires Android SDK):**

For a local Android build with the native project generated in `mobile/android`, run `make build-apk` from the repository root.

## Architecture

```text
+-----------------------------------+         HTTPS / WSS (TLS)
|       Kitty Mobile (Phone)        |    Cloudflare Tunnel / Tailscale
|  Expo React Native + TypeScript   | <==============================> +
|  - Offline xterm.js (DEC 2026)    |                                  |
|  - Multiline Prompt, Templates &  |                                  v
|    History + Plain-Text Reader    |               +-------------------------------------+
|  - Completion Alerts & Profiles   |               |      kitty-bridge (Go Daemon)       |
|  - SecureStore Token + QR Scanner |               |   HTTP on port 8787 by default      |
+-----------------------------------+               |  - Bearer Auth (constant-time)      |
                                                    |  - REST: /api/sessions, /api/metrics|
                                                    |          /api/theme, /api/window/*  |
                                                    |          /api/tab/*                 |
                                                    |  - WS:   /ws/window (25s ping/pong) |
                                                    |  - Socket Allowlist (KITTY_SOCKET_*) |
                                                    +------------------+------------------+
                                                                       |
                                                    Unix Domain Socket | Kitty DCS RPC
                                                       (/tmp/kitty-*)  | (zero fork)
                                                                       v
                                                    +-------------------------------------+
                                                    |    Running Kitty Terminal Windows   |
                                                    |   (Codex / agy CLI / Neovim / zsh)  |
                                                    +-------------------------------------+
```

---

## API Overview

The health check is public. Device discovery uses a token proof and signed reply. All other endpoints require `Authorization: Bearer <token>` (or `?token=<token>` for WebSocket connections).

| Method & Path | Description |
| :--- | :--- |
| `GET /api/health` | Unauthenticated liveness check (`{ok: true}`) |
| `POST /api/connections` | Verify an origin-bound, nonce-based token proof and return the device-signed live address list. This request does not send the bearer credential. |
| `GET /api/sessions` | Discover running Kitty instances, tabs, and windows (with per-window `preview_line` output snippets), plus top-level `server_version` and `active_ws_clients` |
| `POST /api/preview/open` | Resolve `{socket,id,pid,cwd,path,parent?}` and return file metadata with a short-lived ID. Returns 404 for unavailable paths, 409 for a stale session or working directory, and 403 when previews are disabled |
| `GET /api/preview/{id}` | Read the file, with HEAD and Range support. Add `?view=summary` for Office or archive listings |
| `DELETE /api/preview/{id}` | Release the preview ID. The desktop file stays unchanged |
| `GET /api/metrics` | Daemon metrics: `{version, uptime_sec, active_ws_clients, discovered_sockets, timestamp}` |
| `GET /api/theme` | Fetch the active desktop Kitty window's live color palette (`{colors, socket, window_id}`, including `active_tab_background`, `active_tab_foreground`, and `active_border_color`) for app-wide theme syncing |
| `GET /api/window/text` | Fetch current terminal screen contents for a window (`socket`, `id`) |
| `GET /api/window/colors` | Fetch the active Kitty window's live color palette (`socket`, `id`) via Kitty `get-colors` for `Kitty Sync` theming |
| `GET /api/window/plain` | Fetch ANSI-stripped plain-text terminal contents (`socket`, `id`, optional `extent=screen\|all`) returning `{text, lines, cols, rows, title, cwd}` |
| `GET /api/window/export` | Export full ANSI-stripped session transcript (`socket`, `id`, optional `format=md\|txt`, default `md`) as downloadable Markdown or plain text |
| `POST /api/window/text` | Send text to a window (`{socket, id, text, submit?, bracketed_paste?}`). With `submit: true` the bridge also sends Enter. A successful response is `{ok: true}`. |
| `POST /api/window/image` | Upload a base64/data-URI image (up to 20MB, `{socket, id, data_base64, mime_type?, caption?, submit?}`), save it to `<tmp>/kitty-mobile-uploads/`, and inject the local file path (and optional caption) into the Kitty window |
| `POST /api/window/file` | Upload a `multipart/form-data` file (up to 50MB, fields `socket`, `id`, `file`, optional `filename`, `caption`, `submit`), save it to `<tmp>/kitty-mobile-uploads/` with a sanitized filename, and inject the local file path (and optional caption) into the Kitty window |
| `POST /api/window/key` | Send a special key sequence (e.g. `Enter`, `Esc`, `Tab`, `Ctrl+C`) to a window |
| `POST /api/windows/broadcast` | Broadcast text or key sequences concurrently to multiple Kitty windows (`{targets: [{socket, id}], text?, keys?, submit?, bracketed_paste?}`) |
| `POST /api/window/scroll` | Scroll a Kitty window (`{socket, id, amount}`: `"page_up"`, `"page_down"`, `"home"`, `"end"`, or integer line delta) |
| `POST /api/window/clear` | Clear/redraw a Kitty window's terminal screen (`{socket, id}`) |
| `POST /api/window/focus` | Focus a Kitty window on the desktop (`{socket, id}`) |
| `POST /api/window/title` | Rename a Kitty window title (`{socket, id, title}`) |
| `POST /api/window/launch` | Launch a pane (`type: "window"`, the default), a tab (`"tab"`), or a desktop window (`"os-window"`). Pass optional `title` and `cwd`, or set a pane's split `location` to `"hsplit"` or `"vsplit"`. Set `source_window_id` to a pane ID on the same socket to target its tab for pane launches or its OS window for tab launches. |
| `POST /api/window/close` | Close a Kitty window (`{socket, id}`) |
| `POST /api/tab/focus` | Focus a Kitty tab on the desktop (`{socket, id}`) |
| `POST /api/tab/close` | Close a Kitty tab (`{socket, id}`) |
| `GET /ws/window` | Real-time SHA-256 deduplicated terminal stream with 25s ping/pong keepalive |

### Inline terminal images

Add `graphics=1` to the authenticated window WebSocket URL to receive `graphics` messages independently of `screen`. The `image` field contains `{x, y, width, height, png}`. Coordinates are fractional cells from the top left of the live grid. The PNG is base64 encoded, with transparent gaps between placements and a maximum edge of 1280 pixels. A new image replaces the previous overlay. An explicit `null` clears it.

The bridge runs a bundled, non-interactive kitten to locate graphics and requests an in-memory screenshot of the matched pane. Only the areas occupied by images go to the phone. The bridge never opens the original image path. This works with Kitty 0.51.0 and requires a visible pane in its active tab. Restricted remote control or an incompatible Kitty version can leave the stream text-only. Animated images update as periodic snapshots.

---

## Security Model

File previews require a native Bearer header and reject browser origins. The bridge checks the Kitty socket, window ID and PID, and resolves relative paths against the live working directory or the parent document. A paired device can preview files directly without desktop approval. The bridge ignores any saved grants from previous versions.

By default, the bridge can serve ordinary files outside the current project, including paths that never appeared on screen. It excludes common system directories, symlinks, non-regular files and common secret names. These filters cannot identify all confidential files. Use `-preview-root` to restrict the preview API to specific directories. Paired devices can still run terminal commands under the desktop account.

Each read rechecks the Kitty window, PID, working directory and file metadata. File IDs expire after 15 minutes of inactivity or when evicted. Applications should release them when closing a view.

- Noninteractive startup defaults to loopback. Tailscale and `-quick` keep a loopback listener. LAN and `-tunnel` default to all interfaces. Only use plain HTTP on a trusted network.
- A public tunnel provides HTTPS and WSS to the tunnel provider. Keep the pairing QR and token private. Run `kitty-bridge -rotate-token` in a private terminal, restart the bridge and pair again if a generated token leaks.
- **Bearer token authentication**: Every endpoint except `GET /api/health` and `POST /api/connections` requires a 192-bit random hex token checked via `crypto/subtle.ConstantTimeCompare`. Tokens are persisted at `~/.config/kitty-mobile/token` with `0600` file permissions (`0700` directory) and can be rotated anytime with `kitty-bridge -rotate-token`.
- **Mobile credential storage**: Server profiles (URLs and tokens) are stored on-device using `expo-secure-store` (Android Keystore / iOS Keychain), with automatic migration from v0.1.0 single-server settings.
- **Socket allowlist enforcement**: Incoming requests specifying a `socket` path are strictly validated against the live sockets discovered by `KITTY_SOCKET_GLOB` (default `/tmp/kitty-*`), preventing arbitrary Unix socket access.
