# Contributing to Kitty Mobile

Thank you for your interest in contributing to Kitty Mobile! This guide covers local development setup, running tests, and submitting pull requests.

## Prerequisites

- **Go** (1.24+ / matching `server/go.mod`) for the desktop daemon (`server/`)
- **Kitty** terminal with remote control enabled (`allow_remote_control yes` and `listen_on unix:/tmp/kitty`)
- **Node.js** (22.18+ for the TypeScript tests) and **Bun** (1.x) for the Expo mobile app (`mobile/`)
- **Android SDK** (optional, only needed for local Android APK builds)

## Repository Layout

```text
kitty-mobile/
├── server/                 # Go desktop daemon (kitty-bridge)
│   ├── cmd/kitty-bridge/   # CLI entrypoint
│   └── internal/
│       ├── api/            # HTTP REST + WebSocket handlers & auth
│       └── kitty/          # Direct Unix socket Kitty DCS client
├── mobile/                 # Expo React Native TypeScript app
│   ├── src/                # Screens, components, API client, storage
│   └── scripts/            # xterm.js offline bundle generator
├── scripts/                # POSIX sh installer & uninstaller
├── packaging/              # systemd (Linux) & launchd (macOS) templates
└── .github/workflows/      # CI and multi-platform release workflows
```

## Development Setup

### 1. Desktop Daemon (`server/`)

```bash
cd server

# Run vet and race-enabled unit tests
go vet ./...
go test -race -v ./...

# Build and run locally
go build -o bin/kitty-bridge ./cmd/kitty-bridge
./bin/kitty-bridge -addr 127.0.0.1:8787
```

Cross-compilation check:

```bash
cd server
GOOS=linux GOARCH=amd64 go build ./...
GOOS=linux GOARCH=arm64 go build ./...
GOOS=darwin GOARCH=arm64 go build ./...
```

### 2. Mobile App (`mobile/`)

```bash
cd mobile

# Install dependencies
bun install

# Type-check and run the draft and terminal tests
bunx tsc --noEmit
bun run test

# Start Expo dev server (scan QR in Expo Go)
bun run start
```

If you modify `mobile/scripts/build-xterm-bundle.mjs` or upgrade `@xterm/xterm`, regenerate the offline WebView bundle:

```bash
cd mobile
bun run build:xterm
```

The install hook builds the document viewer from `mobile/scripts/preview/` into the ignored `mobile/src/lib/preview/generated/` directory. After editing the viewer scripts or CSS run `cd mobile && bun run build:preview`. Changes to `mobile/src/lib/fileLinks.ts` also require `bun run build:xterm` because the terminal embeds the path parser.

### 3. Shell Scripts (`scripts/`)

All scripts under `scripts/` must remain POSIX `sh`-compatible:

```bash
for f in scripts/*.sh; do
  sh -n "$f"
done
```

### 4. Using the Root `Makefile`

If `make` is available, you can use the convenience targets at the repository root:

```bash
make test-server
make build-server
make mobile-check
```

## Submitting Pull Requests

1. Fork the repository and create a feature branch from `main`.
2. Keep changes focused and well-tested:
   - Add or update Go unit tests in `server/internal/**` for backend changes.
   - Run `make mobile-check` from the repository root for frontend changes.
   - Ensure `sh -n scripts/*.sh` passes for installer/script changes.
3. Run the full local verification checks before opening a PR (matching `.github/workflows/ci.yml`).
4. Write a clear PR description explaining the motivation and any user-visible changes.

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
