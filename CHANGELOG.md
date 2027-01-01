# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.23.2] - 2027-01-01

### Added

- Open Ghostty and tmux sessions alongside Kitty on mobile. The app shows the controls available for each backend.
- Desktop bridge upgrades can configure Ghostty automatically on Linux and macOS. Reload Ghostty and open a new tab to access it from a paired phone. Custom startup commands and explicit AppleScript restrictions are preserved.
- Edit saved bridge connections from the desktop menu and use the suggested Cloudflare tunnel names.

### Changed

- The session launcher defaults to the selected pane's working directory. Mobile alerts and confirmations now follow the app theme.
- Added dark and tinted iOS app icons and a link to rate Kitty Mobile in Settings.

### Fixed

- Improved quoted folder completion, multi-word slash command searches and approval menu detection.
- Restored the running bridge when token rotation fails and fixed Ghostty upgrade detection through symlinked directories.
- Ghostty tests now check platform-specific capabilities on Linux and exercise AppleScript on macOS.

## [0.23.1] - 2026-12-29

### Added

- Added inline home-directory folder picker and recent launch command history when creating a new terminal session.
- Declared full 6-language iOS localization (`CFBundleLocalizations` for `en`, `zh-Hans`, `ja`, `ko`, `de`, `es`) and expanded App Store metadata across all 6 locales with automated CI metadata validation.

### Changed

- Significantly improved mobile cold-start performance by externalizing WebView assets, enabling Metro `inlineRequires`, splitting i18n bundles, adding a fast local preference store, lazy-loading screens, and removing unused `reanimated`/`worklets` native overhead.
- Refined the app icon for sharper contrast on dark iOS Home Screens and clearer small-size legibility, with an embedded sRGB ICC profile.
- Updated `mobile/PRIVACY.md` for arbitrary file uploads, built-in file editing, and local preference storage; aligned iOS microphone/photo permission strings and scrubbed third-party hardware brand names from theme descriptions.
- Matched `Esc` shortcut button accent styling with `Ctrl+C`.

### Fixed

- Fixed a duplicate `v` prefix in the bridge version display.

## [0.23.0] - 2026-12-28

### Added

- Added live coding-agent detection and verified per-tool slash command catalogs (Antigravity including `/new` and `/swarm`, Codex, Claude, Gemini, OpenCode, and Aider) with a manual switcher in Kitty Mobile.
- Added async bounded server scrollback in `kitty-bridge` with bidirectional compatibility and native virtual-spacer mobile scrollback with a pull-up-at-top history trigger.

### Fixed

- Fixed bottom left/right terminal window swipe switching after launching new windows, across iOS `TextInput` drags, and on fast flicks.
- Fixed intermittent black terminal screens on entry with a `bootId` ready handshake, watchdog, and renderer-crash recovery.
- Tightened Yes/No approval prompt detection with `at_prompt` suppression, TUI footer filtering, debounce, and stable dismiss keys.

## [0.22.0] - 2026-12-24

### Added

- Separated `kitty-bridge` into two distinct UIs with **↑/↓ + Enter** navigation: a read-only **View UI** (`kitty-bridge` with a grouped Menu and Maintenance submenu) and a dedicated 4-step **Setup UI** (`kitty-bridge setup`: `1 Kitty → 2 Connections → 3 Review → 4 Done`).
- Added guided Cloudflare Named Tunnel onboarding inside Setup (in-flow `cloudflared tunnel login`, auto-create or ↑/↓ select local tunnels without manual UUID copy-paste, inline hostname entry, and automatic DNS routing with `--overwrite-dns` conflict confirmation).
- Added on-demand `cloudflared` download inside Setup when enabling Cloudflare Quick or Named Tunnel, removing the upfront download from `install.sh --setup`.
- Added guided Tailscale and self-hosted **Headscale** support: automatic Linux Tailscale installation (`curl -fsSL https://tailscale.com/install.sh | sh`), `--login-server` onboarding, automatic free Serve port suggestions, and direct `100.64.0.0/10` WireGuard IP listening and mobile route recognition.

### Changed

- View UI now shows live Kitty window and tab counts instead of raw socket counts and prompts to restart Kitty when none are detected; Setup no longer auto-spawns a new Kitty window after updating `kitty.conf`.
- Step 4 of `kitty-bridge setup` now stays open on the live pairing QR until dismissed and clears the QR code and inline image from the terminal on exit.

### Fixed

