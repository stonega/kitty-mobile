#!/bin/sh
# kitty-mobile desktop installer (POSIX sh)
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --setup
#   curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --lan
#   curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --tailscale
#   curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --tunnel

set -eu

REPO="${KITTY_MOBILE_REPO:-stonega/kitty-mobile}"
VERSION="${KITTY_MOBILE_VERSION:-latest}"
INSTALL_DIR="${INSTALL_DIR:-$HOME/.local/bin}"
SOURCE_DIR="${KITTY_MOBILE_SOURCE_DIR:-}"
KITTY_CONF="${KITTY_CONF:-${KITTY_CONFIG_DIRECTORY:-${XDG_CONFIG_HOME:-$HOME/.config}/kitty}/kitty.conf}"

FROM_SOURCE=0
START_MODE=""
KITTY_READY=1
CONFIGURE_KITTY=0
INSTALL_SERVICE=0
VERIFY_CHECKSUM=1
WITH_CLOUDFLARED="${KITTY_MOBILE_WITH_CLOUDFLARED:-0}"
case "$WITH_CLOUDFLARED" in
  1|true|TRUE|yes|YES) WITH_CLOUDFLARED=1 ;;
  *) WITH_CLOUDFLARED=0 ;;
esac
TMP_DIR=""
SCRIPT_DIR=""

if [ -n "${0:-}" ] && [ -f "$0" ]; then
  SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
fi

log() {
  printf '[kitty-mobile] %s\n' "$*"
}

warn() {
  printf '[kitty-mobile] WARNING: %s\n' "$*" >&2
}

die() {
  printf '[kitty-mobile] ERROR: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage: install.sh [options]

Quick start (choose one, foreground pairing requires a terminal):
  --setup              Install cloudflared and run kitty-bridge setup to review Kitty settings and pair
                       LAN and temporary remote access need no account or domain
  --lan                Configure Kitty and start on all interfaces (trusted LAN, port 8787)
  --tailscale          Configure Kitty and start private HTTPS pairing with Tailscale Serve
                       Connect the computer and phone to the same tailnet first
  --tunnel             Also install cloudflared and start a public Quick Tunnel + LAN
                       Existing Cloudflare configs require manual review before startup

Without a quick start flag the installer never starts a foreground bridge.

Options:
  --install-dir DIR    Install binary into DIR (default: $HOME/.local/bin or $INSTALL_DIR)
  --version TAG        Release tag to install, e.g. v0.5.0 (default: latest or $KITTY_MOBILE_VERSION)
  --repo OWNER/REPO    GitHub repository (default: stonega/kitty-mobile or $KITTY_MOBILE_REPO)
  --from-source        Build kitty-bridge from source instead of downloading a release
  --source-dir DIR     Local repo root or server/ directory for source build ($KITTY_MOBILE_SOURCE_DIR)
  --with-cloudflared   Download and install cloudflared into INSTALL_DIR for built-in tunnel support
  --configure-kitty    Safely append allow_remote_control and listen_on to kitty.conf (with backup)
  --service            Install and enable user background service (systemd on Linux, launchd on macOS)
  --no-verify          Skip SHA256 checksum verification for downloaded release tarballs
  -h, --help           Show this help message

Environment variables:
  KITTY_MOBILE_REPO              GitHub repository (default: stonega/kitty-mobile)
  KITTY_MOBILE_VERSION           Release version tag or "latest" (default: latest)
  KITTY_MOBILE_SOURCE_DIR        Local source directory (implies --from-source)
  KITTY_MOBILE_WITH_CLOUDFLARED  Set to 1 to also install cloudflared (default: 0)
  INSTALL_DIR                    Target binary directory (default: $HOME/.local/bin)
  KITTY_CONF                     Path to kitty.conf (respects KITTY_CONFIG_DIRECTORY and XDG_CONFIG_HOME)
EOF
}

