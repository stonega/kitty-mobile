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
KITTY_CONF="${KITTY_CONF:-${KITTY_CONFIG_DIRECTORY:-${XDG_CONFIG_HOME:-$HOME/.config}/kitty}/kitty.conf}"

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

Quick start (choose one, interactive setup requires a terminal):
  --setup              Configure the bridge step by step (downloads cloudflared only if you enable Cloudflare)
                       LAN and temporary remote access need no account or domain
  --lan                Configure Kitty and start on all interfaces (trusted LAN, port 8787)
  --tailscale          Configure Kitty and start private HTTPS pairing with Tailscale Serve
                       Connect the computer and phone to the same tailnet first
  --tunnel             Also install cloudflared and start a public Quick Tunnel + LAN
                       Existing Cloudflare configs require manual review before startup

Download the prebuilt kitty-bridge binary for your platform.
Without a quick start flag the installer never starts a foreground bridge.

Options:
  --install-dir DIR    Install binary into DIR (default: $HOME/.local/bin or $INSTALL_DIR)
  --version TAG        Release tag to install, e.g. v0.16.0 (default: latest or $KITTY_MOBILE_VERSION)
  --repo OWNER/REPO    GitHub repository (default: stonega/kitty-mobile or $KITTY_MOBILE_REPO)
  --with-cloudflared   Download and install cloudflared into INSTALL_DIR for built-in tunnel support
  --configure-kitty    Back up kitty.conf, add missing settings and open a new local Kitty window
  --service            Install and enable user background service (systemd on Linux, launchd on macOS)
  --no-verify          Skip SHA256 checksum verification for downloaded release files
  -h, --help           Show this help message

Environment variables:
  KITTY_MOBILE_REPO              GitHub repository (default: stonega/kitty-mobile)
  KITTY_MOBILE_VERSION           Release version tag or "latest" (default: latest)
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
      if [ "$START_MODE" = tunnel ]; then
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
  die "Choose a quick start mode or install --service separately."
fi

if [ "$START_MODE" = tailscale ]; then
  WITH_CLOUDFLARED=0
  if ! command -v tailscale >/dev/null 2>&1 && [ ! -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]; then
    die "Install Tailscale on both devices (https://tailscale.com/download), connect to the same tailnet, then retry --tailscale."
  fi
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

download_release() {
  BASE_URL="https://github.com/${REPO}/releases"
  ASSET="kitty-bridge_${OS}_${ARCH}"
  if [ "$VERSION" = latest ]; then
    BASE_URL="${BASE_URL}/latest/download"
  else
    BASE_URL="${BASE_URL}/download/${VERSION}"
    # Releases before v0.16.0 only shipped the prebuilt binary in a tarball.
    case "$VERSION" in
      v0.[0-9].*|v0.1[0-5].*|cli-v0.14.0) ASSET="kitty-bridge_${VERSION}_${OS}_${ARCH}.tar.gz" ;;
    esac
  fi

  DOWNLOAD="${TMP_DIR}/release"
  log "Downloading ${ASSET} from ${REPO} (${VERSION})..."
  http_get "${BASE_URL}/${ASSET}" "$DOWNLOAD" || die "Failed to download ${BASE_URL}/${ASSET}"
  [ -s "$DOWNLOAD" ] || die "Empty download for ${ASSET}"

  if [ "$VERIFY_CHECKSUM" -eq 1 ]; then
    CHECKSUMS_PATH="${TMP_DIR}/checksums.txt"
    http_get "${BASE_URL}/checksums.txt" "$CHECKSUMS_PATH" || die "Failed to download ${BASE_URL}/checksums.txt"
    EXPECTED="$(awk -v file="$ASSET" '$2 == file || $2 == "*" file {print $1; exit}' "$CHECKSUMS_PATH")"
    [ -n "$EXPECTED" ] || die "Missing SHA256 checksum for ${ASSET}"
    ACTUAL="$(sha256_file "$DOWNLOAD")" || die "Install sha256sum, shasum or openssl to verify the download."
    [ "$ACTUAL" = "$EXPECTED" ] || die "SHA256 mismatch for ${ASSET}: expected ${EXPECTED}, got ${ACTUAL}"
    log "SHA256 checksum verified."
  fi

  RELEASE_BIN="$DOWNLOAD"
  case "$ASSET" in
    *.tar.gz)
      RELEASE_BIN="${TMP_DIR}/kitty-bridge"
      tar -xOzf "$DOWNLOAD" kitty-bridge > "$RELEASE_BIN" || die "Failed to extract kitty-bridge from ${ASSET}"
      ;;
  esac
  chmod 0755 "$RELEASE_BIN"
}

