import assert from 'node:assert/strict';
import test from 'node:test';
import { CAPTURE_WINDOW_MS, isAndroidCapture, isIOSCapture, recentCaptures } from '../src/lib/recentCaptures.ts';
import { PromptDrafts } from '../src/lib/promptDrafts.ts';

const now = 1_800_000_000_000;
const image = { source: 'capture', fingerprint: 'first', dataBase64: 'YQ==', mimeType: 'image/jpeg', previewUri: 'file:///first.jpg' };
const next = { ...image, fingerprint: 'next' };

test('only offer the newest capture after enabling, ignoring old edits, future dates and already seen images', () => {
  const assets = [
    { creationTime: now - 5500 },
    { creationTime: null, modificationTime: now - 1000 },
    { creationTime: now - CAPTURE_WINDOW_MS, modificationTime: now },
    { creationTime: now + 1 },
    { creationTime: now - 2000 },
  ];
  assert.deepEqual(recentCaptures(assets, 0, now), []);
  const matches = recentCaptures(assets, now - 5500, now);
  assert.deepEqual(matches.map(m => m.asset), [assets[1], assets[4]]);
  assert.deepEqual(recentCaptures(assets, matches[0].time, now), []);
  assert.equal(recentCaptures(assets, 1, now).length, 3);
});

test('recognize Android camera and screenshot folders without attaching downloads and chat media', () => {
  const matches = path => isAndroidCapture('file:///storage/emulated/0/' + path);
  assert.ok(matches('DCIM/Camera/PXL_20261214_010203.jpg'));
  assert.ok(matches('Pictures/Screenshots/Screenshot_20261214.png'));
  assert.ok(matches('DCIM/Screenshots/a.png'));
  assert.ok(matches('Pictures/IMG_20261214_105213.jpg'));
  assert.ok(!matches('Pictures/IMG_1234.jpg'));
  assert.ok(!matches('Download/Screenshot_20261214.png'));
  assert.ok(!matches('Pictures/Messages/IMG_1234.jpg'));
  assert.ok(!matches('DCIM/Camera/cache/a.jpg'));
});

test('iOS recognizes screenshot metadata and camera filenames', () => {
  assert.ok(isIOSCapture({ mediaSubtypes: ['screenshot'] }));
  assert.ok(isIOSCapture({ filename: 'IMG_0123.HEIC' }));
  assert.ok(!isIOSCapture({ filename: 'download.jpg' }));
});

test('a newer capture updates the shared automatic preview across terminals while protecting manual, failed, and sending drafts', async () => {
  const drafts = new PromptDrafts();
  drafts.update('a', { text: 'caption' });
  drafts.attach('a', image, true);
  drafts.attach('a', next, true);
  assert.equal(drafts.getImage('a'), next);
  assert.equal(drafts.get('a').text, 'caption');
  assert.equal(drafts.getImage('b'), next);

  const pending = Promise.withResolvers();
  const sending = drafts.send('a', drafts.get('a'), () => pending.promise);
  drafts.attach('a', image, true);
  assert.equal(drafts.getImage('a'), next);
  pending.reject(new Error('offline'));
  await sending;
  drafts.attach('a', image, true);
  assert.equal(drafts.getImage('a'), next);

  for (const source of ['gallery', 'clipboard']) {
    const manual = { ...image, source };
    drafts.attach('b', manual);
    drafts.attach('b', next, true);
    assert.equal(drafts.getImage('b'), manual);
  }
});