cleanup() {
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT INT TERM

while [ "$#" -gt 0 ]; do
  case "$1" in
    --setup|--lan|--tailscale|--tunnel)
      [ -z "$START_MODE" ] || die "Choose one quick start mode: --setup, --lan, --tailscale or --tunnel."
      START_MODE="${1#--}"
      CONFIGURE_KITTY=1
      if [ "$START_MODE" = tunnel ] || [ "$START_MODE" = setup ]; then
        WITH_CLOUDFLARED=1
      fi
      shift
      ;;
    --install-dir)
      [ "$#" -ge 2 ] || die "--install-dir requires a value"
      INSTALL_DIR="$2"
      shift 2
      ;;
    --install-dir=*)
      INSTALL_DIR="${1#*=}"
      shift
      ;;
    --version)
      [ "$#" -ge 2 ] || die "--version requires a value"
      VERSION="$2"
      shift 2
      ;;
    --version=*)
      VERSION="${1#*=}"
      shift
      ;;
    --repo)
      [ "$#" -ge 2 ] || die "--repo requires a value"
      REPO="$2"
      shift 2
      ;;
    --repo=*)
      REPO="${1#*=}"
      shift
      ;;
    --from-source)
      FROM_SOURCE=1
      shift
      ;;
    --source-dir)
      [ "$#" -ge 2 ] || die "--source-dir requires a value"
      SOURCE_DIR="$2"
      FROM_SOURCE=1
      shift 2
      ;;
    --source-dir=*)
      SOURCE_DIR="${1#*=}"
      FROM_SOURCE=1
      shift
      ;;
    --with-cloudflared)
      WITH_CLOUDFLARED=1
      shift
      ;;
    --configure-kitty)
      CONFIGURE_KITTY=1
      shift
      ;;
    --service)
      INSTALL_SERVICE=1
      shift
      ;;
    --no-verify)
      VERIFY_CHECKSUM=0
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "Unknown option: $1 (use --help for usage)"
      ;;
  esac
done

if [ -n "$START_MODE" ] && [ "$INSTALL_SERVICE" -eq 1 ]; then
  die "Use a quick start mode for foreground pairing. Install --service separately after pairing."
fi

if [ "$START_MODE" = tailscale ]; then
  WITH_CLOUDFLARED=0
  if ! command -v tailscale >/dev/null 2>&1 && [ ! -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]; then
    die "Install Tailscale on both devices (https://tailscale.com/download), connect to the same tailnet, then retry --tailscale."
  fi
fi

if [ -n "$SOURCE_DIR" ]; then
  FROM_SOURCE=1
fi

detect_platform() {
  UNAME_S="$(uname -s)"
  UNAME_M="$(uname -m)"

  case "$UNAME_S" in
    Linux)  OS="linux" ;;
    Darwin) OS="darwin" ;;
    *)      die "Unsupported OS: $UNAME_S (supported: Linux, Darwin)" ;;
  esac

  case "$UNAME_M" in
    x86_64|amd64)  ARCH="amd64" ;;
    aarch64|arm64) ARCH="arm64" ;;
    *)             die "Unsupported architecture: $UNAME_M (supported: amd64, arm64)" ;;
  esac
}

http_get() {
  URL="$1"
  OUT="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -o "$OUT" "$URL"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$OUT" "$URL"
  else
    return 127
  fi
}

http_get_stdout() {
  URL="$1"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$URL"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO- "$URL"
  else
    return 127
  fi
}

sha256_file() {
  FILE="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$FILE" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$FILE" | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$FILE" | awk '{print $NF}'
  else
    return 1
  fi
}

resolve_latest_tag() {
  API_URL="https://api.github.com/repos/${REPO}/releases/latest"
  JSON="$(http_get_stdout "$API_URL" 2>/dev/null)" || return 1
  TAG="$(printf '%s\n' "$JSON" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  [ -n "$TAG" ] || return 1
  printf '%s' "$TAG"
}

