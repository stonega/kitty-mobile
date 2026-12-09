# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
