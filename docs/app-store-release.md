# App Store Release & Storefront Guide

This guide covers everything needed to ship Kitty Mobile's full Apple App Store storefront upgrade (icons, 7-locale ASO metadata, localized iPhone & iPad marketing screenshots, and App Store Connect settings) together with a new build.

## 1. What Ships Automatically With the Build

1. **Native iOS 18+ / 26 Light, Dark & Tinted App Icons** (`mobile/app.json` → `expo.ios.icon`):
   - `mobile/assets/icon.png` — default high-contrast anodized slate rack icon (`1024×1024`, opaque sRGB)
   - `mobile/assets/icon-dark.png` — obsidian dark-mode icon with luminous cyan glow
   - `mobile/assets/icon-tinted.png` — grayscale luminance icon crafted for iOS Tinted Home Screens
2. **6-Language iOS Bundle Localization** (`CFBundleLocalizations`: `en`, `zh-Hans`, `ja`, `ko`, `de`, `es`).
3. **Settings → Rate Kitty Mobile on the App Store** (iOS-only direct link to `itms-apps://apps.apple.com/app/id6847439976?action=write-review`, zero pop-up nag).

## 2. Syncing 7-Locale App Store Text Metadata

`mobile/store.config.json` covers **7 locales**: `en-US`, `zh-Hans`, `zh-Hant` (Taiwan / Hong Kong / Macau), `ja`, `ko`, `de-DE`, and `es-ES`.

Before tagging a new version (e.g., `v0.23.1` or `v0.24.0`):

1. Ensure `mobile/app.json` (`expo.version`) and `mobile/store.config.json` (`apple.version`) match the release tag, and update `releaseNotes` for the release if needed.
2. Validate locally:
   ```sh
   cd mobile
   bun test scripts/store-metadata.test.mjs
   bunx eas-cli@28.3.1 metadata:lint
   ```
3. Push metadata to App Store Connect (either manually or automatically via CI by setting GitHub repo variable `EAS_METADATA_AUTO_PUSH=true`):
   ```sh
   cd mobile
   bunx eas-cli@28.3.1 metadata:push -e production
   ```

## 3. Generating & Uploading Localized Marketing Screenshots

Kitty Mobile includes a reproducible 7-slide marketing screenshot generator covering **iPhone 6.9" (`1320×2868`)** and **iPad 13" (`2064×2752`)** across all 7 locales (98 opaque sRGB PNGs total):

1. **Generate (or regenerate after copy/UI edits):**
   ```sh
   cd mobile
   bun scripts/generate-store-screenshots.mjs
   # Or target specific locales/devices:
   # bun scripts/generate-store-screenshots.mjs --locales=en-US,zh-Hant --devices=iphone,ipad
   ```
   Output lives in `mobile/store-assets/screenshots/<locale>/{iphone-6.9,ipad-13}/01..07.png` (gitignored so binary PNGs don't bloat git history).

2. **Validate PNG dimensions & opaque RGB compliance (no credentials needed):**
   ```sh
   cd mobile
   bun scripts/upload-store-screenshots.mjs --dry-run
   ```

3. **Upload all locales & devices to the editable App Store version in one command:**
   ```sh
   cd mobile
   ASC_KEY_ID="YOUR_KEY_ID" \
   ASC_ISSUER_ID="YOUR_ISSUER_UUID" \
   ASC_PRIVATE_KEY_PATH="/path/to/AuthKey_YOUR_KEY_ID.p8" \
   bun scripts/upload-store-screenshots.mjs --apply
   ```
   You can also drag-and-drop the PNGs from `mobile/store-assets/screenshots/<locale>/` directly into App Store Connect if you prefer the web UI.

## 4. One-Time App Store Connect UI Checklist (100-Point Polish)

These toggles live only in the App Store Connect web console and cannot be set via `store.config.json`:

- [ ] **Disable Apple Silicon Mac availability** (*Pricing and Availability → iPhone and iPad Apps on Apple Silicon Macs* → uncheck **"Make this app available"**): removes the distracting `"Designed for iPad. Not verified for macOS."` label under the price (Mac users run native Kitty directly).
- [ ] **Complete Accessibility Nutrition Labels** (*App Information → Accessibility*): replaces `"The developer has not yet indicated which accessibility features this app supports."` with official Apple badges. Recommended supported items to verify & enable:
  - **Dark Interface** (native dark Rack Cyan / Amber / Phosphor themes + Kitty theme sync)
  - **Sufficient Contrast** (contrast-checked dynamic palette derivation in `appTheme.ts`)
  - **Larger Text** (pinch-to-zoom terminal font sizing `7–18 pt` + reader)
  - **Differentiate Without Color Alone** (text status labels + icons alongside status LEDs)
  - **Reduced Motion** (respects `prefers-reduced-motion` in dot-matrix & animations)
- [ ] **Verify App Privacy Nutrition Label** remains **`Data Not Collected`** matching `mobile/PRIVACY.md`.
- [ ] **Enable `EAS_METADATA_AUTO_PUSH=true`** in GitHub Repository Variables so future tagged releases sync `mobile/store.config.json` automatically alongside `eas build --auto-submit`.
- [ ] *(Optional)* **Add a 15–30s vertical App Preview video** (`886×1920` H.264/HEVC 30fps) recorded from iPhone showing live coding-agent approval → swipe switch → dot-matrix voice dictation for an extra conversion lift on Slide 1.