download_release() {
  TAG="$VERSION"
  if [ "$TAG" = "latest" ]; then
    log "Resolving latest release for ${REPO}..."
    TAG="$(resolve_latest_tag)" || return 1
  fi

  ARCHIVE="kitty-bridge_${TAG}_${OS}_${ARCH}.tar.gz"
  BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
  ARCHIVE_PATH="${TMP_DIR}/${ARCHIVE}"
  CHECKSUMS_PATH="${TMP_DIR}/checksums.txt"

  log "Downloading ${ARCHIVE} from ${REPO} (${TAG})..."
  http_get "${BASE_URL}/${ARCHIVE}" "$ARCHIVE_PATH" || return 1

  if [ "$VERIFY_CHECKSUM" -eq 1 ]; then
    if http_get "${BASE_URL}/checksums.txt" "$CHECKSUMS_PATH" 2>/dev/null; then
      EXPECTED="$(awk -v file="$ARCHIVE" '$2 == file || $2 == "*" file {print $1; exit}' "$CHECKSUMS_PATH")"
      if [ -n "$EXPECTED" ]; then
        if ACTUAL="$(sha256_file "$ARCHIVE_PATH")"; then
          if [ "$ACTUAL" != "$EXPECTED" ]; then
            die "SHA256 mismatch for ${ARCHIVE}: expected ${EXPECTED}, got ${ACTUAL}"
          fi
          log "SHA256 checksum verified."
        else
          warn "No sha256sum/shasum/openssl found; skipping checksum verification."
        fi
      else
        warn "checksums.txt did not contain an entry for ${ARCHIVE}; skipping verification."
      fi
    else
      warn "checksums.txt not available for ${TAG}; skipping checksum verification."
    fi
  fi

  EXTRACT_DIR="${TMP_DIR}/extract"
  mkdir -p "$EXTRACT_DIR"
  tar -xzf "$ARCHIVE_PATH" -C "$EXTRACT_DIR" || return 1

  if [ -f "${EXTRACT_DIR}/kitty-bridge" ]; then
    BUILT_BIN="${EXTRACT_DIR}/kitty-bridge"
    return 0
  fi

  FOUND_BIN="$(find "$EXTRACT_DIR" -type f -name kitty-bridge | head -n 1)"
  if [ -n "$FOUND_BIN" ] && [ -f "$FOUND_BIN" ]; then
    BUILT_BIN="$FOUND_BIN"
    return 0
  fi

  return 1
}

resolve_server_dir() {
  CANDIDATE="$1"
  if [ -d "${CANDIDATE}/server/cmd/kitty-bridge" ]; then
    (CDPATH= cd -- "${CANDIDATE}/server" && pwd)
    return 0
  fi
  if [ -d "${CANDIDATE}/cmd/kitty-bridge" ] && [ -f "${CANDIDATE}/go.mod" ]; then
    (CDPATH= cd -- "${CANDIDATE}" && pwd)
    return 0
  fi
  return 1
}

