#!/bin/sh
# kitty-mobile desktop uninstaller (POSIX sh)

set -eu

INSTALL_DIR="${INSTALL_DIR:-$HOME/.local/bin}"
PURGE_CONFIG=0

log() {
  printf '[kitty-mobile] %s\n' "$*"
}

usage() {
  cat <<'EOF'
Usage: uninstall.sh [options]

Options:
  --install-dir DIR  Directory where kitty-bridge is installed (default: $HOME/.local/bin or $INSTALL_DIR)
  --purge-config     Also remove the kitty-mobile config directory (auth token & env file)
  -h, --help         Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --install-dir)
      [ "$#" -ge 2 ] || { printf '[kitty-mobile] ERROR: --install-dir requires a value\n' >&2; exit 1; }
      INSTALL_DIR="$2"
      shift 2
      ;;
    --install-dir=*)
      INSTALL_DIR="${1#*=}"
      shift
      ;;
    --purge-config)
      PURGE_CONFIG=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf '[kitty-mobile] ERROR: Unknown option: %s\n' "$1" >&2
      exit 1
      ;;
  esac
done

UNAME_S="$(uname -s)"

# 1. Remove systemd user service on Linux
if [ "$UNAME_S" = "Linux" ]; then
  UNIT_PATH="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/kitty-bridge.service"
  if [ -f "$UNIT_PATH" ]; then
    if command -v systemctl >/dev/null 2>&1; then
      systemctl --user disable --now kitty-bridge.service >/dev/null 2>&1 || true
    fi
    rm -f "$UNIT_PATH"
    if command -v systemctl >/dev/null 2>&1; then
      systemctl --user daemon-reload >/dev/null 2>&1 || true
    fi
    log "Removed systemd user service: ${UNIT_PATH}"
  fi
fi

# 2. Remove launchd agent on macOS
if [ "$UNAME_S" = "Darwin" ]; then
  PLIST_PATH="${HOME}/Library/LaunchAgents/com.kitty-mobile.bridge.plist"
  if [ -f "$PLIST_PATH" ]; then
    if command -v launchctl >/dev/null 2>&1; then
      launchctl bootout "gui/$(id -u)" "$PLIST_PATH" >/dev/null 2>&1 || \
        launchctl unload -w "$PLIST_PATH" >/dev/null 2>&1 || true
    fi
    rm -f "$PLIST_PATH"
    log "Removed launchd agent: ${PLIST_PATH}"
  fi
fi

# 3. Remove binary
TARGET_BIN="${INSTALL_DIR}/kitty-bridge"
if [ -f "$TARGET_BIN" ]; then
  if [ -x "$TARGET_BIN" ] && "$TARGET_BIN" -help 2>&1 | grep -q '^[[:space:]]*-ghostty-integration '; then
    "$TARGET_BIN" -ghostty-integration=remove
  fi
  rm -f "$TARGET_BIN"
  log "Removed binary: ${TARGET_BIN}"
else
  log "Binary not found at ${TARGET_BIN} (already removed)."
fi

# 4. Optional config cleanup
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/kitty-mobile"
MAC_CONFIG_DIR=""
if [ "$UNAME_S" = "Darwin" ]; then
  MAC_CONFIG_DIR="${HOME}/Library/Application Support/kitty-mobile"
fi
if [ "$PURGE_CONFIG" -eq 1 ]; then
  if [ -d "$CONFIG_DIR" ]; then
    rm -rf "$CONFIG_DIR"
    log "Removed config directory: ${CONFIG_DIR}"
  fi
  if [ -n "$MAC_CONFIG_DIR" ] && [ "$MAC_CONFIG_DIR" != "$CONFIG_DIR" ] && [ -d "$MAC_CONFIG_DIR" ]; then
    rm -rf "$MAC_CONFIG_DIR"
    log "Removed config directory: ${MAC_CONFIG_DIR}"
  fi
elif [ -d "$CONFIG_DIR" ]; then
  log "Kept config directory: ${CONFIG_DIR} (pass --purge-config to remove)."
  if [ -n "$MAC_CONFIG_DIR" ] && [ "$MAC_CONFIG_DIR" != "$CONFIG_DIR" ] && [ -d "$MAC_CONFIG_DIR" ]; then
    log "Kept config directory: ${MAC_CONFIG_DIR} (pass --purge-config to remove)."
  fi
elif [ -n "$MAC_CONFIG_DIR" ] && [ -d "$MAC_CONFIG_DIR" ]; then
  log "Kept config directory: ${MAC_CONFIG_DIR} (pass --purge-config to remove)."
fi

log "Note: ~/.config/kitty/kitty.conf was not modified."
log "Uninstall complete."
