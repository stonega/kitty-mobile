# Kitty Mobile privacy policy

Last updated: December 29, 2026

Kitty Mobile connects to kitty-bridge on a computer you choose. You do not need a Kitty Mobile account. The app has no advertising or analytics service and does not send terminal sessions to the Kitty Mobile maintainers.

## Your computer and network

The app uses the addresses, device key and access token in a pairing code or a profile you enter to connect and reconnect. The bridge receives your terminal input, images and files you upload (up to 50 MB per file), file edits, and requests for sessions, directory listings, files and previews. It returns terminal output, session details, diagnostics and requested content. By default, a paired device can browse, preview and edit ordinary files the bridge can access, including files outside the current project, without asking you to approve each request (unless restricted with `-preview-root`). Anyone with the pairing code may be able to control your terminal and read or modify files. Keep it private.

Direct HTTP connections on a local network are unencrypted. Use them only on networks you trust. If you choose Tailscale, Headscale, Cloudflare or another provider, that provider handles traffic according to its own privacy policy. Websites you preview and programs you use in the terminal can also contact their own services.

## Photos, camera, files and clipboard

The camera reads pairing QR codes. The app can check the clipboard for images to attach to a draft, and lets you manually choose photos or arbitrary files (up to 50 MB) to upload to the active terminal. If you enable automatic photo attachments, it also checks your photo library for recent screenshots and camera photos. Review each attachment before sending; you can remove it from the draft at any time. Sending uploads a copy into a temporary upload folder (`kitty-mobile-uploads`) on the paired computer.

## Voice and notifications

Optional dictation uses the microphone and processes audio on your device. Downloading speech models contacts GitHub, which receives your IP address and the requested file name. Sending a dictated prompt shares the text with your computer. Local notifications can show session titles and excerpts of terminal output on your lock screen.

## Storage and deletion

Server profiles, device keys and access tokens are stored in encrypted platform secure storage (iOS Keychain / Android Keystore). Non-sensitive preferences, saved prompts, custom shortcuts and up to 40 recent commands are stored locally in the app's private Documents directory (`kitty-prefs.json`), which may be included in encrypted OS device backups (such as iCloud Backup) unless excluded in device settings. Drafts stay in memory until discarded, sent or the app exits. File previews and speech models may remain in the device cache until cleared or evicted. Saving, copying or sharing content creates separate copies in the destinations you choose.

Delete a server in Settings to remove its saved connection. Clear command history and delete custom prompts or shortcuts in their respective lists. You can revoke permissions in device settings. On iOS, Keychain items can survive reinstalling the app, so remove saved credentials before uninstalling. Rotate the bridge token on your computer to revoke access. Delete desktop uploads, shell history and exported copies separately.

## Contact

For general privacy questions, open an issue at https://github.com/stonega/kitty-mobile/issues. Issues are public—never include a pairing code, credentials, private files or terminal output. For private security or privacy reports, use GitHub's private vulnerability reporting at https://github.com/stonega/kitty-mobile/security/advisories.