build_from_source() {
  if ! command -v go >/dev/null 2>&1; then
    die "Go toolchain ('go') is required to build from source. Install Go from https://go.dev/dl/ and re-run."
  fi

  SERVER_DIR=""
  if [ -n "$SOURCE_DIR" ]; then
    SERVER_DIR="$(resolve_server_dir "$SOURCE_DIR")" || die "Invalid --source-dir: $SOURCE_DIR (expected repo root or server/ directory)"
  elif [ -d "./server/cmd/kitty-bridge" ]; then
    SERVER_DIR="$(resolve_server_dir ".")"
  elif [ -n "$SCRIPT_DIR" ] && [ -d "${SCRIPT_DIR}/../server/cmd/kitty-bridge" ]; then
    SERVER_DIR="$(resolve_server_dir "${SCRIPT_DIR}/..")"
  else
    CLONE_DIR="${TMP_DIR}/src"
    if command -v git >/dev/null 2>&1; then
      log "Cloning https://github.com/${REPO}.git..."
      if [ "$VERSION" != "latest" ]; then
        git clone --depth 1 --branch "$VERSION" "https://github.com/${REPO}.git" "$CLONE_DIR" || \
          git clone --depth 1 "https://github.com/${REPO}.git" "$CLONE_DIR" || \
          die "Failed to clone https://github.com/${REPO}.git"
      else
        git clone --depth 1 "https://github.com/${REPO}.git" "$CLONE_DIR" || \
          die "Failed to clone https://github.com/${REPO}.git"
      fi
      SERVER_DIR="$(resolve_server_dir "$CLONE_DIR")" || die "Repository does not contain server/cmd/kitty-bridge"
    else
      TAR_REF="main"
      if [ "$VERSION" != "latest" ]; then
        TAR_REF="$VERSION"
      fi
      SRC_TAR="${TMP_DIR}/source.tar.gz"
      log "Downloading source archive for ${REPO} (${TAR_REF})..."
      http_get "https://github.com/${REPO}/archive/${TAR_REF}.tar.gz" "$SRC_TAR" || \
        die "Failed to download source archive and git is not installed."
      mkdir -p "$CLONE_DIR"
      tar -xzf "$SRC_TAR" -C "$CLONE_DIR"
      TOP_DIR="$(find "$CLONE_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
      [ -n "$TOP_DIR" ] || die "Failed to unpack source archive"
      SERVER_DIR="$(resolve_server_dir "$TOP_DIR")" || die "Source archive does not contain server/cmd/kitty-bridge"
    fi
  fi

  BUILD_VERSION="$VERSION"
  if [ "$BUILD_VERSION" = "latest" ]; then
    BUILD_VERSION="$(cd "$SERVER_DIR" && git describe --tags --always 2>/dev/null || echo dev)"
  fi

  BUILT_BIN="${TMP_DIR}/kitty-bridge"
  log "Building kitty-bridge (${BUILD_VERSION}) from source in ${SERVER_DIR}..."
  (
    cd "$SERVER_DIR"
    CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=${BUILD_VERSION}" -o "$BUILT_BIN" ./cmd/kitty-bridge
  )
}

check_path() {
  case ":${PATH:-}:" in
    *":${INSTALL_DIR}:"*)
      return 0
      ;;
    *)
      printf '\n'
      warn "${INSTALL_DIR} is not in your PATH."
      printf 'Add it to your shell profile (~/.bashrc, ~/.zshrc, or ~/.profile):\n'
      printf '  export PATH="%s:$PATH"\n' "$INSTALL_DIR"
      ;;
  esac
}

