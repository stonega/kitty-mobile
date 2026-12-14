#!/bin/sh
# Offline installer checks. A fake release records the launch arguments.
set -eu

cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
export HOME="$work/home" INSTALL_DIR="$work/bin dir" PATH="$work/tools:$PATH"
export KITTY_CONF="$HOME/.config/kitty/kitty.conf" KITTY_MOBILE_VERSION=vtest
export KITTY_MOBILE_SOURCE_DIR="" KITTY_MOBILE_WITH_CLOUDFLARED=0
unset KITTY_BRIDGE_TUNNEL KITTY_BRIDGE_TUNNEL_NAME KITTY_BRIDGE_PUBLIC_URL KITTY_BRIDGE_TAILSCALE
mkdir -p "$work/tools" "$INSTALL_DIR" "$(dirname "$KITTY_CONF")"
printf '%s\n' '#!/bin/sh' 'if [ "$1" = -help ]; then echo "  -tailscale"; echo "  -setup"; exit; fi' \
  'if [ "$1" = setup ] && [ ! -t 0 ]; then exit 1; fi' 'echo "launched $*"' > "$work/kitty-bridge"
chmod +x "$work/kitty-bridge"
tar -czf "$HOME/release.tar.gz" -C "$work" kitty-bridge
printf '%s\n' '#!/bin/sh' 'cp "$HOME/release.tar.gz" "$3"' > "$work/tools/curl"
touch "$INSTALL_DIR/cloudflared" "$work/tools/tailscale"
chmod +x "$work/tools/curl" "$INSTALL_DIR/cloudflared" "$work/tools/tailscale"

run_installer() {
  sh scripts/install.sh --no-verify "$@" > "$work/log" 2>&1 || { cat "$work/log"; exit 1; }
}

expect() {
  grep -Fq -- "$1" "$work/log" || { cat "$work/log"; echo "Missing: $1"; exit 1; }
}

no_launch() {
  if grep -q '^launched' "$work/log"; then
    cat "$work/log"
    exit 1
  fi
}

printf 'font_size 13\n' > "$KITTY_CONF"
run_installer --lan
expect 'Output is redirected'
expect '" -addr 0.0.0.0:8787'
no_launch
grep -qx 'font_size 13' "$KITTY_CONF".bak.*
grep -qx 'allow_remote_control socket-only' "$KITTY_CONF"
grep -qx 'listen_on unix:/tmp/kitty' "$KITTY_CONF"
cp "$KITTY_CONF" "$work/before"
run_installer --configure-kitty --with-cloudflared
cmp "$KITTY_CONF" "$work/before"
expect 'Quick Tunnel'
expect '" -addr 0.0.0.0:8787 -tunnel'
no_launch

if sh scripts/install.sh --lan --tunnel > "$work/log" 2>&1; then exit 1; fi
expect 'Choose one'
if sh scripts/install.sh --tailscale --tunnel > "$work/log" 2>&1; then exit 1; fi
expect 'Choose one'
if sh scripts/install.sh --service --lan > "$work/log" 2>&1; then exit 1; fi
expect 'install --service separately'
run_installer --tailscale
expect 'Output is redirected'
expect '" -addr 127.0.0.1:8787 -tailscale'
no_launch
printf 'font_size 14\n' > "$KITTY_CONF"
export TERM=xterm-256color
run_installer --setup
expect 'Output is redirected'
expect '" setup'
test "$(cat "$KITTY_CONF")" = 'font_size 14'
no_launch

# util-linux script provides a real terminal for the foreground paths in CI.
if [ "$(uname -s)" = Linux ] && command -v script >/dev/null; then
  install_tty() {
    script -qec "sh -s -- --no-verify $1 < scripts/install.sh" /dev/null > "$work/log"
  }
  install_tty --lan
  expect 'launched -addr 0.0.0.0:8787'
  KITTY_BRIDGE_TUNNEL=1 install_tty --lan
  expect 'launched -addr 0.0.0.0:8787 -tunnel=false -tunnel-name= -public-url='
  install_tty --tunnel
  expect 'launched -addr 0.0.0.0:8787 -tunnel'
  install_tty --setup
  expect 'launched setup'
  KITTY_BRIDGE_TAILSCALE=1 install_tty --lan
  expect 'launched -addr 0.0.0.0:8787 -tailscale=false'
  install_tty --configure-kitty
  no_launch
else
  install_tty() { run_installer "$@"; }
fi

mkdir "$HOME/.cloudflared"
touch "$HOME/.cloudflared/config.yml"
KITTY_BRIDGE_TUNNEL=1 KITTY_BRIDGE_PUBLIC_URL=https://old.example.com KITTY_MOBILE_WITH_CLOUDFLARED=1 install_tty --tailscale
expect '-addr 127.0.0.1:8787 -tailscale -tunnel=false -tunnel-name= -public-url='
if grep -Eq '0\.0\.0\.0|cloudflared|Quick Tunnel' "$work/log"; then cat "$work/log"; exit 1; fi
if [ "$(uname -s)" = Linux ] && command -v script >/dev/null; then
  expect 'launched -addr 127.0.0.1:8787 -tailscale'
fi
install_tty --tunnel
expect 'Review it before starting a tunnel'
no_launch
printf 'allow_remote_control yes\nallow_remote_control no\n' > "$KITTY_CONF"
install_tty --lan
expect 'allow_remote_control no'
test "$(wc -l < "$KITTY_CONF")" -eq 2
no_launch
printf 'listen_on unix:/tmp/custom\n' > "$KITTY_CONF"
install_tty --lan
expect 'KITTY_SOCKET_GLOB'
no_launch

# A pinned old binary must never replace an installation capable of private pairing.
cp "$INSTALL_DIR/kitty-bridge" "$work/before"
printf '%s\n' '#!/bin/sh' 'echo "  -tunnel"' > "$work/kitty-bridge"
tar -czf "$HOME/release.tar.gz" -C "$work" kitty-bridge
if sh scripts/install.sh --no-verify --tailscale > "$work/log" 2>&1; then exit 1; fi
expect 'release lacks -tailscale'
cmp "$work/before" "$INSTALL_DIR/kitty-bridge"
if sh scripts/install.sh --no-verify --setup > "$work/log" 2>&1; then exit 1; fi
expect 'lacks kitty-bridge setup'
cmp "$work/before" "$INSTALL_DIR/kitty-bridge"
echo "Installer checks passed."
