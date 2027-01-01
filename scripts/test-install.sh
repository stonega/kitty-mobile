#!/bin/sh
# Offline installer checks. A fake release records the launch arguments.
set -eu

cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
export HOME="$work/home" INSTALL_DIR="$work/bin dir" PATH="$work/tools:$PATH"
export KITTY_CONF="$HOME/.config/kitty/kitty.conf" KITTY_MOBILE_VERSION=latest
export KITTY_MOBILE_REPO=example/kitty-mobile KITTY_MOBILE_WITH_CLOUDFLARED=0
unset KITTY_BRIDGE_TUNNEL KITTY_BRIDGE_TUNNEL_NAME KITTY_BRIDGE_PUBLIC_URL KITTY_BRIDGE_TAILSCALE
unset SSH_CONNECTION SSH_TTY
export DISPLAY=:1
mkdir -p "$work/tools" "$INSTALL_DIR" "$(dirname "$KITTY_CONF")"
printf '%s\n' '#!/bin/sh' 'if [ "$1" = -help ]; then echo "  -tailscale"; echo "  -setup"; echo "  -ghostty-integration string"; exit; fi' \
  'case "$1" in -ghostty-integration=*) echo "$1" >> "$HOME/ghostty-actions"; exit ;; esac' \
  'if [ "$1" = setup ]; then [ -t 0 ] && [ "$(command -v cloudflared)" = "$INSTALL_DIR/cloudflared" ] || exit 1; fi' \
  'echo "launched $*"' > "$HOME/kitty-bridge"
chmod +x "$HOME/kitty-bridge"
tar -czf "$HOME/release.tar.gz" -C "$HOME" kitty-bridge
cat > "$work/tools/curl" <<'EOF'
#!/bin/sh
set -eu
echo "$4" >> "$HOME/requests"
case "$4" in
  */checksums.txt) cp "$HOME/checksums.txt" "$3" ;;
  */kitty-bridge_v0.15.0_*.tar.gz) cp "$HOME/release.tar.gz" "$3" ;;
  */kitty-bridge_linux_*|*/kitty-bridge_darwin_*) cp "$HOME/kitty-bridge" "$3" ;;
  *) exit 1 ;;
esac
EOF
printf '%s\n' '#!/bin/sh' 'touch "$HOME/attempted-build"' 'exit 1' > "$work/tools/go"
chmod +x "$work/tools/go"
for tool in kitty open; do
  printf '%s\n' '#!/bin/sh' 'echo "$*" >> "$HOME/windows"' > "$work/tools/$tool"
  chmod +x "$work/tools/$tool"
done
touch "$INSTALL_DIR/cloudflared" "$work/tools/tailscale"
chmod +x "$work/tools/curl" "$INSTALL_DIR/cloudflared" "$work/tools/tailscale"

run_installer() {
  sh scripts/install.sh --no-verify "$@" > "$work/log" 2>&1 || { cat "$work/log"; exit 1; }
}

expect() {
  grep -Fq -- "$1" "$work/log" || { cat "$work/log"; echo "Missing: $1"; exit 1; }
}

expect_path_reminder() {
  expect "kitty-bridge is installed in $INSTALL_DIR"
  expect '~/.zshrc'
  # The summary must follow the wizard, even when setup had a temporary PATH.
  tail -n 1 "$work/log" | grep -Fq "export PATH=\"$INSTALL_DIR:\$PATH\"" || { cat "$work/log"; exit 1; }
}

no_launch() {
  if grep -q '^launched' "$work/log"; then
    cat "$work/log"
    exit 1
  fi
}

# Exercise real checksum verification and the direct, stable download URL.
case "$(uname -s)" in Linux) os=linux ;; Darwin) os=darwin ;; esac
case "$(uname -m)" in x86_64|amd64) arch=amd64 ;; arm64|aarch64) arch=arm64 ;; esac
asset="kitty-bridge_${os}_${arch}"
if command -v sha256sum >/dev/null; then
  digest=$(sha256sum "$HOME/kitty-bridge" | awk '{print $1}')
else
  digest=$(shasum -a 256 "$HOME/kitty-bridge" | awk '{print $1}')
fi
printf '%s  %s\n' "$digest" "$asset" > "$HOME/checksums.txt"
sh scripts/install.sh > "$work/log" 2>&1
expect 'SHA256 checksum verified'
expect_path_reminder
grep -Fxq "https://github.com/example/kitty-mobile/releases/latest/download/$asset" "$HOME/requests"
cmp "$HOME/kitty-bridge" "$INSTALL_DIR/kitty-bridge"
test -x "$INSTALL_DIR/kitty-bridge"
test ! -e "$HOME/ghostty-actions"
printf '# previous build\n' >> "$INSTALL_DIR/kitty-bridge"
sh scripts/install.sh > "$work/log" 2>&1
sh scripts/install.sh > "$work/log" 2>&1
test "$(cat "$HOME/ghostty-actions")" = "-ghostty-integration=upgrade"
run_installer --version v0.16.0
grep -Fxq "https://github.com/example/kitty-mobile/releases/download/v0.16.0/$asset" "$HOME/requests"
run_installer --version v0.15.0
cmp "$HOME/kitty-bridge" "$INSTALL_DIR/kitty-bridge"