check_and_configure_kitty() {
  REMOTE=""
  LISTEN=""
  if [ -f "$KITTY_CONF" ]; then
    REMOTE="$(awk '$1 == "allow_remote_control" { v=$2 } END { print v }' "$KITTY_CONF")"
    LISTEN="$(awk '$1 == "listen_on" { v=$2 } END { print v }' "$KITTY_CONF")"
  fi

  case "$REMOTE" in
    ""|yes|socket|socket-only) ;;
    *)
      warn "Kept ${KITTY_CONF} unchanged. Review 'allow_remote_control ${REMOTE}' before enabling 'allow_remote_control socket-only'."
      KITTY_READY=0
      return 0
      ;;
  esac
  case "$LISTEN" in
    ""|unix:/tmp/kitty) ;;
    *)
      warn "Kept ${KITTY_CONF} unchanged. The bridge expects 'listen_on unix:/tmp/kitty'. For a custom Unix socket, set KITTY_SOCKET_GLOB to match its path."
      KITTY_READY=0
      return 0
      ;;
  esac

  if [ -n "$REMOTE" ] && [ -n "$LISTEN" ]; then
    log "Kitty remote control is configured in ${KITTY_CONF}."
    return 0
  fi

  if [ "$CONFIGURE_KITTY" -eq 1 ]; then
    KITTY_CONF_DIR="$(dirname -- "$KITTY_CONF")"
    mkdir -p "$KITTY_CONF_DIR"
    if [ -f "$KITTY_CONF" ]; then
      BACKUP_PATH="${KITTY_CONF}.bak.$(date +%Y%m%d%H%M%S)"
      cp "$KITTY_CONF" "$BACKUP_PATH"
      log "Backed up existing kitty.conf to ${BACKUP_PATH}"
    fi
    {
      printf '\n# Added by kitty-mobile installer\n'
      if [ -z "$REMOTE" ]; then
        printf 'allow_remote_control socket-only\n'
      fi
      if [ -z "$LISTEN" ]; then
        printf 'listen_on unix:/tmp/kitty\n'
      fi
    } >> "$KITTY_CONF"
    log "Updated ${KITTY_CONF}. Open a new Kitty process for the sessions you want to share. Existing processes keep their old settings."
  else
    printf '\n'
    log "Kitty remote control configuration needed in ${KITTY_CONF}:"
    if [ -z "$REMOTE" ]; then
      printf '  allow_remote_control socket-only\n'
    fi
    if [ -z "$LISTEN" ]; then
      printf '  listen_on unix:/tmp/kitty\n'
    fi
    printf 'Re-run with --configure-kitty to append these lines automatically (with a backup),\n'
    printf 'then restart Kitty.\n'
  fi
}

find_packaging_file() {
  REL_PATH="$1"
  if [ -n "$SOURCE_DIR" ] && [ -f "${SOURCE_DIR}/${REL_PATH}" ]; then
    printf '%s' "${SOURCE_DIR}/${REL_PATH}"
    return 0
  fi
  if [ -f "./${REL_PATH}" ]; then
    printf '%s' "./${REL_PATH}"
    return 0
  fi
  if [ -n "$SCRIPT_DIR" ] && [ -f "${SCRIPT_DIR}/../${REL_PATH}" ]; then
    printf '%s' "${SCRIPT_DIR}/../${REL_PATH}"
    return 0
  fi
  return 1
}

fetch_packaging_file() {
  REL_PATH="$1"
  DEST="$2"
  LOCAL_FILE="$(find_packaging_file "$REL_PATH" 2>/dev/null || true)"
  if [ -n "$LOCAL_FILE" ] && [ -f "$LOCAL_FILE" ]; then
    cp "$LOCAL_FILE" "$DEST"
    return 0
  fi
  RAW_REF="main"
  if [ "$VERSION" != "latest" ]; then
    RAW_REF="$VERSION"
  fi
  http_get "https://raw.githubusercontent.com/${REPO}/${RAW_REF}/${REL_PATH}" "$DEST" 2>/dev/null
}

escape_sed_repl() {
  printf '%s' "$1" | sed 's/[&|\\]/\\&/g'
}

