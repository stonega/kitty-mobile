import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { openSourceCredits } from '../src/lib/preview/generated/openSourceCredits.ts';

const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8').trim();
const byName = new Map(openSourceCredits.map(c => [c.name, c]));

test('offline credits include installed versions and notices for the app and viewer', () => {
  assert.equal(byName.size, openSourceCredits.length);
  const { dependencies } = JSON.parse(read('package.json'));
  for (const name of [...Object.keys(dependencies), 'expo-keep-awake', 'marked', 'mermaid', 'sql.js']) {
    const credit = byName.get(name);
    const pkg = JSON.parse(read('node_modules/' + name + '/package.json'));
    assert.equal(credit.version, pkg.version, name);
    assert.equal(credit.license, pkg.license, name);
  }
  for (const credit of openSourceCredits) {
    assert.ok(credit.notice.trim(), credit.name);
    assert.equal(new URL(credit.url).protocol, 'https:', credit.name);
  }
  assert.equal(byName.get('@xterm/xterm').notice, read('node_modules/@xterm/xterm/LICENSE'));
  assert.equal(byName.get('@expo/ui').notice, read('node_modules/expo/LICENSE'));
  assert.equal(byName.get('smol-toml').url, 'https://github.com/squirrelchat/smol-toml');
  assert.ok(!byName.has('esbuild'));
});

test('dual licenses and native attributions survive bundling', () => {
  const purify = byName.get('dompurify');
  for (const file of ['LICENSE', 'LICENSE-MPL']) {
    assert.ok(purify.notice.includes(read('node_modules/dompurify/' + file)));
  }
  const tiny = byName.get('TinyASR');
  const revision = read('modules/kitty-dictation/native/build.sh').match(/^rev=(\w+)$/m)[1];
  assert.ok(tiny.url.endsWith('/' + revision));
  assert.match(tiny.notice, /YODAS/);
  assert.ok(tiny.notice.includes(read('modules/kitty-dictation/licenses/TinyASR-GPL-3.0.txt')));
  assert.match(byName.get('Silero VAD').notice, /Silero Team/);
  assert.match(byName.get('Ionicons').notice, /Ionic/);
  assert.ok(read('modules/kitty-dev/android/build.gradle').includes('okhttp:' + byName.get('OkHttp').version));
});
