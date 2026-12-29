import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const mobileDir = fileURLToPath(new URL('../', import.meta.url));
const storeConfig = JSON.parse(fs.readFileSync(path.join(mobileDir, 'store.config.json'), 'utf8'));
const appConfig = JSON.parse(fs.readFileSync(path.join(mobileDir, 'app.json'), 'utf8'));

const REQUIRED_LOCALES = ['en-US', 'zh-Hans', 'ja', 'ko', 'de-DE', 'es-ES'];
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

test('app.json declares CFBundleLocalizations and consistent microphone permissions', () => {
  const localizations = appConfig.expo.ios.infoPlist.CFBundleLocalizations;
  assert.deepEqual(localizations, EXPECTED_CF_LOCALIZATIONS);
  assert.equal(appConfig.expo.ios.infoPlist.NSCameraUsageDescription, undefined);

  const plugins = appConfig.expo.plugins;
  const cameraPlugin = plugins.find((p) => Array.isArray(p) && p[0] === 'expo-camera');
  const audioPlugin = plugins.find((p) => Array.isArray(p) && p[0] === 'expo-audio');
  assert.ok(cameraPlugin && audioPlugin);
  assert.equal(cameraPlugin[1].microphonePermission, audioPlugin[1].microphonePermission);
  assert.ok(cameraPlugin[1].cameraPermission.length > 10);
});

test('app UI locales contain no third-party hardware brand trademarks in theme descriptions', () => {
  const localesDir = path.join(mobileDir, 'src/lib/locales');
  const files = fs.readdirSync(localesDir).filter((f) => f.endsWith('.ts'));
  assert.ok(files.length >= 6);
  for (const file of files) {
    const content = fs.readFileSync(path.join(localesDir, file), 'utf8');
    for (const brand of ['Ubiquiti', 'Teenage Engineering', 'Braun']) {
      assert.ok(!new RegExp(`\\b${brand}\\b`, 'i').test(content), `${file} still references "${brand}"`);
    }
  }
});