install_service() {
  BIN_PATH="$1"
  ESCAPED_BIN="$(escape_sed_repl "$BIN_PATH")"
  ESCAPED_HOME="$(escape_sed_repl "$HOME")"

  if [ "$OS" = "linux" ]; then
    UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
    UNIT_PATH="${UNIT_DIR}/kitty-bridge.service"
    UNIT_TEMPLATE="${TMP_DIR}/kitty-bridge.service"
    mkdir -p "$UNIT_DIR"

    if ! fetch_packaging_file "packaging/systemd/kitty-bridge.service" "$UNIT_TEMPLATE"; then
      cat > "$UNIT_TEMPLATE" <<'EOF'
[Unit]
Description=Kitty Mobile Bridge Daemon
Documentation=https://github.com/stonega/kitty-mobile
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=-%h/.config/kitty-mobile/env
ExecStart=%h/.local/bin/kitty-bridge -qr=false
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
EOF
    fi

    sed "s|%h/.local/bin/kitty-bridge|${ESCAPED_BIN}|g" "$UNIT_TEMPLATE" > "$UNIT_PATH"
    log "Installed systemd user unit: ${UNIT_PATH}"

    if command -v systemctl >/dev/null 2>&1; then
      if systemctl --user daemon-reload >/dev/null 2>&1 && systemctl --user enable --now kitty-bridge.service >/dev/null 2>&1; then
        log "Enabled and started kitty-bridge.service (check with: systemctl --user status kitty-bridge.service)"
      else
        warn "Could not connect to systemd user bus. Enable manually in a login session:"
        printf '  systemctl --user daemon-reload && systemctl --user enable --now kitty-bridge.service\n'
      fi
    else
      warn "systemctl not found; unit written to ${UNIT_PATH} but not enabled."
    fi
  elif [ "$OS" = "darwin" ]; then
    PLIST_DIR="${HOME}/Library/LaunchAgents"
    PLIST_PATH="${PLIST_DIR}/com.kitty-mobile.bridge.plist"
    PLIST_TEMPLATE="${TMP_DIR}/com.kitty-mobile.bridge.plist"
    mkdir -p "$PLIST_DIR" "${HOME}/Library/Logs"

    if ! fetch_packaging_file "packaging/launchd/com.kitty-mobile.bridge.plist" "$PLIST_TEMPLATE"; then
      cat > "$PLIST_TEMPLATE" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.kitty-mobile.bridge</string>
  <key>ProgramArguments</key>
  <array>
    <string>__KITTY_BRIDGE_BIN__</string>
    <string>-qr=false</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>__HOME__/Library/Logs/kitty-bridge.log</string>
  <key>StandardErrorPath</key>
  <string>__HOME__/Library/Logs/kitty-bridge.err.log</string>
</dict>
</plist>
EOF
    fi

    sed -e "s|__KITTY_BRIDGE_BIN__|${ESCAPED_BIN}|g" \
        -e "s|__HOME__|${ESCAPED_HOME}|g" \
        "$PLIST_TEMPLATE" > "$PLIST_PATH"
    log "Installed launchd user agent: ${PLIST_PATH}"

    if command -v launchctl >/dev/null 2>&1; then
      UID_NUM="$(id -u)"
      launchctl bootout "gui/${UID_NUM}" "$PLIST_PATH" >/dev/null 2>&1 || true
      if launchctl bootstrap "gui/${UID_NUM}" "$PLIST_PATH" >/dev/null 2>&1 || launchctl load -w "$PLIST_PATH" >/dev/null 2>&1; then
        log "Loaded com.kitty-mobile.bridge launchd agent."
      else
        warn "Could not load launchd agent automatically. Load it manually with:"
        printf '  launchctl bootstrap gui/%s %s\n' "$UID_NUM" "$PLIST_PATH"
      fi
    fi
  fi
}

