# Kitty Mobile reference

[Quick start](../README.md) · [Cloudflare Tunnel](../README.md#cloudflare-tunnel) · [API](#api-overview)

## Installer

Run `sh scripts/install.sh --help` from a checkout for all options. Without flags the installer installs the bridge and prints the next steps. It checks release archives against SHA-256 checksums when available and can fall back to a source build with Go.

| Flag | Environment Variable | Default | Description |
| :--- | :--- | :--- | :--- |
| `--install-dir DIR` | `INSTALL_DIR` | `$HOME/.local/bin` | Binary installation directory |
| `--lan` |  | off | Configure Kitty and start foreground pairing on a trusted LAN |
| `--tunnel` |  | off | Add cloudflared and start foreground pairing over LAN and a public Quick Tunnel. Review existing Cloudflare configs manually. |
| `--version TAG` | `KITTY_MOBILE_VERSION` | `latest` | Release tag to install (e.g. `v0.12.0`) |
| `--repo OWNER/REPO` | `KITTY_MOBILE_REPO` | `stonega/kitty-mobile` | GitHub repository for releases/source |
| `--from-source` |  | off | Force building from Go source |
| `--source-dir DIR` | `KITTY_MOBILE_SOURCE_DIR` |  | Local repository path for source build |
| `--with-cloudflared` | `KITTY_MOBILE_WITH_CLOUDFLARED` | `0` | Download and install official `cloudflared` into `INSTALL_DIR` (skips if already installed) |
| `--configure-kitty` | `KITTY_CONF` | `$HOME/.config/kitty/kitty.conf` | Add missing remote control settings with a backup. Respects `KITTY_CONFIG_DIRECTORY` and `XDG_CONFIG_HOME`. |
| `--service` |  | off | Install & enable `systemd --user` (Linux) or `launchd` (macOS) service |
| `--no-verify` |  | off | Skip SHA-256 checksum verification |
| `-h`, `--help` |  |  | Show installer usage |

Quick start requires terminal output for pairing. For an install-only script, use `--configure-kitty` with optional `--with-cloudflared`. To build from the current checkout, add `--source-dir .`.

### Uninstall

```sh
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/uninstall.sh | sh
# Also remove ~/.config/kitty-mobile (saved auth token):
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/uninstall.sh | sh -s -- --purge-config
```

`scripts/uninstall.sh` supports `--install-dir DIR` (or `INSTALL_DIR`), `--purge-config`, and `-h`/`--help`.

## Bridge CLI

| Flag | Env Var | Default | Description |
| :--- | :--- | :--- | :--- |
| `-addr` | `KITTY_BRIDGE_ADDR` | `127.0.0.1:8787` (`0.0.0.0:8787` with `-tunnel`) | HTTP listen address |
| `-tunnel` | `KITTY_BRIDGE_TUNNEL` | `false` | Smart Cloudflare Tunnel mode: auto-detects `~/.cloudflared/config.yml` named tunnel or falls back to a Quick Tunnel (`trycloudflare.com`, with automatic proxy-bypass retry on HTTP 429) and emits a dual-URL QR code |
| `-tunnel-name` | `KITTY_BRIDGE_TUNNEL_NAME` |  | Automatically start a managed named Cloudflare Tunnel (`cloudflared tunnel run <name>`) |
| `-token` | `KITTY_BRIDGE_TOKEN` | auto-generated | Bearer auth token (persisted in `~/.config/kitty-mobile/token`) |
| `-socket-glob` | `KITTY_SOCKET_GLOB` | `/tmp/kitty-*` | Glob pattern of allowed Kitty Unix sockets |
| `-public-url` | `KITTY_BRIDGE_PUBLIC_URL` | auto-detected tunnel or LAN URL | Public HTTPS URL embedded in the pairing QR code |
| `-qr` |  | `true` | Print a pairing QR code when reachable from a phone (`url`, `local_url`, and `token`) |
| `-preview-policy` | `KITTY_PREVIEW_POLICY` | `ask` | `ask` requires desktop approval for new paths. `auto` adds the live Kitty working directory. `manual` accepts only configured roots. The explicit flag also works with `-install-service` |
| `-preview-root` | `KITTY_PREVIEW_ROOTS` | none | Repeat for each preapproved project folder. The environment variable accepts colon-separated paths |
| `-version` |  |  | Print `kitty-bridge` version (e.g. `v0.12.0`) and exit |
| `-print-token` |  |  | Print the current persisted auth token and exit |
| `-rotate-token` |  |  | Generate and persist a new auth token, print it, and exit |
| `-install-service` |  |  | Install and enable the autostart background service (`systemd --user` on Linux, `launchd` on macOS) and exit |
| `-uninstall-service` |  |  | Stop and remove the autostart background service and exit |
| `-service-status` |  |  | Print the current autostart background service status and exit |

### Background service

Pair in the foreground first. Stop that process with Ctrl+C before installing the user service.

```sh
~/.local/bin/kitty-bridge -install-service
~/.local/bin/kitty-bridge -service-status
```

Check `~/.config/kitty-mobile/env` before enabling autostart. The built-in installer can enable tunnels when it finds `~/.cloudflared/config.yml`. Foreground flags do not carry over. For LAN access on a trusted network set `KITTY_BRIDGE_ADDR=0.0.0.0:8787` and `KITTY_BRIDGE_TUNNEL=0` in that file, leaving the tunnel name and public URL unset. Reinstall the service after changes. Use `~/.local/bin/kitty-bridge -uninstall-service` to remove it.

### Tailscale Serve

If your desktop and phone are on the same Tailnet (and your phone does not need a separate proxy VPN):

```sh
tailscale serve --bg 8787
kitty-bridge -addr 127.0.0.1:8787 -public-url https://machine.tailnet.ts.net
```

## Mobile builds

### On-device dictation

Native builds need Git and [rustup](https://rustup.rs/) on the build host. The Android Gradle task and the iOS local pod run [the build script](../mobile/modules/kitty-dictation/native/build.sh). The first build fetches the pinned TinyASR source, installs Rust 1.99.1 and the requested targets through rustup if missing, and builds the static library. The iOS build also needs Xcode and CocoaPods. Ensure hosted build workers have rustup on PATH before Gradle or pod installation. Rebuild the native app after changing this module. Expo Go omits the microphone button.

The app downloads only the [selected language pack and shared voice activity detector](../mobile/src/lib/dictation.ts) from the pinned upstream revision on GitHub. Files are verified with SHA-256 before installation in the app cache. Simplified and traditional Chinese share the same model. The first Chinese download is 37.4 MiB including the detector. Clearing the cache or system storage pressure can require another download.

Microphone access is requested when starting dictation. Audio is processed in memory on the phone. **Done & send** waits for the final transcript and sends the combined draft through the same confirmed delivery path as typed prompts. Disconnected sessions, a draft changed during dictation or the ten-minute limit leave the text in the editor for manual sending. Backgrounding the app cancels the session.

**Distribution.** [TinyASR and its model files](https://github.com/dkaraush/tinyasr/tree/70ba462fabf7683f1da0252f8223a94396aca4f6#license) use GPL-3.0-or-later. Native builds include [the license and notices](../mobile/modules/kitty-dictation/licenses). Before distributing a linked build, review the combined application's license, corresponding source and store terms. The repository's MIT notice alone does not cover these dependencies.

**Using EAS Build (`mobile/eas.json`):**

```sh
cd mobile
# Internal sideloadable Android APK
npx eas-cli build --platform android --profile preview

# Production Android AAB / iOS App Store build
npx eas-cli build --platform all --profile production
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

All endpoints except `GET /api/health` require `Authorization: Bearer <token>` (or `?token=<token>` for WebSocket connections).

| Method & Path | Description |
| :--- | :--- |
| `GET /api/health` | Unauthenticated liveness check (`{ok: true}`) |
| `POST /api/preview/open` | Resolve `{socket,id,pid,cwd,path,parent?}`. Returns file metadata and a short-lived ID, or 403 `access_required` with candidate scopes. Opening a path never starts a desktop prompt |
| `GET /api/preview/access` | List policy, desktop roots, grants and the pending request for this bridge |
| `POST /api/preview/requests` | Submit `{kind,path,persistent}` with kind `file` or `directory`. Returns 202 for a pending request or 200 for an existing matching grant. New grants and upgrades require local desktop approval |
| `GET /api/preview/requests/{id}` | Check the decision. Reopen the original file after approval |
| `DELETE /api/preview/requests/{id}` | Cancel a pending request. Returns the actual status if already decided |
| `DELETE /api/preview/grants/{id}` | Revoke an approved grant and invalidate subsequent reads through its handles |
| `GET /api/preview/{id}` | Read the file, with HEAD and Range support. Add `?view=summary` for Office or archive listings |
| `DELETE /api/preview/{id}` | Release the preview ID. The desktop file stays unchanged |
| `GET /api/sessions` | Discover running Kitty instances, tabs, and windows (with per-window `preview_line` output snippets), plus top-level `server_version` and `active_ws_clients` |
| `GET /api/metrics` | Daemon metrics: `{version, uptime_sec, active_ws_clients, discovered_sockets, timestamp}` |
| `GET /api/theme` | Fetch the active desktop Kitty window's live color palette (`{colors, socket, window_id}`, including `active_tab_background`, `active_tab_foreground`, and `active_border_color`) for app-wide theme syncing |
| `GET /api/window/text` | Fetch current terminal screen contents for a window (`socket`, `id`) |
| `GET /api/window/colors` | Fetch the active Kitty window's live color palette (`socket`, `id`) via Kitty `get-colors` for `Kitty Sync` theming |
| `GET /api/window/plain` | Fetch ANSI-stripped plain-text terminal contents (`socket`, `id`, optional `extent=screen\|all`) returning `{text, lines, cols, rows, title, cwd}` |
| `GET /api/window/export` | Export full ANSI-stripped session transcript (`socket`, `id`, optional `format=md\|txt`, default `md`) as downloadable Markdown or plain text |
| `POST /api/window/text` | Send text to a window (`{socket, id, text, submit?, bracketed_paste?}`). With `submit: true` the bridge also sends Enter. A successful response is `{ok: true}`. |
| `POST /api/window/image` | Upload a base64/data-URI image (up to 20MB, `{socket, id, data_base64, mime_type?, caption?, submit?}`), save it to `<tmp>/kitty-mobile-uploads/`, and inject the local file path (and optional caption) into the Kitty window |
| `POST /api/window/key` | Send a special key sequence (e.g. `Enter`, `Esc`, `Tab`, `Ctrl+C`) to a window |
| `POST /api/windows/broadcast` | Broadcast text or key sequences concurrently to multiple Kitty windows (`{targets: [{socket, id}], text?, keys?, submit?, bracketed_paste?}`) |
| `POST /api/window/scroll` | Scroll a Kitty window (`{socket, id, amount}`: `"page_up"`, `"page_down"`, `"home"`, `"end"`, or integer line delta) |
| `POST /api/window/clear` | Clear/redraw a Kitty window's terminal screen (`{socket, id}`) |
| `POST /api/window/focus` | Focus a Kitty window on the desktop (`{socket, id}`) |
| `POST /api/window/title` | Rename a Kitty window title (`{socket, id, title}`) |
| `POST /api/window/launch` | Launch a Kitty `tab` or `window` with optional `title`, `cwd`, and split `location` (`"hsplit"` \| `"vsplit"`). Set `source_window_id` to a pane ID on the same socket to open in its OS window. |
| `POST /api/window/close` | Close a Kitty window (`{socket, id}`) |
| `POST /api/tab/focus` | Focus a Kitty tab on the desktop (`{socket, id}`) |
| `POST /api/tab/close` | Close a Kitty tab (`{socket, id}`) |
| `GET /ws/window` | Real-time SHA-256 deduplicated terminal stream with 25s ping/pong keepalive |

---

## Security Model

All preview routes require a native Bearer header and reject browser origins. The default policy starts with no implicit file access. Each bridge accepts one prompt at a time, with a two-minute deadline. The bridge opens a separate Kitty instance without the user's configuration or remote control. It checks that the process connecting to a private, one-use Unix socket is a child of the instance it started. The bridge only sends the display details after this check.

Approval requires a graphical session. A Kitty launch failure falls back to Zenity on Linux or the macOS system dialog. Denying, closing, cancelling and timing out never trigger a second prompt. Temporary grants expire after one hour or when the bridge stops. Remembered grants are stored in a private, token-specific file beside the bridge's default token file. Rotating the token and restarting isolates new pairings. Manual mode ignores saved grants and disables requests.

All clients with the same token can request ordinary files under shared directories, including paths never printed on screen. Directory access is recursive. Automatic mode checks the live Kitty window, PID and working directory on subsequent reads. A paired user can change a terminal's working directory, so use automatic mode only with trusted clients. These checks govern the preview API. Terminal control already allows commands under the desktop account. Avoid sharing a home directory, system directories or credentials. The bridge rejects symlinks, non-regular files and common secret names. These exclusions cannot identify all confidential files.

File IDs expire after 15 minutes of inactivity or when evicted. Applications should release them when closing a view. Revocation blocks new reads through the grant. It cannot retract bytes already delivered, stop an in-flight transfer or override another permission covering the same path.

- The bridge defaults to loopback. Both quick start modes and the default tunnel mode listen on all interfaces. Only use plain HTTP on a trusted network.
- A public tunnel provides HTTPS and WSS to the tunnel provider. Keep the pairing QR and token private. Run `kitty-bridge -rotate-token` in a private terminal, restart the bridge and pair again if a generated token leaks.
- **Bearer token authentication**: Every API and WebSocket endpoint (except `GET /api/health`) requires a 192-bit random hex token checked via `crypto/subtle.ConstantTimeCompare`. Tokens are persisted at `~/.config/kitty-mobile/token` with `0600` file permissions (`0700` directory) and can be rotated anytime with `kitty-bridge -rotate-token`.
- **Mobile credential storage**: Server profiles (URLs and tokens) are stored on-device using `expo-secure-store` (Android Keystore / iOS Keychain), with automatic migration from v0.1.0 single-server settings.
- **Socket allowlist enforcement**: Incoming requests specifying a `socket` path are strictly validated against the live sockets discovered by `KITTY_SOCKET_GLOB` (default `/tmp/kitty-*`), preventing arbitrary Unix socket access.