- Fixed token rotation to stop/restart the user service and preserve saved connections, along with remaining P2/P3 mobile and Kitty graphics audit fixes (PR #14).

## [0.21.0] - 2026-12-23

### Added

- Added a terminal file browser and text file editor in Kitty Mobile.
- Added command autocomplete and a terminal switch frame cache in Kitty Mobile.
- Show starting and retrying connections (including rate-limit `429` and slow-network timeout reasons) directly in the `kitty-bridge` TUI dashboard instead of hiding pending routes or reporting a starting service as stopped.

### Changed

- Redesigned the Android status bar notification icon in Kitty Mobile.
- Cloudflare Quick Tunnel now uses `--protocol http2` with a 45s startup timeout, includes recent `cloudflared` logs on timeout, retries once without proxy environment variables on timeout as well as HTTP `429`, and uses longer `429` retry backoff.

### Fixed

- Fixed installer `ExecStart` quoting, self-updater downloads, and startup storage errors.

## [0.20.0] - 2026-12-21

### Added

- Added `kitty-bridge` interactive auto-update checks and in-place binary upgrades (with `-no-update-check` opt-out).

## [0.19.0] - 2026-12-19

### Added

- Added arbitrary file upload support (`POST /api/window/file`) up to 50 MB via streaming `multipart/form-data`, preserving sanitized original filenames in `<tmp>/kitty-mobile-uploads/` and injecting the desktop path (with optional caption) into the target Kitty window.
- Added a unified attachment strip in the mobile prompt bar (`Photo`, `File`, `Paste image`) with a floating file preview card showing file icon/thumbnail, filename, and size.
- Added a special **Numpad** shortcut category (`123`) that opens an inline 4×4 numeric keypad with an optional **Auto ↵** toggle for fast number entry and menu choices.
- Added a dedicated **Shortcuts** management screen accessible from Settings and the expanded `FN` bar, supporting drag-to-reorder, custom key/text/numpad shortcuts, primary/`FN` placement, visibility toggles, and reset to defaults.
- Expanded the slash command picker to 36 categorized CLI/agent commands (`Session`, `Mode`, `Code`, `Tools`) with descriptions, inline filtering, a full searchable sheet, and custom slash commands.
- Added terminal window actions, global background completion alerts, initial command launch support, and an updated outline voice input icon in Kitty Mobile.

## [0.18.0] - 2026-12-18

### Added

- `kitty-bridge` now opens directly into the live pairing QR code dashboard, showing active connections in phone priority order, Kitty socket count, and login autostart status.
- Press number keys (`1`–`4`) directly in the `kitty-bridge` QR UI to edit a connection, or `C` to manage all connections (with `Back` returning to the QR UI).
- Multi-connection background setups are now supervised by the user autostart service (`systemd --user` on Linux, `launchd` on macOS) via `-saved` so connections automatically start at login.
- Added an Auto/Select route picker in Kitty Mobile and removed the separate allow-public gate.

### Changed

- Removed the standalone `kitty-bridge qrcode` command (run `kitty-bridge` directly instead).
- Simplified the mobile Desktop Setup Guide to a single setup step since setup starts the bridge directly.
- Kept clipboard and screenshot previews across terminal switches in Kitty Mobile.

### Fixed

- Scoped notifications, prompt drafts, and recent captures per server profile in Kitty Mobile.
- Persisted large collections in bounded SecureStore entries on mobile.
- Checked macOS aliases before applying preview policy on the server.

## [0.17.0] - 2026-12-16

### Changed

- The installer shows the installation folder after setup. If your shell cannot find `kitty-bridge` there, it prints a command you can add to your shell profile.
- Use the arrow keys and Enter to review Kitty remote control settings. If settings conflict, setup asks for a second confirmation before backing up `kitty.conf` and appending the proposed lines.
- After updating `kitty.conf`, interactive setup tries to open a new Kitty process for shared sessions. Continue setup in the original window. Existing sessions stay open.
- The mobile app has a new pixel cat icon and splash screen. Busy buttons show three pulsing lights.

### Fixed

- Tapping the terminal input area brings up the mobile keyboard.
- On iOS, the pairing QR scanner opens from the server editor.

## [0.16.0] - 2026-12-15

### Added

- Open **Links** in the terminal or Reader to choose a URL or file path from a list. Long-press a link to copy or share it.
- Read the privacy policy and search open source credits offline in Settings. Settings also links to the project on GitHub.

### Changed

- `install.sh` downloads the standalone Linux or macOS binary from GitHub Releases and verifies its SHA-256 checksum. A failed download stops the installer. Use `make install-local` for local development builds.
- Paired devices now open read-only file previews directly, including for files outside the current project. The desktop prompt and the app’s file access settings have been removed. Use `-preview-root` to restrict previews to specific directories. Update both the bridge and the app.

### Fixed

- Taps now follow the highlighted link text. If several links are close together, the app lets you choose which one to open.

## [0.15.0] - 2026-12-14

### Added

- Android releases include a signed APK and its SHA-256 checksum alongside the Linux and macOS bridge archives.
- Server cards show the available addresses, connection types and active route. Setup includes guidance for connecting phones to Tailscale.
- Kitty Mobile shows inline images from visible Kitty panes, including `kitten icat` output. Update the desktop bridge and mobile app together.
- `kitty-bridge qrcode` prints the pairing QR, computer name and live connection addresses in phone priority order, then exits. Use `kitty-bridge start`, `kitty-bridge restart` and `kitty-bridge stop` to manage background connections or an installed user service.

### Changed

- `kitty-bridge setup` shows account, domain and app requirements. Press Space to toggle each connection or Enter to edit its settings. Enabled connections run together, with LAN enabled by default. One QR covers all live addresses, including on small terminals.
- The phone prefers LAN, followed by Tailscale and allowed Cloudflare named and Quick Tunnels. An open remote terminal switches back once a verified LAN connection is ready. New Tailscale devices can be saved offline and verified once reachable.
- When a computer changes Wi-Fi, Kitty Mobile updates its LAN address through an available Tailscale or allowed Cloudflare connection. Scanning a new QR for the same device and token also saves a verified LAN change automatically.
- Kitty pairing codes have square outer corners and the original blinking pixel cat in the center. Other terminals use a text QR.

## [0.14.0] - 2026-12-14

### Added

- Run `kitty-bridge setup` to review Kitty settings, apply missing lines with a backup and pair a phone. Use `setup --dry-run` for a read-only check.
- Manage the desktop bridge from the CLI or **Advanced settings → Manage installation**. Reinstall the current build, back up and reset settings, or uninstall with an explicit option to delete credentials. Preview changes with `--dry-run`.

### Changed

- The installer runs `kitty-bridge setup` for `--setup`. Run `kitty-bridge` for the inline connection picker. The full-screen picker and `-tui` flag have been removed.

## [0.13.0] - 2026-12-14

### Added

- Pair one computer across multiple bridge addresses. An updated app verifies the device key, syncs live routes, and can replace unreachable addresses by rescanning a new QR without losing the saved device name.
- Tap terminal paths to preview Markdown, code, images, video and other supported files in the app. Request read-only access from the phone, approve in an isolated Kitty window and manage grants in Settings. The bridge also supports fixed directories and optional automatic access under the live Kitty working directory.
- Open PDFs and other unsupported files with a system viewer using a temporary local copy. If no viewer is available, save or share the copy.
- Native mobile builds support on-device TinyASR dictation with downloadable language packs, a full-screen dot-matrix preview, one-tap sending and offline drafts.
- Kitty Mobile keeps unsent text, the pending image and the Enter setting for each window in memory. Switch sessions or return to the list without moving the draft. Use **Filter → With drafts** to find it again.
- The prompt editor stays available while disconnected. A send needs confirmation from the bridge before the app clears the draft and records a submitted prompt in history. An unconfirmed request stays visible for manual review.
- Run `kitty-bridge` in a terminal or install with `--setup` to choose a connection, scan a QR and monitor the bridge in English or Chinese. Same Wi-Fi and Cloudflare Quick Tunnel (`-quick`) require no account or domain. A separate Cloudflare Named Tunnel option checks the local port and asks you to confirm the fixed hostname.
- Existing Tailscale users can pair over private HTTPS with `-tailscale` and enable autostart with `-install-service -tailscale`.
- The mobile app includes four rack-inspired color presets, a session overview strip, themed confirmation dialogs and a language selector with six languages.

### Fixed

- Late connection callbacks no longer change the active terminal after a switch. A repeated clipboard preview stays in its original window. Long-press the image button to paste it into another window.
- Fresh Android release builds allow HTTP connections to a bridge on trusted Wi-Fi. Terminal colors preserve RGB values in live output and scrollback.

## [0.12.0] - 2026-12-11

### Added

#### Mobile App (`mobile/`)
- **Pinch-to-Zoom Terminal Font Size**: Added two-finger pinch-to-zoom directly inside the `xterm.js` WebView to smoothly scale crisp native terminal font size (`7–18 pt`) with a live floating `pt` indicator and automatic persistence.
- **Local System Notifications for AI Completion & Approvals**: Integrated `expo-notifications` (with high-priority Android notification channel `kitty-alerts`, runtime permission handling, and per-session cooldown) to send local notifications when a background AI CLI session completes (`running` → `idle`) or waits for an approval prompt, with tap-to-open navigation directly into the target Kitty terminal session and a Settings toggle.
- **Unified Terminal Preferences in Settings**: Added Terminal Display Theme picker (with color swatches), Default Terminal Font Size controls (`A-` / presets / `A+`), Keep Screen Awake toggle, and AI Notifications toggle into Settings.

#### Desktop Daemon (`kitty-bridge`)
- Bumped server version to `0.12.0`.

### Changed

#### Mobile App (`mobile/`)
- **Cleaner Terminal Header**: Removed the theme switcher, font size (`A-` / badge / `A+`), and Keep Awake buttons from the Terminal screen header/toolbar now that they are unified in Settings and pinch-to-zoom is supported.

## [0.11.0] - 2026-12-10

### Added

#### Mobile App (`mobile/`)
- **Swipe Navigation & Finger-Tracking Transitions**: Added a native horizontal pager to swipe between Kitty OS window tabs on the Home screen (with tuned 16% swipe threshold and Android edge-swipe direction fix) and horizontal swipe gestures on the Terminal bottom input bar with finger-tracking slide animations to switch Kitty sessions.
- **Pixel-Art `KittyLoader` & Custom Pull-to-Refresh**: Added a crisp pixel-art blinking/bouncing `KittyLoader` component for loading states and replaced native `RefreshControl` with a custom Kitty pull-to-refresh gesture.
- **Grid Split-Pane Badges**: Displayed split-pane indicator badges (e.g. `1/2`) on 2-column Grid cards for multi-pane Kitty tabs.
- **Redesigned Add/Edit Server Bottom Sheet**: Moved the Settings server add/edit form into a bottom sheet featuring a collapsible desktop setup guide with copyable commands and a toggle button to reveal manual server input fields.

#### Desktop Daemon (`kitty-bridge`)
- Bumped server version to `0.11.0`.

### Changed

#### Mobile App (`mobile/`)
- **Compact Home & Terminal Headers**: Displayed only the active connection host in monospace (without `http://`) in the Home header, combined the search bar and filter button into a single compact row, replaced the `5s` refresh button with an aligned 5-segment progress pill beside the `LAN`/`REMOTE` route badge, and simplified the Terminal header by removing the LAN badge and moving the status pill after the title.

### Fixed

#### Mobile App (`mobile/`)
- Made the pending image preview truly floating above the prompt composer and ensured pending images are sent together with accompanying text.

## [0.10.0] - 2026-12-10

### Added

#### Desktop Daemon (`kitty-bridge`)
- **Image Upload & Kitty Path Injection (`POST /api/window/image`)**: Authenticated endpoint accepting up to 20MB JSON payloads (`{socket, id, data_base64, mime_type?, caption?, submit?}`), decoding standard base64 or `data:image/...;base64,` URIs, saving images with `0600` permissions into `<tmp>/kitty-mobile-uploads/` (with automatic 24-hour pruning), injecting the saved path (and optional caption) into the target Kitty window via `send-text` (with optional `submit`), and returning `{ok: true, path, bytes}`, plus server version bump to `0.10.0`.

#### Mobile App (`mobile/`)
- **Clipboard Image Thumbnail Preview & Gallery Image Send**: Paste or attach screenshots/images directly from the system clipboard (with live thumbnail preview) or device photo gallery in the terminal prompt composer, with optional caption text, uploading via `POST /api/window/image` so AI coding CLIs (Codex, agy CLI, Claude Code) receive the local desktop file path immediately.

## [0.9.0] - 2026-12-10

### Added

#### Desktop Daemon (`kitty-bridge`)
- **App-Wide Kitty Theme Endpoint (`GET /api/theme`) & Extended Color Parsing**: Authenticated endpoint that discovers live Kitty instances, selects the focused/active window (falling back to the first open window), and returns its live theme colors (`{colors, socket, window_id}`, or `{colors: null}` when no window is open) via `get-colors`. Extended `ParseKittyColors` to also extract `active_tab_background`, `active_tab_foreground`, and `active_border_color`, plus server version bump to `0.9.0`.

#### Mobile App (`mobile/`)
- **App-Wide Dynamic Kitty Theme Sync**: Automatically derives a complete dark or light UI palette (`bg`, `surface`, `surfaceElevated`, `border`, `text`, `textMuted`, `accent`, contrast-checked `accentText`, `success`, `warning`, `danger`, and adaptive light/dark `StatusBar`) from desktop Kitty colors via `GET /api/theme` (and live terminal color updates) across Sessions, Terminal, Settings, `ShortcutBar`, and `PromptInputBar`, with local color caching for instant, zero-flash startup.
- **Settings Theme Sync Toggle & Live Swatch Preview**: Added an **App 主题色跟随 Kitty** toggle (ON by default) in Settings alongside a live color swatch preview of the active synced Kitty palette.

## [0.8.0] - 2026-12-10

### Added

#### Desktop Daemon (`kitty-bridge`)
- **Kitty Tab Control Endpoints (`POST /api/tab/focus`, `POST /api/tab/close`)**: Authenticated endpoints accepting `{socket, id}` to focus or close an allowlisted Kitty tab via Kitty's native `focus-tab` and `close-tab` remote-control RPCs (`match: "id:<tabID>"`), plus server version bump to `0.8.0`.

#### Mobile App (`mobile/`)
- **Default Tabbed Home Layout (OS Window Tabs)**: New default Home layout (`tabs`) presenting a horizontal scrollable top tab bar with one tab per Kitty OS Window (with tab/window count badge, running indicator, and quick `+` launch action) and displaying all Kitty Tabs of the active OS Window inside the tab content. The previous instance-grouped layout (`classic`) is preserved and switchable anytime in Settings.
- **List & Grid (2-Column Tile) Display Modes**: Toggle between full-width `List` cards and a compact 2-column `Grid` tile layout (showing status dot, process badge, title, live monospaced `preview_line`, shortened CWD, and pin star) directly from the Home header or Settings, persisted across sessions and supported in both Tabbed and Classic layouts.
- **Kitty Tab Control API Helpers**: Added `focusTab` (`POST /api/tab/focus`) and `closeTab` (`POST /api/tab/close`) client helpers alongside persistent Home layout and display mode preferences.

## [0.7.0] - 2026-12-09

### Added

#### Desktop Daemon (`kitty-bridge`)
- **Built-in Desktop Autostart Service CLI (`-install-service`, `-uninstall-service`, `-service-status`)**: One-command background service management for Linux (`systemd --user`, writing `~/.config/kitty-mobile/env` with automatic `KITTY_BRIDGE_TUNNEL=1` when `~/.cloudflared/config.yml` exists and `~/.config/systemd/user/kitty-bridge.service` pointing to the resolved binary) and macOS (`launchd` via `~/Library/LaunchAgents/com.kitty-mobile.bridge.plist`), plus live service status inspection and clean uninstall.
- **Multi-Window Broadcast Endpoint (`POST /api/windows/broadcast`)**: Authenticated endpoint accepting `{targets: [{socket, id}], text?, keys?, submit?, bracketed_paste?}` that validates each target against the socket allowlist, dispatches concurrently, and returns per-target results (`{ok: true, results: [{socket, id, ok, error?}]}`).
- **Split-Pane Launch Support (`POST /api/window/launch`)**: Added optional `location` (`"hsplit"` | `"vsplit"`) parameter forwarded to Kitty's native `launch` remote-control RPC while preserving backwards compatibility.

#### Mobile App (`mobile/`)
- **Multi-Select & Broadcast Command Mode on Sessions List**: Added a header select-mode toggle (`checkbox-outline` / `checkmark-done`) to select multiple Kitty sessions and broadcast text commands or `Ctrl+C` concurrently via `POST /api/windows/broadcast` from a bottom Broadcast bar (with `All` / `Clear` controls, summary notice, and Android Back button exit support).
- **Split-Pane Launch Options (`Split H` / `Split V`)**: Added `Split H` (`location: "hsplit"`) and `Split V` (`location: "vsplit"`) alongside `Tab` and `Window` in the Custom Launch modal.
- **Raw Key Mode (`RAW` / `CHAT`) in `PromptInputBar`**: Added a compact `RAW` toggle chip that switches from the multiline prompt composer (`CHAT` mode) to live single-line keystroke streaming (immediately forwarding typed characters, Backspace, and Enter without cluttering command history) for `vim`, `fzf`, `lazygit`, and interactive TUIs.
- **Edge-to-Edge Kitty Sync Background Harmonization**: Applies the synced Kitty `background` color (including OLED `#000000` or custom themes) to the `TerminalScreen` root container when `Kitty Sync` is active for a seamless edge-to-edge appearance.

## [0.6.1] - 2026-12-09

### Added

#### Desktop Daemon (`kitty-bridge`)
- **Live Kitty Color Palette Endpoint (`GET /api/window/colors`)**: Authenticated endpoint querying Kitty's native `get-colors` remote-control RPC to return the active window's live foreground, background, cursor, selection, and 16-color ANSI palette.

#### Mobile App (`mobile/`)
- **`Kitty Sync` Default Terminal Theme**: Added `Kitty Sync` as the default `xterm.js` color theme, automatically fetching and applying the desktop Kitty window's live color palette via `GET /api/window/colors` alongside the built-in themes (`GitHub Dark`, `Catppuccin Mocha`, `Tokyo Night`, `Solarized Dark`).

## [0.6.0] - 2026-12-09

### Added

#### Desktop Daemon (`kitty-bridge`)
- **Smart `-tunnel` Auto-Detection & Quick Tunnel 429 Proxy-Bypass Retry**: When `-tunnel` is enabled without `-tunnel-name`, `kitty-bridge` automatically inspects `~/.cloudflared/config.yml` (`tunnel:` and the first `ingress:` `hostname:`) and launches the configured Named Tunnel with `https://<hostname>` as the default public URL. When falling back to a Cloudflare Quick Tunnel (`trycloudflare.com`), if `cloudflared` fails with HTTP `429` while proxy environment variables (`HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, etc.) are set, `kitty-bridge` automatically retries once with proxy variables stripped.
- **Session Transcript Export (`GET /api/window/export`)**: Authenticated endpoint accepting `socket`, `id`, and optional `format=md|txt` (default `md`) to export the full ANSI-stripped window scrollback (`extent=all`) as downloadable Markdown (including title, `cwd`, timestamp, and fenced code block) or plain text (`Content-Disposition: attachment; filename="kitty-window-<id>.<ext>"`).
- **Systemd `EnvironmentFile` Support**: Updated `packaging/systemd/kitty-bridge.service` with `EnvironmentFile=-%h/.config/kitty-mobile/env` so users can configure `KITTY_BRIDGE_TUNNEL=1`, `KITTY_BRIDGE_TUNNEL_NAME`, and `KITTY_BRIDGE_PUBLIC_URL` for background autostart without editing unit files.

#### Mobile App (`mobile/`)
- **Landscape Orientation Support & Adaptive Compact Header**: Enabled portrait and landscape rotation (`orientation: "default"` in `app.json`) for wider terminal viewing, paired with a landscape-aware `TerminalScreen` header that trims vertical padding and hides the subtitle line to maximize terminal viewport height.
- **Keep Screen Awake Toggle (`expo-keep-awake`)**: Added a persistent header toggle in `TerminalScreen` to keep the device display awake while monitoring long-running Codex, agy CLI, or Claude Code sessions.
- **In-Terminal Desktop Scrollback Controls**: Added a toggleable compact scroll bar in `TerminalScreen` with haptic `Top`, `PgUp`, `PgDn`, and `Bottom` buttons calling `POST /api/window/scroll` to navigate desktop Kitty scrollback directly.
- **Full Session Scrollback Load & Search/Share in Plain-Text Reader**: Added a `Full Log` button in `PlainTextReader` that fetches the complete window scrollback (`GET /api/window/plain?extent=all`) so you can search, filter, and share the entire session transcript.
- **Real-Time Connection Latency on Route Badge**: Measures `/api/health` probe round-trip time during endpoint resolution and displays live latency (`LAN 12ms` / `REMOTE 84ms`) on the Sessions header route badge.

## [0.5.0] - 2026-12-09

### Added

#### Desktop Daemon (`kitty-bridge`)
- **Built-in Cloudflare Tunnel Integration (`-tunnel` & `-tunnel-name`)**: Launch a Quick Tunnel (`kitty-bridge -tunnel`, env `KITTY_BRIDGE_TUNNEL`) or Named Tunnel (`kitty-bridge -tunnel-name <name>`, env `KITTY_BRIDGE_TUNNEL_NAME`) directly from `kitty-bridge` with automatic `cloudflared` discovery (`PATH` and `~/.local/bin/cloudflared`) and clean SIGINT/SIGTERM lifecycle management. When `-tunnel` is enabled without an explicit `-addr`, `kitty-bridge` listens on `0.0.0.0:8787` so LAN and Cloudflare Tunnel work simultaneously.
- **Dual-URL Pairing QR Codes (`url` + `local_url` + `token`)**: Startup pairing QR payloads now embed both the public/tunnel URL (`url`) and the local LAN URL (`local_url`) alongside `token`, enabling zero-config hybrid LAN/Remote onboarding in a single scan.

#### Mobile App (`mobile/`)
- **Automatic LAN ↔ Remote Failover & Smart Endpoint Switching**: Profiles store both `localUrl` and `remoteUrl` (auto-populated from v0.5.0 dual-URL QR codes and editable in Settings). On app start, profile switch, pull-to-refresh, and WebSocket reconnect, the app probes the LAN `/api/health` endpoint with a 650ms timeout and instantaneously falls back to the Cloudflare Tunnel URL when on 4G/5G.
- **`LAN` / `REMOTE` Header Route Badge**: Displays a live `LAN` (green) or `REMOTE` (blue) badge in the Sessions and Terminal headers so you always know which transport path is active.

#### Installation & Docs
- **One-Command Desktop + Tunnel Installer (`scripts/install.sh --with-cloudflared`)**: Added `--with-cloudflared` (and `KITTY_MOBILE_WITH_CLOUDFLARED=1`) to download and install the official `cloudflared` binary into `INSTALL_DIR` for `linux/amd64`, `linux/arm64`, `darwin/amd64`, and `darwin/arm64` (skipping if already installed).

## [0.4.0] - 2026-12-09

### Added

#### Desktop Daemon (`kitty-bridge`)
- **Window Scrolling (`POST /api/window/scroll`)**: Authenticated endpoint accepting `{socket, id, amount}` (`"page_up"`, `"page_down"`, `"home"`, `"end"`, or an integer line delta) via Kitty's native `scroll-window` remote-control RPC, plus server version bump to `0.4.0`.
- **Plain-Text Window Retrieval (`GET /api/window/plain`)**: Authenticated endpoint accepting `socket`, `id`, and optional `extent=screen|all` to fetch ANSI-stripped terminal text (`{text, lines, cols, rows, title, cwd}`) for fast plain-text search and copying.

#### Mobile App (`mobile/`)
- **Pinned / Favorite Sessions**: Pin favorite Kitty windows from session cards with persistent storage, top-of-list sorting, and a `Pinned` filter chip alongside `All` / `AI` / `Running`.
- **Background Agent Completion Alerts on Sessions List**: Tracks `running` → `idle` status transitions across auto-refreshes and triggers a haptic notification plus a tappable top toast banner to open the completed session directly.
- **Contextual AI Approval Quick-Action Bar**: Detects interactive AI CLI confirmation prompts in the Terminal screen and shows a dismissible 1-tap haptic action strip (`Yes`, `No`, `Enter`, `Esc`) above the shortcut bar.
- **AI CLI Slash-Command Quick-Picker**: Compact `/` button in `PromptInputBar` toggling a horizontal strip of common AI CLI slash commands (`/compact`, `/status`, `/diff`, `/clear`, `/help`, `/model`, `/plan`).
- **In-Reader Plain-Text Search & Line Filter**: Search input in `PlainTextReader` with case-insensitive matching, live match counter, clear button, and line-filter toggle for quickly scanning long outputs and error traces.
- **Persistent Terminal Font Size & Quick Size Presets**: Persists terminal font size across sessions and adds a tappable size badge between `A-` and `A+` to cycle quick presets (`8` / `10` / `12` / `14`).
- **Android Hardware Back Button & Gesture Navigation**: Full `BackHandler` support across all screens and modals (dismissing open modals, pickers, and active filters first) with double-back to exit on the Sessions screen.

### Fixed
- **WebView Regex Escape Hotfix**: Fixed regex escaping in the bundled `xterm.js` WebView script so terminal output renders reliably without syntax errors.

## [0.3.0] - 2026-12-09

### Added

#### Desktop Daemon (`kitty-bridge`)
- **Clear Terminal Screen (`POST /api/window/clear`)**: Authenticated endpoint accepting `{socket, id}` to cleanly clear/redraw a Kitty window via `ctrl+l`, plus server version bump to `0.3.0`.
- **Live Output Preview Snippets (`GET /api/sessions`)**: Added per-window `preview_line` field returning the latest non-empty output line for at-a-glance session previews.

#### Mobile App (`mobile/`)
- **Custom Kitty Mobile App Icon & Adaptive Icon Assets**: Branded app icon and Android adaptive icon assets for Kitty Mobile.
- **Live Last-Line Output Previews & 5s Auto-Refresh**: Sessions list cards now show each window's latest output snippet (`preview_line`) and automatically refresh every 5 seconds.
- **In-Terminal Quick Session Switcher**: Modal sheet to jump between open Kitty windows directly from the terminal screen without returning to the Sessions list.
- **Terminal Color Theme Switcher**: Built-in `xterm.js` themes (`GitHub Dark`, `Catppuccin Mocha`, `Tokyo Night`, `Solarized Dark`) switchable from the terminal view.
- **Expandable 2nd-Row Power Shortcut Bar**: Expandable quick-key row adding `Shift+Tab`, `Ctrl+L/A/E/R/Z`, `PgUp/PgDn`, and `Home/End` shortcuts.
- **Server Diagnostics Card in Settings**: Live daemon diagnostics card powered by `GET /api/metrics` displaying server version, uptime, active WebSocket clients, and discovered Kitty sockets.

## [0.2.0] - 2026-12-09

### Added

#### Desktop Daemon (`kitty-bridge`)
- **Rename Window Title (`POST /api/window/title`)**: Authenticated endpoint accepting `{socket, id, title}` to rename any allowlisted Kitty window via Kitty's native `set-window-title` remote-control RPC.
- **Server Metrics (`GET /api/metrics`)**: Authenticated observability endpoint returning `{version, uptime_sec, active_ws_clients, discovered_sockets, timestamp}` with atomic active WebSocket client tracking.
- **Enhanced Sessions Metadata (`GET /api/sessions`)**: Added top-level `server_version` and `active_ws_clients` fields while preserving 100% backwards compatibility with the existing `instances` schema.

#### Mobile App (`mobile/`)
- **Multi-Server Profiles & Quick Switcher**: Manage multiple `kitty-bridge` hosts in Settings (with QR scan support) and switch active servers directly from the Sessions header, with automatic migration from v0.1.0 single-server credentials.
- **Session Search & Filter Chips**: Search open sessions by window title, working directory, or process name, and filter with `All` / `AI` / `Running` chips.
- **Close Window & Focus on Desktop**: Quick session card actions to focus a Kitty window on your desktop (`POST /api/window/focus`) or close a window (`POST /api/window/close` with confirmation).
- **Rename Kitty Window Title**: Rename window titles directly from session cards or by tapping the title in the terminal header (`POST /api/window/title`).
- **Custom Launch Dialog**: Tapping `+` on a Kitty instance opens a modal to launch a new `tab` or `window` with an optional custom title and working directory (`cwd`).
- **Quick AI Coding Prompt Templates / Macros**: Modal sheet with built-in AI coding prompts (`continue`, `run tests and fix failures`, `check git status & diff`, `summarize your changes`, `fix lint and type errors`) plus persistent custom templates.
- **Persistent Command History Recall**: Modal sheet storing up to 40 deduplicated recent commands/prompts with one-tap resend and clear controls.
- **Plain-Text ANSI-Stripped Reader & Share/Copy Mode**: Toggleable reader view that strips ANSI escape sequences into selectable monospaced text with one-tap share/copy.
- **Agent Completion Alert**: Detects `running` -> `idle` transitions while connected and triggers a haptic notification plus a dismissible completion banner.

## [0.1.0] - 2026-12-09

### Added

#### Desktop Daemon (`kitty-bridge`)
- Single-binary Go daemon connecting directly to local Kitty Unix Domain Sockets (`/tmp/kitty-*`) via Kitty's DCS remote control protocol (zero subprocess fork overhead).
- REST API for health checks (`GET /api/health`), session discovery (`GET /api/sessions`), screen text retrieval (`GET /api/window/text`), text/key injection (`POST /api/window/text`, `POST /api/window/key`), window focus (`POST /api/window/focus`), and window lifecycle (`POST /api/window/launch`, `POST /api/window/close`).
- Real-time WebSocket terminal streaming (`GET /ws/window`) with SHA-256 frame deduplication and 25-second ping/pong keepalive for mobile networks and Cloudflare Tunnel stability.
- Constant-time Bearer token authentication (header and WebSocket query parameter) with automatic persistent token generation (`~/.config/kitty-mobile/token`, `0600` permissions) and socket path allowlist validation.
- Startup pairing QR code printed directly to the terminal for instant mobile onboarding.
- CLI flags for version inspection (`-version`) and token management (`-print-token`, `-rotate-token`), plus `-addr`, `-token`, `-socket-glob`, `-public-url`, and `-qr`.
- Comprehensive unit test suite covering Kitty DCS framing/unframing, fake Unix socket RPCs, auth middleware, socket allowlist enforcement, REST endpoints, and WebSocket streaming.

#### Mobile App (`mobile/`)
- Expo (React Native + TypeScript) client for Android and iOS with EAS build profiles (`development`, `preview` APK, `production`).
- Offline-bundled `xterm.js` WebView renderer with flicker-free DEC 2026 synchronized output support for full ANSI colors and TUI apps (Codex, agy CLI, Claude Code, Neovim, etc.).
- Native multiline prompt composer and quick-action bar (`Enter`, `Esc`, `Tab`, `↑`, `↓`, `Ctrl+C`, `y`, `n`) tailored for AI coding workflows.
- Session browser with per-instance new tab launch (`+`), live connection status pills (`LIVE` / `IDLE` / `OFFLINE`), and manual reconnect controls.
- QR code scanner with `expo-secure-store` credential persistence.

#### Installation & CI/CD
- One-line POSIX `sh` installer (`scripts/install.sh`) and uninstaller (`scripts/uninstall.sh`) with OS/arch detection, SHA-256 release verification, automatic source-build fallback, optional Kitty configuration (`--configure-kitty`), and optional `systemd --user` / `launchd` service setup (`--service`).
- GitHub Actions CI workflow (`.github/workflows/ci.yml`) and multi-platform release workflow (`.github/workflows/release.yml`) for `linux/amd64`, `linux/arm64`, `darwin/amd64`, and `darwin/arm64`.
