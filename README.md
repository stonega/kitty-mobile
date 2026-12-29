<h1 align="center">
  <img src="mobile/assets/icon.png" width="88" alt=""><br>
  Kitty Mobile
</h1>

<p align="center">
  <strong>Take your Kitty with you.</strong><br>
  Start a terminal session on your computer. Pick it up on your iPhone, iPad, or Android phone, right where you left off.
</p>

<p align="center">
  <a href="https://apps.apple.com/app/id6847439976">
    <img src="https://img.shields.io/badge/App_Store-Download_($4.99)-0D96F6?style=for-the-badge&logo=apple&logoColor=white" alt="Download on the App Store ($4.99)">
  </a>
  &nbsp;
  <a href="https://github.com/stonega/kitty-mobile/releases/latest">
    <img src="https://img.shields.io/badge/Android-Download_APK-3DDC84?style=for-the-badge&logo=android&logoColor=black" alt="Download Android APK">
  </a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/guide.md">Guide</a> ·
  <a href="docs/quickstart.zh-CN.md">中文</a> ·
  <a href="mobile/PRIVACY.md">Privacy</a>
</p>

<p align="center">
  <sub>iPhone &amp; iPad app is a one-time $4.99 purchase on the App Store (outside Mainland China; <a href="docs/quickstart.zh-CN.md#手机配对">see China / self-build options</a>). No account or subscription required.</sub>
</p>

<p align="center">
  <a href="docs/media/kitty-mobile.mp4?raw=true">
    <picture>
      <source media="(prefers-reduced-motion: no-preference)" srcset="docs/media/kitty-mobile.webp">
      <img src="docs/media/kitty-mobile.jpg" width="704" alt="Kitty Mobile demo. Swipe between sessions, preview a screenshot, send it to the terminal and dictate a prompt.">
    </picture>
  </a>
  <br>
  <a href="docs/media/kitty-mobile.mp4?raw=true"><strong>▶ Watch the full demo with sound</strong> (32s · 1080p · 60 fps)</a>
</p>

## Away from your desk?

- **Check on a build.** Pick a session from the list or grid, then swipe left or right on the input bar to switch sessions. Follow live output and scroll back to the first error.
- **Send a screenshot to the terminal.** Tap the paperclip, choose **Photo**, then tap **Send** on the thumbnail. Kitty Mobile uploads the image and pastes its path into the active session.
- **Keep your coding agent working.** [Dictate your next prompt](docs/guide.md#dictate-a-prompt) or [reuse a saved prompt](docs/guide.md#reuse-a-prompt).
- **See what changed.** Tap a [file path](docs/guide.md#preview-files-in-terminal-output) to preview an image or read code. You can also [open a local website or Expo app](docs/guide.md#preview-a-website-or-expo-project) on your phone.

## Quick start

You need [Kitty](https://sw.kovidgoyal.net/kitty/) on Linux or macOS (x86-64 or ARM64) and an iPhone, iPad, or Android phone. Connect over a trusted local network or [remotely](#remote-access) via Tailscale, Headscale, or Cloudflare Tunnel.

### Start the desktop bridge

Run the [installer](scripts/install.sh) in Kitty as your regular user, or follow the [coding agent setup](docs/guide.md#agent-setup). It downloads the [prebuilt bridge](https://github.com/stonega/kitty-mobile/releases/latest) for your computer, verifies its SHA-256 checksum, and starts setup (downloading `cloudflared` on demand only if you enable Cloudflare). No Go toolchain is required.

```sh
curl -fsSL https://raw.githubusercontent.com/stonega/kitty-mobile/main/scripts/install.sh | sh -s -- --setup
```

1. **Step 1 (Kitty):** If setup proposes changes to `kitty.conf`, review them, select **Allow and continue** with **↑/↓** and press **Enter**. If settings conflict, select **Confirm override**. Setup backs up an existing file first; restart Kitty afterward so the updated settings take effect.
2. **Step 2 (Connections):** Use **↑/↓** to move, **Space** to toggle a connection on/off, or **Enter** to edit its port and settings. **LAN · Same Wi-Fi** is on by default, works over Ethernet and requires no account. Disable LAN on untrusted networks. For remote access, enable Tailscale or Cloudflare Tunnel.
3. **Step 3 (Review & Apply):** Select **Continue to review →**, check your enabled connections, then select **Save and start bridge** and press **Enter** to finish and display the pairing QR code.

The installer shows the installation folder at the end (default `~/.local/bin`). If it's missing from `PATH`, run the printed `export` command and add it to `~/.zshrc` for zsh or `~/.bashrc` for bash.

### Pair your phone

1. On iPhone or iPad, install [Kitty Mobile from the App Store](https://apps.apple.com/app/id6847439976) ($4.99 one-time purchase; not currently listed on the Mainland China App Store — see [self-build / China options](docs/quickstart.zh-CN.md#手机配对)). On Android, install the `.apk` under **Assets** on the [latest release](https://github.com/stonega/kitty-mobile/releases/latest). On either platform, you can also [build the native app](docs/reference.md#manual-builds) or [try Expo Go](docs/guide.md#run-the-app-with-expo-go). Built-in dictation requires the native app.
2. In Kitty Mobile, tap **Configure Connection** for your first computer or **Settings → Add** for another. Tap **Scan kitty-bridge Pairing QR**, scan the code and tap **Test & Add**.
3. Open an idle shell on your phone and run `pwd`. Check that the output also appears in the same Kitty session on your computer.

**Keep the QR code private.** It contains the access token that lets a device run commands on your computer. Run `~/.local/bin/kitty-bridge` to open the status & QR view (press **Enter** for the menu), `~/.local/bin/kitty-bridge setup` for step-by-step setup, or `~/.local/bin/kitty-bridge stop` to stop the background bridge.

**Update the app and bridge together.** Starting with v0.16.0, paired devices can [preview files](docs/guide.md#preview-files-in-terminal-output) outside the current project without desktop approval. Use `-preview-root` to limit previews to specific directories. Paired devices can still run terminal commands.

## Remote access

### Tailscale

Sign in with a Tailscale account and [connect both devices to the same tailnet](docs/guide.md#tailscale) for private HTTPS access over Wi-Fi or mobile data.

### Cloudflare Tunnel

Use a Quick Tunnel for a temporary public URL without an account. For a fixed hostname, a named tunnel requires a Cloudflare account and a domain managed by Cloudflare. [Set up Cloudflare Tunnel](docs/guide.md#cloudflare-tunnel).

## Resources

[Bridge commands and uninstall](docs/guide.md#manage-the-bridge) · [Troubleshooting](docs/guide.md#reconnect-and-troubleshoot) · [CLI and API reference](docs/reference.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [License](LICENSE)