print_install_summary() {
  printf '\n'
  log "kitty-bridge is installed in ${INSTALL_DIR}"
  case ":${PATH:-}:" in
    *":${INSTALL_DIR}:"*) return 0 ;;
  esac
  printf 'This folder is missing from PATH. To run kitty-bridge by name, run the line below.\n'
  printf 'For future terminals, also add it to ~/.zshrc (zsh) or ~/.bashrc (bash).\n'
  # Keep custom directory names literal when the command is pasted into a shell.
  printf '  export PATH="%s:$PATH"\n' "$(printf '%s' "$INSTALL_DIR" | sed 's/["`$\\]/\\&/g')"
}

launch_kitty() {
  [ -t 1 ] && [ -t 2 ] && [ "${TERM:-}" != dumb ] || return 1
  [ -z "${SSH_CONNECTION:-}${SSH_TTY:-}" ] || return 1
  case "$KITTY_CONF" in
    /*) config_path="$KITTY_CONF" ;;
    *)  config_path="$PWD/$KITTY_CONF" ;;
  esac
  # A config reload cannot create Kitty's remote-control socket.
  case "$OS" in
    darwin) open -g -n -a kitty --args --config "$config_path" </dev/null >/dev/null 2>&1 ;;
    linux)
      [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] || return 1
      kitty --detach --config "$config_path" </dev/null >/dev/null 2>&1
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
    log "Updated ${KITTY_CONF}."
    if launch_kitty; then
      log "Opening a new Kitty window for shared sessions. Continue here."
    else
      log "Open a new Kitty process for the sessions you want to share. Existing processes keep their old settings."
    fi
  else
    printf '\n'
    log "Kitty remote control configuration needed in ${KITTY_CONF}:"
    if [ -z "$REMOTE" ]; then
      printf '  allow_remote_control socket-only\n'
    fi
    if [ -z "$LISTEN" ]; then
      printf '  listen_on unix:/tmp/kitty\n'
    fi
    printf 'Re-run with --configure-kitty to back up the file, add these lines and open a new Kitty window.\n'
  fi
}

find_packaging_file() {
  REL_PATH="$1"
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

systemd_escape() {
  value="$(printf '%s' "$1" | sed 's/%/%%/g; s/\$/$$/g; s/\\/\\\\/g; s/"/\\"/g')"
  case "$value" in
    *[!A-Za-z0-9_./:@+-]*) printf '"%s"' "$value" ;;
    *) printf '%s' "$value" ;;
  esac
}

xml_escape() {
  printf '%s' "$1" | sed 's/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g'
}

install_service() {
  BIN_PATH="$1"
  ESCAPED_SYSTEMD_BIN="$(escape_sed_repl "$(systemd_escape "$BIN_PATH")")"
  ESCAPED_XML_BIN="$(escape_sed_repl "$(xml_escape "$BIN_PATH")")"
  ESCAPED_HOME="$(escape_sed_repl "$(xml_escape "$HOME")")"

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
EnvironmentFile=-"%h/.config/kitty-mobile/env"
ExecStart="%h/.local/bin/kitty-bridge" -qr=false
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
EOF
    fi

    sed -e "s|\"%h/\\.local/bin/kitty-bridge\"|${ESCAPED_SYSTEMD_BIN}|g" \
        -e "t" \
        -e "s|%h/\\.local/bin/kitty-bridge|${ESCAPED_SYSTEMD_BIN}|g" \
        "$UNIT_TEMPLATE" > "$UNIT_PATH"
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

    sed -e "s|__KITTY_BRIDGE_BIN__|${ESCAPED_XML_BIN}|g" \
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
    log "Review Kitty settings and pair your phone in a private terminal."
    printf '  "%s" setup\n' "$TARGET_BIN"
    if [ -t 1 ] && [ -t 2 ] && [ "${TERM:-}" != dumb ] && ( : </dev/tty ) 2>/dev/null; then
      # curl | sh consumes stdin. Read setup answers from the controlling terminal.
      # Only setup needs the extended PATH. Return here to report the user's PATH.
      PATH="${INSTALL_DIR}:$PATH" "$TARGET_BIN" setup </dev/tty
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
    # Foreground modes replace the installer and never return to the exit trap.
    print_install_summary
    log "Starting now. Leave this terminal open. Press Ctrl+C to stop."
    cleanup
    if [ "$START_MODE" = tunnel ]; then
      export PATH="${INSTALL_DIR}:$PATH"
    fi
    exec "$TARGET_BIN" "$@"
  fi
}

main() {
  detect_platform
  TMP_DIR="$(mktemp -d 2>/dev/null || mktemp -d -t kitty-mobile)"
  log "Detected platform: ${OS}/${ARCH}"
  download_release

  if [ "$START_MODE" = tailscale ] && ! "$RELEASE_BIN" -help 2>&1 | grep -q '^[[:space:]]*-tailscale$'; then
    die "This release lacks -tailscale. Install a newer release."
  fi
  if [ "$START_MODE" = setup ] && ! "$RELEASE_BIN" -help 2>&1 | grep -q '^[[:space:]]*-setup$'; then
    die "This release lacks kitty-bridge setup. Install a newer release."
  fi

  mkdir -p "$INSTALL_DIR"
  INSTALL_DIR="$(CDPATH= cd -- "$INSTALL_DIR" && pwd)"
  TARGET_BIN="${INSTALL_DIR}/kitty-bridge"
  UPGRADE=0
  if [ -x "$TARGET_BIN" ] && [ "$VERIFY_CHECKSUM" -eq 1 ] && ! cmp -s "$RELEASE_BIN" "$TARGET_BIN"; then
    UPGRADE=1
  fi
  cp "$RELEASE_BIN" "${TARGET_BIN}.tmp"
  chmod 0755 "${TARGET_BIN}.tmp"
  mv "${TARGET_BIN}.tmp" "$TARGET_BIN"
  log "Installed kitty-bridge to ${TARGET_BIN}"
  trap 'cleanup; print_install_summary' EXIT

  # Older pinned releases do not know this installer action.
  if [ "$UPGRADE" -eq 1 ] && "$TARGET_BIN" -help 2>&1 | grep -q '^[[:space:]]*-ghostty-integration '; then
    "$TARGET_BIN" -ghostty-integration=upgrade || warn "Could not check Ghostty settings. Run kitty-bridge setup -backend ghostty."
  fi

  if [ "$WITH_CLOUDFLARED" -eq 1 ]; then
    install_cloudflared
  fi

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
