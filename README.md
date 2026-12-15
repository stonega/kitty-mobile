<h1 align="center">
  <img src="mobile/assets/icon.png" width="88" alt=""><br>
  Kitty Mobile
</h1>

<p align="center">
  Control <a href="https://sw.kovidgoyal.net/kitty/">Kitty</a> sessions from Android or iPhone.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="https://github.com/stonega/kitty-mobile/releases/latest">Android APK</a> ·
  <a href="docs/guide.md">Guide</a> ·
  <a href="docs/quickstart.zh-CN.md">中文</a>
</p>

<p align="center">
  <a href="docs/media/kitty-mobile.mp4?raw=true">
    <picture>
      <source media="(prefers-reduced-motion: no-preference)" srcset="docs/media/kitty-mobile.webp">
      <img src="docs/media/kitty-mobile.jpg" width="704" alt="Kitty Mobile demo showing QR pairing, a six-session grid and a voice prompt to run tests">
    </picture>
  </a>
  <br>
  <a href="docs/media/kitty-mobile.mp4?raw=true"><strong>▶ Watch with sound (20s)</strong></a>
</p>

## What you can do

- **Monitor sessions.** Open a terminal from the grid and scroll through its output.
- **Reply to a coding agent.** [Reuse a prompt](docs/guide.md#reuse-a-prompt), attach an image or [dictate on your phone](docs/guide.md#dictate-a-prompt).
- **Inspect the result.** Tap a [file path](docs/guide.md#preview-files-in-terminal-output) or [preview a local website or Expo app](docs/guide.md#preview-a-website-or-expo-project).

## Quick start

Connect your phone and your Linux or macOS computer to the same trusted Wi-Fi network. No account is required.

### Start the desktop bridge

Run the [installer](scripts/install.sh) in Kitty as your regular user, or follow the [coding agent setup](docs/guide.md#agent-setup).

```sh
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --setup
```

1. Review the proposed `kitty.conf` changes. Press **Y** to back up an existing file and add missing settings. If anything changed, open a **new Kitty process** for the sessions you want to share.
2. Leave **LAN · Same Wi-Fi** enabled and remote connections off. Choose **C · Continue** and start the bridge. A pairing QR code appears.

### Pair your phone

1. Install the [Android APK](https://github.com/stonega/kitty-mobile/releases/latest) or [build the native app](docs/reference.md#mobile-builds). You can also [try Expo Go](docs/guide.md#run-the-app-with-expo-go) on Android or iPhone without voice input.
2. Open **Settings → Add Server → Scan kitty-bridge Pairing QR** in Kitty Mobile. Scan the code and tap **Test & Add**.
3. Open a session on your phone. Run `pwd` in the same desktop shell to see the output on both screens.

**Keep the QR code private.** It contains your access token. Paired devices can run terminal commands and [preview files](docs/guide.md#preview-files-in-terminal-output) outside the current project by default. Run `kitty-bridge qrcode` to show it again or `kitty-bridge stop` to stop sharing.

## Remote access

### Tailscale

[Connect both devices to the same tailnet](docs/guide.md#tailscale) for private HTTPS access over Wi-Fi or mobile data.

### Cloudflare Tunnel

Use a Quick Tunnel for a temporary public URL or a named tunnel for a fixed hostname. [Set up Cloudflare Tunnel](docs/guide.md#cloudflare-tunnel).

## Resources

[Bridge commands and uninstall](docs/guide.md#manage-the-bridge) · [Troubleshooting](docs/guide.md#reconnect-and-troubleshoot) · [CLI and API reference](docs/reference.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [License](LICENSE)
