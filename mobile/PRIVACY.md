# Kitty Mobile privacy policy

Kitty Mobile connects to kitty-bridge on a computer you choose. You do not need a Kitty Mobile account. The app has no advertising or analytics service and does not send terminal sessions to the Kitty Mobile maintainers.

## Your computer and network

The app uses the addresses, device key and access token in a pairing code or a profile you enter to connect and reconnect. The bridge receives your terminal input, images you send and requests for sessions, files and previews. It returns terminal output, session details, diagnostics and requested content. By default, a paired device can preview ordinary files the bridge can read, including files outside the current project, without asking you to approve each request. Anyone with the pairing code may be able to control your terminal and read files. Keep it private.

Direct HTTP connections on a local network are unencrypted. Use them only on networks you trust. If you choose Tailscale, Cloudflare or another provider, that provider handles traffic according to its own privacy policy. Websites you preview and programs you use in the terminal can also contact their own services.

## Photos, camera and clipboard

The camera reads pairing codes. The app can check the clipboard for images to attach to a draft. If you enable automatic photo attachments, it also checks your photo library for recent screenshots and camera photos. Review the attachment before sending. You can remove it from the draft. Sending saves a copy on the paired computer.

## Voice and notifications

Optional dictation uses the microphone and processes audio on your device. Downloading speech models contacts GitHub, which receives your IP address and the requested file name. Sending a dictated prompt shares the text with your computer. Local notifications can show session titles and excerpts of terminal output on your lock screen.

## Storage and deletion

The app keeps profiles, tokens, preferences, saved prompts and up to 40 recent commands on your device. Drafts stay in memory until discarded, sent or the app exits. File previews and speech models may remain in the device cache. Saving, copying or sharing content creates separate copies in the destinations you choose.

Delete a server in Settings to remove its saved connection. Clear command history and delete custom prompts in their respective lists. You can revoke permissions in device settings. On iOS, Keychain items can survive reinstalling the app, so remove saved credentials before uninstalling. Rotate the bridge token on your computer to revoke access. Delete desktop uploads, shell history and exported copies separately.

## Contact

For privacy questions, contact the maintainers at https://github.com/stonega/kitty-mobile/issues. Issues are public. Never include a pairing code, credentials, private files or terminal output.