install_cloudflared() {
  EXISTING_CF=""
  if [ -x "${INSTALL_DIR}/cloudflared" ]; then
    EXISTING_CF="${INSTALL_DIR}/cloudflared"
  elif command -v cloudflared >/dev/null 2>&1; then
    EXISTING_CF="$(command -v cloudflared)"
  fi

  if [ -n "$EXISTING_CF" ]; then
    log "cloudflared is already installed at ${EXISTING_CF}; skipping download."
    return 0
  fi

  CF_BASE_URL="https://github.com/cloudflare/cloudflared/releases/latest/download"
  CF_BIN=""

  if [ "$OS" = "linux" ]; then
    CF_ASSET="cloudflared-linux-${ARCH}"
    CF_URL="${CF_BASE_URL}/${CF_ASSET}"
    CF_DL="${TMP_DIR}/${CF_ASSET}"
    log "Downloading ${CF_ASSET} from cloudflare/cloudflared..."
    http_get "$CF_URL" "$CF_DL" || die "Failed to download cloudflared from ${CF_URL}"
    CF_BIN="$CF_DL"
  elif [ "$OS" = "darwin" ]; then
    CF_ASSET="cloudflared-darwin-${ARCH}.tgz"
    CF_URL="${CF_BASE_URL}/${CF_ASSET}"
    CF_DL="${TMP_DIR}/${CF_ASSET}"
    CF_EXTRACT="${TMP_DIR}/cloudflared-extract"
    log "Downloading ${CF_ASSET} from cloudflare/cloudflared..."
    http_get "$CF_URL" "$CF_DL" || die "Failed to download cloudflared from ${CF_URL}"
    mkdir -p "$CF_EXTRACT"
    tar -xzf "$CF_DL" -C "$CF_EXTRACT" || die "Failed to extract ${CF_ASSET}"
    if [ -f "${CF_EXTRACT}/cloudflared" ]; then
      CF_BIN="${CF_EXTRACT}/cloudflared"
    else
      CF_BIN="$(find "$CF_EXTRACT" -type f -name cloudflared | head -n 1)"
    fi
    [ -n "$CF_BIN" ] && [ -f "$CF_BIN" ] || die "cloudflared binary not found in ${CF_ASSET}"
  else
    die "Unsupported OS for cloudflared installation: ${OS}"
  fi

  mkdir -p "$INSTALL_DIR"
  CF_TARGET="${INSTALL_DIR}/cloudflared"
  cp "$CF_BIN" "${CF_TARGET}.tmp"
  chmod 0755 "${CF_TARGET}.tmp"
  mv "${CF_TARGET}.tmp" "$CF_TARGET"
  log "Installed cloudflared to ${CF_TARGET}"
}

pairing_steps() {
  if [ "$START_MODE" = setup ]; then
    export PATH="${INSTALL_DIR}:$PATH"
    log "Review Kitty settings and pair your phone in a private terminal."
    printf '  "%s" setup\n' "$TARGET_BIN"
    if [ -t 1 ] && [ -t 2 ] && [ "${TERM:-}" != dumb ] && ( : </dev/tty ) 2>/dev/null; then
      # curl | sh consumes stdin. Read keyboard events from the controlling terminal.
      cleanup
      exec "$TARGET_BIN" setup </dev/tty
    else
      log "Output is redirected or no terminal is available. Run the command above to start pairing."
    fi
    return
  fi
  set -- -addr 0.0.0.0:8787
  if [ "$START_MODE" = tailscale ]; then
    set -- -addr 127.0.0.1:8787 -tailscale
    if [ -n "${KITTY_BRIDGE_TUNNEL:-}${KITTY_BRIDGE_TUNNEL_NAME:-}${KITTY_BRIDGE_PUBLIC_URL:-}" ]; then
      set -- "$@" -tunnel=false -tunnel-name= -public-url=
    fi
    log "Keep Tailscale connected on both devices. Approve HTTPS if prompted. The Serve address is private to your tailnet."
  elif [ "$WITH_CLOUDFLARED" -eq 1 ] && [ "$START_MODE" != lan ]; then
    export PATH="${INSTALL_DIR}:$PATH"
    set -- "$@" -tunnel
    if [ -f "$HOME/.cloudflared/config.yml" ] || [ -f "$HOME/.cloudflared/config.yaml" ]; then
      warn "Found an existing Cloudflare config. Review it before starting a tunnel."
      log "The bridge reads ~/.cloudflared/config.yml for named tunnels. Check that the first ingress hostname routes to http://127.0.0.1:8787."
      log "If cloudflared already runs separately, use -public-url https://YOUR_HOST instead of -tunnel."
      log "Setup: https://github.com/${REPO}#cloudflare-tunnel"
      START_MODE=""
    else
      log "Quick Tunnel creates a public HTTPS URL without a Cloudflare login. Scan again when the URL changes."
      log "For a fixed hostname: https://github.com/${REPO}#cloudflare-tunnel"
    fi
  elif [ -n "${KITTY_BRIDGE_TUNNEL:-}${KITTY_BRIDGE_TUNNEL_NAME:-}${KITTY_BRIDGE_PUBLIC_URL:-}" ]; then
    # Also override inherited tunnel settings in the printed restart command.
    set -- "$@" -tunnel=false -tunnel-name= -public-url=
  fi
  if [ "$START_MODE" != tailscale ] && [ -n "${KITTY_BRIDGE_TAILSCALE:-}" ]; then
    set -- "$@" -tailscale=false
  fi

  if [ "$KITTY_READY" -eq 0 ]; then
    log "Resolve the Kitty settings above and open a new Kitty process before pairing."
  elif [ -n "$START_MODE" ] && { [ ! -t 1 ] || [ ! -t 2 ]; }; then
    log "Output is redirected. Run the command below in a private terminal to display the pairing QR."
  fi
  log "Start or restart the bridge with:"
  printf '  "%s" %s\n' "$TARGET_BIN" "$*"
  log "In Kitty Mobile, open Settings > Add Server > Scan kitty-bridge Pairing QR, then tap Test & Add. Keep the QR private."
  if [ -n "$START_MODE" ] && [ "$KITTY_READY" -eq 1 ] && [ -t 1 ] && [ -t 2 ]; then
    log "Starting now. Leave this terminal open. Press Ctrl+C to stop."
    cleanup
    exec "$TARGET_BIN" "$@"
  fi
}

