# Kitty Mobile

Control your **already-open [Kitty](https://sw.kovidgoyal.net/kitty/) terminal sessions** from your phone — over LAN or anywhere on 4G/5G — purpose-built for AI coding workflows (**Codex**, **agy CLI**, **Claude Code**, and interactive TUIs).

- **Desktop Daemon (`server/` — `kitty-bridge`)**: Single-binary Go daemon that speaks Kitty's native DCS remote-control protocol directly over local Unix Domain Sockets (`/tmp/kitty-*`) with zero subprocess fork overhead. Features built-in **Cloudflare Tunnel** lifecycle management (`-tunnel` / `-tunnel-name`), dual-URL pairing QR codes (`url` + `local_url` + `token`), a REST API (including window title renaming via `POST /api/window/title`, screen clearing via `POST /api/window/clear`, remote scrolling via `POST /api/window/scroll`, ANSI-stripped plain-text retrieval via `GET /api/window/plain`, runtime observability via `GET /api/metrics`, and enhanced session metadata with live `preview_line` output snippets), SHA-256 deduplicated WebSocket streaming with 25s keepalive, and constant-time Bearer token auth.
- **Mobile App (`mobile/`)**: Expo (React Native + TypeScript) client with automatic **LAN ↔ Remote failover** (650ms LAN probe with instant fallback to Cloudflare Tunnel on 4G/5G and live `LAN` / `REMOTE` header badges), custom Kitty Mobile app & adaptive icons, an offline-bundled `xterm.js` WebView (flicker-free DEC 2026 synchronized output) with 4 color themes (`GitHub Dark`, `Catppuccin Mocha`, `Tokyo Night`, `Solarized Dark`) and persistent font size with quick presets, multi-server profiles & quick switcher, pinned/favorite sessions with top sorting, live last-line output previews (`preview_line`) with 5s auto-refresh, session search and `All` / `Pinned` / `AI` / `Running` filter chips, background agent completion alerts (`running` → `idle` tappable toast + haptic) on the Sessions list and in-terminal banner, an in-terminal quick session switcher sheet, contextual AI approval quick-action bar (`Yes` / `No` / `Enter` / `Esc`), custom tab/window launch dialog, desktop window focus/rename/close actions, a native multiline prompt composer with an AI CLI slash-command quick-picker (`/compact`, `/status`, `/diff`, `/clear`, `/help`, `/model`, `/plan`), AI CLI quick-action keys and an expandable 2nd-row power shortcut bar (`Shift+Tab`, `Ctrl+L/A/E/R/Z`, `PgUp/PgDn`, `Home/End`), quick AI coding prompt templates, persistent command history recall, plain-text ANSI-stripped reader with search/line filter & share/copy mode, Android hardware Back button / gesture navigation (with double-back to exit), a live server diagnostics card in Settings (`GET /api/metrics`), and dual-URL QR code pairing.

---

## One-Line Desktop Install (`curl`)

Install `kitty-bridge` **and** `cloudflared` together on Linux or macOS (`amd64` / `arm64`) for instant LAN + 4G/5G remote access (recommended):

```sh
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --with-cloudflared --configure-kitty
```

Or install `kitty-bridge` only, or with a background service (`systemd --user` on Linux, `launchd` on macOS):

```sh
# Bridge binary only
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh

# Full setup: kitty-bridge + cloudflared + Kitty config + background service
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --with-cloudflared --configure-kitty --service
```

> If a prebuilt GitHub Release tarball is unavailable (or `--from-source` is passed) and Go is installed, the installer automatically falls back to building `kitty-bridge` from source. Prebuilt archives are verified against `checksums.txt` (SHA-256).

### Installer Flags & Environment Variables

| Flag | Environment Variable | Default | Description |
| :--- | :--- | :--- | :--- |
| `--install-dir DIR` | `INSTALL_DIR` | `$HOME/.local/bin` | Binary installation directory |
| `--version TAG` | `KITTY_MOBILE_VERSION` | `latest` | Release tag to install (e.g. `v0.5.0`) |
| `--repo OWNER/REPO` | `KITTY_MOBILE_REPO` | `stonega/kitty-mobile` | GitHub repository for releases/source |
| `--from-source` | — | off | Force building from Go source |
| `--source-dir DIR` | `KITTY_MOBILE_SOURCE_DIR` | — | Local repository path for source build |
| `--with-cloudflared` | `KITTY_MOBILE_WITH_CLOUDFLARED` | `0` | Download and install official `cloudflared` into `INSTALL_DIR` (skips if already installed) |
| `--configure-kitty` | `KITTY_CONF` | `$HOME/.config/kitty/kitty.conf` | Safely append Kitty remote control config (with timestamped backup) |
| `--service` | — | off | Install & enable `systemd --user` (Linux) or `launchd` (macOS) service |
| `--no-verify` | — | off | Skip SHA-256 checksum verification |
| `-h`, `--help` | — | — | Show installer usage |

### Uninstall

```sh
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/uninstall.sh | sh
# Also remove ~/.config/kitty-mobile (saved auth token):
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/uninstall.sh | sh -s -- --purge-config
```

`scripts/uninstall.sh` supports `--install-dir DIR` (or `INSTALL_DIR`), `--purge-config`, and `-h`/`--help`.

---

## 快速上手（中文）

1. **一键安装桌面端与 Cloudflare Tunnel**：
   ```sh
   curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --with-cloudflared --configure-kitty
   ```
   重启 Kitty 使远程控制配置生效（`allow_remote_control yes` 与 `listen_on unix:/tmp/kitty`）。
2. **一键启动 `kitty-bridge`（内置 Cloudflare Tunnel + 局域网双通道）**：
   ```sh
   # 推荐：自动拉起 Cloudflare Quick Tunnel 并同时监听局域网，打印双地址配对二维码
   kitty-bridge -tunnel

   # 或使用已配置的命名隧道（自定义域名）
   kitty-bridge -tunnel-name <your-tunnel-name> -public-url https://kitty.your-domain.com

   # 仅局域网直连测试
   kitty-bridge -addr 0.0.0.0:8787
   ```
   首次运行会在 `~/.config/kitty-mobile/token` 生成持久化 Token，并在终端打印包含外网隧道地址与局域网地址的双通道配对二维码。
3. **打开手机端 App 扫码连接**：使用 **Expo Go** 或自行构建的 **Android APK**，点击设置图标扫描终端二维码。手机端会自动执行 **650ms 局域网探测**：在家连 Wi-Fi 时走低延迟 `LAN` 直连，外出切 4G/5G 时自动无缝切换至 `REMOTE`（Cloudflare Tunnel），顶部状态栏实时显示 `LAN` / `REMOTE` 徽章。

---

## Setup Guide

### 1. Configure Kitty

Kitty must expose a Unix socket for remote control. Either pass `--configure-kitty` to the installer or add these lines to `~/.config/kitty/kitty.conf`:

```conf
allow_remote_control yes
listen_on unix:/tmp/kitty
```

Restart Kitty, then confirm a socket exists (e.g. `/tmp/kitty-<pid>`):

```sh
ls -la /tmp/kitty-*
```

### 2. Run `kitty-bridge`

```sh
# Built-in Cloudflare Quick Tunnel + LAN hybrid mode (recommended — zero manual tunnel setup)
kitty-bridge -tunnel

# Built-in Named Cloudflare Tunnel with custom domain
kitty-bridge -tunnel-name kitty-mobile -public-url https://kitty.your-domain.com

# Direct LAN access only
kitty-bridge -addr 0.0.0.0:8787

# Loopback only (when managing your own tunnel or Tailscale Serve)
kitty-bridge -addr 127.0.0.1:8787 -public-url https://kitty.your-domain.com
```

**CLI Flags & Environment Variables:**

| Flag | Env Var | Default | Description |
| :--- | :--- | :--- | :--- |
| `-addr` | `KITTY_BRIDGE_ADDR` | `127.0.0.1:8787` (`0.0.0.0:8787` with `-tunnel`) | HTTP listen address |
| `-tunnel` | `KITTY_BRIDGE_TUNNEL` | `false` | Automatically start a managed Cloudflare Quick Tunnel (`trycloudflare.com`) and emit a dual-URL QR code |
| `-tunnel-name` | `KITTY_BRIDGE_TUNNEL_NAME` | — | Automatically start a managed named Cloudflare Tunnel (`cloudflared tunnel run <name>`) |
| `-token` | `KITTY_BRIDGE_TOKEN` | auto-generated | Bearer auth token (persisted in `~/.config/kitty-mobile/token`) |
| `-socket-glob` | `KITTY_SOCKET_GLOB` | `/tmp/kitty-*` | Glob pattern of allowed Kitty Unix sockets |
| `-public-url` | `KITTY_BRIDGE_PUBLIC_URL` | auto-detected tunnel or LAN URL | Public HTTPS URL embedded in the pairing QR code |
| `-qr` | — | `true` | Print pairing QR code on startup (`url`, `local_url`, and `token`) |
| `-version` | — | — | Print `kitty-bridge` version (e.g. `v0.5.0`) and exit |
| `-print-token` | — | — | Print the current persisted auth token and exit |
| `-rotate-token` | — | — | Generate and persist a new auth token, print it, and exit |

### 3. Remote Access & Automatic LAN ↔ Remote Switching

#### Option A: Built-in Cloudflare Tunnel (Recommended)

Works over 4G/5G without occupying a mobile VPN slot, terminates TLS automatically, and pairs with **automatic LAN ↔ Remote switching** on the mobile app.

**One-command Quick Tunnel (no domain required):**

Install `cloudflared` alongside `kitty-bridge` using `--with-cloudflared`, then run:

```sh
kitty-bridge -tunnel
```

`kitty-bridge` automatically spawns `cloudflared`, binds `0.0.0.0:8787` so both LAN and tunnel traffic work simultaneously, prints a **dual-URL pairing QR code** (`url` + `local_url` + `token`), and cleanly terminates the tunnel on `SIGINT`/`SIGTERM`.

**Named persistent tunnel (custom domain):**

1. Create a tunnel in [Cloudflare Zero Trust](https://one.dash.cloudflare.com/) (or via `cloudflared tunnel create kitty-mobile`).
2. Route your hostname (e.g. `kitty.your-domain.com`) to `http://127.0.0.1:8787`.
3. Run:
   ```sh
   kitty-bridge -addr 0.0.0.0:8787 -tunnel-name kitty-mobile -public-url https://kitty.your-domain.com
   ```

**Automatic LAN ↔ Remote Failover on Mobile:**

When paired with both a LAN URL and a Remote Tunnel URL, the mobile app automatically probes `${lanUrl}/api/health` with a **650ms** timeout on startup, profile switch, pull-to-refresh, and WebSocket reconnect:
- **On home/office Wi-Fi**: connects directly over LAN for lowest latency and displays a green **`LAN`** badge in the Sessions and Terminal headers.
- **Walking onto 4G/5G**: instantaneously falls back to the Cloudflare Tunnel (`wss://`) without leaving your active terminal screen and switches the header badge to blue **`REMOTE`**.

#### Option B: Tailscale Serve

If your desktop and phone are on the same Tailnet (and your phone does not need a separate proxy VPN):

```sh
tailscale serve --bg 8787
kitty-bridge -addr 127.0.0.1:8787 -public-url https://<machine>.<tailnet>.ts.net
```

### 4. Mobile App Setup

#### Option A: Expo Go (Fastest for Development)

```sh
cd mobile
bun install
bun run start
```

Open **Expo Go** on Android or iOS, scan the Expo dev server QR code, then tap the Settings icon in Kitty Mobile to scan the `kitty-bridge` pairing QR code.

#### Option B: Standalone Android APK (EAS Build or Local Gradle)

**Using EAS Build (`mobile/eas.json`):**

```sh
cd mobile
# Internal sideloadable Android APK
npx eas-cli build --platform android --profile preview

# Production Android AAB / iOS App Store build
npx eas-cli build --platform all --profile production
```

**Local Android Release APK (requires Android SDK):**

```sh
make build-apk
# or:
cd mobile/android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
```

---

## Architecture

```text
+-----------------------------------+         HTTPS / WSS (TLS)
|       Kitty Mobile (Phone)        |    Cloudflare Tunnel / Tailscale
|  Expo React Native + TypeScript   | <==============================> +
|  - Offline xterm.js (DEC 2026)    |                                  |
|  - Multiline Prompt, Templates &  |                                  v
|    History + Plain-Text Reader    |               +-------------------------------------+
|  - Completion Alerts & Profiles   |               |      kitty-bridge (Go Daemon)       |
|  - SecureStore Token + QR Scanner |               |   127.0.0.1:8787 (loopback only)    |
+-----------------------------------+               |  - Bearer Auth (constant-time)      |
                                                    |  - REST: /api/sessions, /api/metrics|
                                                    |          /api/window/*              |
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
| `GET /api/sessions` | Discover running Kitty instances, tabs, and windows (with per-window `preview_line` output snippets), plus top-level `server_version` and `active_ws_clients` |
| `GET /api/metrics` | Daemon metrics: `{version, uptime_sec, active_ws_clients, discovered_sockets, timestamp}` |
| `GET /api/window/text` | Fetch current terminal screen contents for a window (`socket`, `id`) |
| `GET /api/window/plain` | Fetch ANSI-stripped plain-text terminal contents (`socket`, `id`, optional `extent=screen\|all`) returning `{text, lines, cols, rows, title, cwd}` |
| `POST /api/window/text` | Send text/prompt input to a window (`{socket, id, text, enter}`) |
| `POST /api/window/key` | Send a special key sequence (e.g. `Enter`, `Esc`, `Tab`, `Ctrl+C`) to a window |
| `POST /api/window/scroll` | Scroll a Kitty window (`{socket, id, amount}`: `"page_up"`, `"page_down"`, `"home"`, `"end"`, or integer line delta) |
| `POST /api/window/clear` | Clear/redraw a Kitty window's terminal screen (`{socket, id}`) |
| `POST /api/window/focus` | Focus a Kitty window on the desktop (`{socket, id}`) |
| `POST /api/window/title` | Rename a Kitty window title (`{socket, id, title}`) |
| `POST /api/window/launch` | Launch a new Kitty `tab` or `window` with optional `title` and `cwd` |
| `POST /api/window/close` | Close a Kitty window (`{socket, id}`) |
| `GET /ws/window` | Real-time SHA-256 deduplicated terminal stream with 25s ping/pong keepalive |

---

## Security Model

- **Loopback by default**: `kitty-bridge` binds to `127.0.0.1:8787` by default so it is never exposed directly to your LAN unless you explicitly pass `-addr 0.0.0.0:8787`.
- **Transport encryption**: Remote access is delegated to **Cloudflare Tunnel** or **Tailscale Serve**, providing end-to-end TLS (`https://` / `wss://`) without opening router ports.
- **Bearer token authentication**: Every API and WebSocket endpoint (except `GET /api/health`) requires a 192-bit random hex token checked via `crypto/subtle.ConstantTimeCompare`. Tokens are persisted at `~/.config/kitty-mobile/token` with `0600` file permissions (`0700` directory) and can be rotated anytime with `kitty-bridge -rotate-token`.
- **Mobile credential storage**: Server profiles (URLs and tokens) are stored on-device using `expo-secure-store` (Android Keystore / iOS Keychain), with automatic migration from v0.1.0 single-server settings.
- **Socket allowlist enforcement**: Incoming requests specifying a `socket` path are strictly validated against the live sockets discovered by `KITTY_SOCKET_GLOB` (default `/tmp/kitty-*`), preventing arbitrary Unix socket access.

---

## Contributing & License

See [CONTRIBUTING.md](CONTRIBUTING.md) for local development setup and testing instructions, and [CHANGELOG.md](CHANGELOG.md) for release history.

Licensed under the [MIT License](LICENSE).
