import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const mobileDir = fileURLToPath(new URL('../', import.meta.url));
const storeConfig = JSON.parse(fs.readFileSync(path.join(mobileDir, 'store.config.json'), 'utf8'));
const appConfig = JSON.parse(fs.readFileSync(path.join(mobileDir, 'app.json'), 'utf8'));

const REQUIRED_LOCALES = ['en-US', 'zh-Hans', 'zh-Hant', 'ja', 'ko', 'de-DE', 'es-ES'];
const EXPECTED_CF_LOCALIZATIONS = ['en', 'zh-Hans', 'ja', 'ko', 'de', 'es'];
const RESTRICTED_METADATA_TERMS = [
  'claude',
  'codex',
  'tailscale',
  'cloudflare',
  'headscale',
  'antigravity',
  'gemini',
  'aider',
  'opencode',
  'ubiquiti',
  'teenage engineering',
  'braun',
  'beta',
];

function readPngHeader(filePath) {
  const buf = fs.readFileSync(filePath);
  const sig = buf.subarray(0, 8);
  assert.deepEqual(
    sig,
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    `${path.basename(filePath)} must be a valid PNG`
  );
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const colorType = buf.readUInt8(25);
  return { width, height, hasAlpha: colorType === 4 || colorType === 6 };
}

test('store.config.json matches app.json version and schema basics', () => {
  assert.equal(storeConfig.configVersion, 0);
  assert.equal(storeConfig.apple.version, appConfig.expo.version);
  assert.ok(Array.isArray(storeConfig.apple.categories));
  assert.ok(storeConfig.apple.categories.length >= 1 && storeConfig.apple.categories.length <= 2);
  assert.ok(storeConfig.apple.copyright && !storeConfig.apple.copyright.includes('http'));
  for (const locale of REQUIRED_LOCALES) {
    assert.ok(storeConfig.apple.info[locale], `Missing locale ${locale}`);
  }
});

test('all store.config.json locales obey Apple character limits and keyword hygiene', () => {
  for (const [locale, info] of Object.entries(storeConfig.apple.info)) {
    assert.ok(info.title.length >= 2 && info.title.length <= 30, `${locale} title length ${info.title.length}`);
    assert.ok(info.subtitle.length > 0 && info.subtitle.length <= 30, `${locale} subtitle length ${info.subtitle.length}`);
    assert.ok(info.promoText.length > 0 && info.promoText.length <= 170, `${locale} promoText length ${info.promoText.length}`);
    assert.ok(info.description.length >= 10 && info.description.length <= 4000, `${locale} description length ${info.description.length}`);
    assert.ok(info.releaseNotes.length > 0 && info.releaseNotes.length <= 4000, `${locale} releaseNotes length ${info.releaseNotes.length}`);
    assert.ok(Array.isArray(info.keywords) && info.keywords.length > 0, `${locale} keywords missing`);
    assert.equal(new Set(info.keywords).size, info.keywords.length, `${locale} duplicate keywords`);

    for (const urlField of ['marketingUrl', 'supportUrl', 'privacyPolicyUrl']) {
      assert.ok(
        typeof info[urlField] === 'string' && info[urlField].startsWith('https://'),
        `${locale}.${urlField} must be an https:// URL`
      );
    }

    const joinedKeywords = info.keywords.join(',');
    assert.ok(joinedKeywords.length <= 100, `${locale} keywords length ${joinedKeywords.length}`);

    const titleSubWords = new Set((`${info.title} ${info.subtitle}`).toLowerCase().match(/[a-z0-9]+/g) ?? []);
    for (const kw of info.keywords) {
      assert.ok(!titleSubWords.has(kw.toLowerCase()), `${locale} keyword "${kw}" duplicates title/subtitle`);
    }

    for (const [field, text] of [
      ['title', info.title],
      ['subtitle', info.subtitle],
      ['keywords', joinedKeywords],
    ]) {
      const lower = text.toLowerCase();
      for (const term of RESTRICTED_METADATA_TERMS) {
        const pattern = new RegExp(`(?<![a-z])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z])`, 'i');
        assert.ok(!pattern.test(lower), `${locale}.${field} contains restricted term "${term}"`);
      }
    }
    assert.ok(!/\bbeta\b/i.test(info.description), `${locale}.description contains "beta"`);
  }
});

test('app.json declares CFBundleLocalizations, iOS Dark/Tinted icons, and consistent microphone permissions', () => {
  const localizations = appConfig.expo.ios.infoPlist.CFBundleLocalizations;
  assert.deepEqual(localizations, EXPECTED_CF_LOCALIZATIONS);
  assert.equal(appConfig.expo.ios.infoPlist.NSCameraUsageDescription, undefined);

  const iosIcons = appConfig.expo.ios.icon;
  assert.ok(iosIcons && typeof iosIcons === 'object', 'expo.ios.icon should configure light/dark/tinted variants');
  for (const variant of ['light', 'dark', 'tinted']) {
    const rel = iosIcons[variant];
    assert.ok(typeof rel === 'string' && rel.endsWith('.png'), `Missing expo.ios.icon.${variant}`);
    const full = path.resolve(mobileDir, rel);
    assert.ok(fs.existsSync(full), `Missing icon asset ${rel}`);
    const meta = readPngHeader(full);
    assert.equal(meta.width, 1024, `${rel} width must be 1024`);
    assert.equal(meta.height, 1024, `${rel} height must be 1024`);
    assert.equal(meta.hasAlpha, false, `${rel} must be opaque RGB (no alpha channel)`);
  }

  const plugins = appConfig.expo.plugins;
  const cameraPlugin = plugins.find((p) => Array.isArray(p) && p[0] === 'expo-camera');
  const audioPlugin = plugins.find((p) => Array.isArray(p) && p[0] === 'expo-audio');
  assert.ok(cameraPlugin && audioPlugin);
  assert.equal(cameraPlugin[1].microphonePermission, audioPlugin[1].microphonePermission);
  assert.ok(cameraPlugin[1].cameraPermission.length > 10);
});

test('app UI locales include App Store rating label and no third-party hardware brand trademarks', () => {
  const localesDir = path.join(mobileDir, 'src/lib/locales');
  const files = fs.readdirSync(localesDir).filter((f) => f.endsWith('.ts'));
  assert.ok(files.length >= 6);
  for (const file of files) {
    const content = fs.readFileSync(path.join(localesDir, file), 'utf8');
    assert.ok(content.includes("'settings.rateApp':"), `${file} missing settings.rateApp translation`);
    for (const brand of ['Ubiquiti', 'Teenage Engineering', 'Braun']) {
      assert.ok(!new RegExp(`\\b${brand}\\b`, 'i').test(content), `${file} still references "${brand}"`);
    }
  }
});