main() {
  detect_platform
  TMP_DIR="$(mktemp -d 2>/dev/null || mktemp -d -t kitty-mobile)"
  BUILT_BIN=""

  log "Detected platform: ${OS}/${ARCH}"

  if [ "$FROM_SOURCE" -eq 1 ]; then
    build_from_source
  else
    if ! download_release; then
      warn "Prebuilt release download failed for ${REPO} (${VERSION}, ${OS}/${ARCH})."
      if command -v go >/dev/null 2>&1; then
        log "Falling back to building from source with Go..."
        build_from_source
      else
        die "Release download failed and 'go' is not installed for source fallback. Install Go or check https://github.com/${REPO}/releases."
      fi
    elif [ "$START_MODE" = tailscale ]; then
      REQUIRED_FLAG="-tailscale"
      if ! "$BUILT_BIN" -help 2>&1 | grep -q "^[[:space:]]*${REQUIRED_FLAG}\$"; then
        if [ "$VERSION" != latest ] || ! command -v go >/dev/null 2>&1; then
          die "This release lacks ${REQUIRED_FLAG}. Use --from-source with Go or a newer release."
        fi
        log "This release predates ${REQUIRED_FLAG}. Building the latest bridge from source with Go."
        build_from_source
      fi
    fi
  fi

  [ -n "$BUILT_BIN" ] && [ -f "$BUILT_BIN" ] || die "kitty-bridge binary was not produced."
  if [ "$START_MODE" = setup ] && ! "$BUILT_BIN" -help 2>&1 | grep -q '^[[:space:]]*-setup$'; then
    die "This build lacks kitty-bridge setup. Install a release that includes setup or build from updated source with --from-source."
  fi

  mkdir -p "$INSTALL_DIR"
  TARGET_BIN="${INSTALL_DIR}/kitty-bridge"
  cp "$BUILT_BIN" "${TARGET_BIN}.tmp"
  chmod 0755 "${TARGET_BIN}.tmp"
  mv "${TARGET_BIN}.tmp" "$TARGET_BIN"
  log "Installed kitty-bridge to ${TARGET_BIN}"

  if [ "$WITH_CLOUDFLARED" -eq 1 ]; then
    install_cloudflared
  fi

  check_path
  if [ "$START_MODE" != setup ]; then
    check_and_configure_kitty
  fi

  if [ "$INSTALL_SERVICE" -eq 1 ]; then
    install_service "$TARGET_BIN"
    log "The service runs without a QR code. Check its status before starting another bridge:"
    printf '  "%s" -service-status\n' "$TARGET_BIN"
  else
    pairing_steps
  fi
}

main