# A failed download or invalid checksum must leave the installed binary intact.
mv "$HOME/kitty-bridge" "$work/before"
if sh scripts/install.sh > "$work/log" 2>&1; then exit 1; fi
expect 'Failed to download'
test ! -e "$HOME/attempted-build"
cmp "$work/before" "$INSTALL_DIR/kitty-bridge"
echo 'corrupt binary' > "$HOME/kitty-bridge"
if sh scripts/install.sh > "$work/log" 2>&1; then exit 1; fi
expect 'SHA256 mismatch'
cmp "$work/before" "$INSTALL_DIR/kitty-bridge"
mv "$work/before" "$HOME/kitty-bridge"
: > "$HOME/checksums.txt"
if sh scripts/install.sh > "$work/log" 2>&1; then exit 1; fi
expect 'Missing SHA256 checksum'
cmp "$HOME/kitty-bridge" "$INSTALL_DIR/kitty-bridge"
test "$(cat "$HOME/ghostty-actions")" = "-ghostty-integration=upgrade"

printf 'font_size 13\n' > "$KITTY_CONF"
run_installer --lan
expect 'Output is redirected'
expect 'Open a new Kitty process'
test ! -e "$HOME/windows"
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
expect_path_reminder
test "$(cat "$KITTY_CONF")" = 'font_size 14'
no_launch
PATH="$INSTALL_DIR:$PATH" run_installer --setup
expect "kitty-bridge is installed in $INSTALL_DIR"
if grep -Fq 'export PATH=' "$work/log"; then cat "$work/log"; exit 1; fi
test ! -e "$HOME/.zshrc"
test ! -e "$HOME/.bashrc"

# util-linux script provides a real terminal for the foreground paths in CI.
if [ "$(uname -s)" = Linux ] && command -v script >/dev/null; then
  install_tty() {
    script -qec "sh -s -- --no-verify $1 < scripts/install.sh" /dev/null > "$work/log"
  }
  install_tty --lan
  expect 'launched -addr 0.0.0.0:8787'
  expect 'Opening a new Kitty window'
  test "$(cat "$HOME/windows")" = "--detach --config $KITTY_CONF"
  KITTY_BRIDGE_TUNNEL=1 install_tty --lan
  expect 'launched -addr 0.0.0.0:8787 -tunnel=false -tunnel-name= -public-url='
  install_tty --tunnel
  expect 'launched -addr 0.0.0.0:8787 -tunnel'
  install_tty --setup
  expect 'launched setup'
  expect_path_reminder
  KITTY_BRIDGE_TAILSCALE=1 install_tty --lan
  expect 'launched -addr 0.0.0.0:8787 -tailscale=false'
  install_tty --configure-kitty
  no_launch
  test "$(wc -l < "$HOME/windows")" -eq 1
  printf 'font_size 15\n' > "$KITTY_CONF"
  SSH_CONNECTION=remote install_tty --configure-kitty
  expect 'Open a new Kitty process'
  test "$(wc -l < "$HOME/windows")" -eq 1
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

# An incompatible binary must never replace an installation capable of private pairing.
cp "$INSTALL_DIR/kitty-bridge" "$work/before"
printf '%s\n' '#!/bin/sh' 'echo "  -tunnel"' > "$HOME/kitty-bridge"
if sh scripts/install.sh --no-verify --tailscale > "$work/log" 2>&1; then exit 1; fi
expect 'release lacks -tailscale'
cmp "$work/before" "$INSTALL_DIR/kitty-bridge"
if sh scripts/install.sh --no-verify --setup > "$work/log" 2>&1; then exit 1; fi
expect 'lacks kitty-bridge setup'
cmp "$work/before" "$INSTALL_DIR/kitty-bridge"
test ! -e "$HOME/attempted-build"

if [ "$(uname -s)" = Linux ]; then
  printf '%s\n' '#!/bin/sh' 'exit 0' > "$work/tools/systemctl"
  chmod +x "$work/tools/systemctl"
  unit_path="$HOME/.config/systemd/user/kitty-bridge.service"
  XDG_CONFIG_HOME="$HOME/.config" run_installer --service
  grep -Fxq "ExecStart=\"$INSTALL_DIR/kitty-bridge\" -qr=false" "$unit_path" || { cat "$unit_path"; exit 1; }
  XDG_CONFIG_HOME="$HOME/.config" run_installer --service --install-dir "$work/plainbin"
  grep -Fxq "ExecStart=$work/plainbin/kitty-bridge -qr=false" "$unit_path" || { cat "$unit_path"; exit 1; }
fi

echo "Installer checks passed."
