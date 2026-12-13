import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendDictation, appendLevels, completeDictation, emptyTranscript, languages, missingBytes,
  reduceTranscript, silentLevels, speechLanguage, vad, waveColumns, wavePacket,
} from '../src/lib/dictation.ts';
import { sendWindowText } from '../src/lib/api.ts';
import { PromptDrafts } from '../src/lib/promptDrafts.ts';

const feed = (state, ...events) => reduceTranscript(state, JSON.stringify(events));
const word = (text, join = false) => ({ text, join });

test('waveform keeps peaks within a packet and fades to silence without growing history', () => {
  const quiet = silentLevels();
  const pulse = appendLevels(quiet, [.001, .45, .003]);
  assert.equal(quiet.length, waveColumns + wavePacket);
  assert.ok(quiet.every(n => n === 0));
  const [before, peak, tail] = pulse.slice(-wavePacket);
  assert.equal(before, 0);
  assert.ok(peak > .6 && peak < 1);
  assert.ok(tail > 0 && tail < peak);
  let levels = appendLevels(pulse, [0, 0, 0]);
  assert.deepEqual(levels.slice(0, -wavePacket), pulse.slice(wavePacket));
  for (let i = 0; i < 60; i++) levels = appendLevels(levels, [0, 0, 0]);
  assert.deepEqual(levels, quiet);
});

test('partial corrections replace the open phrase and finish commits it once', () => {
  let state = feed(emptyTranscript, { type: 'partial', open: [], tail: [word('继续检查这部电影')] });
  state = feed(state, { type: 'partial', open: [word('继续')], tail: [word('检查这个问题', true)] });
  assert.deepEqual(state, { committed: '', partial: '继续检查这个问题' });
  state = feed(state, { type: 'commit', words: [word('继续'), word('检查这个问题，', true)] },
    { type: 'partial', open: [], tail: [word('先', true), word('不要提交', true)] });
  assert.equal(state.committed + state.partial, '继续检查这个问题，先不要提交');
  state = feed(state, { type: 'eou' }, { type: 'commit', words: [word('先不要提交。', true)] },
    { type: 'partial', open: [], tail: [] });
  assert.deepEqual(state, { committed: '继续检查这个问题，先不要提交。', partial: '' });
});

test('Latin spaces are retained and a replacement discards previous text', () => {
  const state = feed(emptyTranscript, { type: 'commit', words: [word('Run')] },
    { type: 'partial', open: [word('git')], tail: [word('diff')] });
  assert.equal(state.committed + state.partial, 'Run git diff');
  assert.deepEqual(feed(state, { type: 'replace', words: [word('Run'), word('tests')] }),
    { committed: 'Run tests', partial: '' });
});

test('language packs are on demand, share VAD and use pinned hashes', () => {
  const zh = speechLanguage('zh');
  const installed = new Set();
  const has = a => installed.has(a.file);
  assert.equal(missingBytes(zh, has), 39185302);
  installed.add(vad.file);
  installed.add(zh.model.file);
  assert.equal(missingBytes(speechLanguage('zh-Hant'), has), 0);
  assert.equal(missingBytes(speechLanguage('ja'), has), 38764152);
  for (const a of [vad, ...languages.map(l => l.model)]) {
    assert.match(a.url, /^https:\/\/raw\.githubusercontent\.com\/dkaraush\/tinyasr\/[0-9a-f]{40}\/models\/[^/]+\.gz$/);
    assert.match(a.sha256, /^[0-9a-f]{64}$/);
  }
});

test('dictation appends to one draft, retaining images, Enter settings and unsent text', () => {
  const drafts = new PromptDrafts();
  const image = { fingerprint: 'photo' };
  drafts.update('a', { text: 'Check', image, autoSubmit: false });
  drafts.update('b', { text: 'Other window' });
  drafts.update('a', { text: appendDictation(drafts.get('a').text, 'the\nlogs\r\x1b') });
  assert.equal(drafts.get('a').text, 'Check the logs');
  assert.equal(drafts.get('a').image, image);
  assert.equal(drafts.get('a').autoSubmit, false);
  assert.equal(drafts.get('a').sending, null);
  assert.equal(drafts.get('b').text, 'Other window');
  assert.equal(appendDictation('原文', '追加'), '原文追加');
  assert.equal(appendDictation('line\n', '  '), 'line\n');
  assert.equal(appendDictation('a'.repeat(8000), 'new'), null);
});

test('Done sends the final words once and clears only on bridge acknowledgement', async (t) => {
  const drafts = new PromptDrafts();
  const ack = Promise.withResolvers();
  const requests = [];
  t.mock.method(globalThis, 'fetch', (url, init) => {
    requests.push([url, JSON.parse(init.body)]);
    return ack.promise;
  });
  const cfg = { url: 'http://localhost:8787', token: 'test-only' };
  const action = {
    draft: drafts.get('a'),
    send: (text, submit) => sendWindowText(cfg, '/tmp/test', 42, text, submit),
  };
  const final = feed(emptyTranscript, { type: 'partial', open: [], tail: [word('误识别')] },
    { type: 'commit', words: [word('检查日志。')] });
  completeDictation(drafts, 'a', final.committed, action);
  assert.deepEqual(requests, [['http://localhost:8787/api/window/text',
    { socket: '/tmp/test', id: 42, text: '检查日志。', submit: true, bracketed_paste: 'auto' }]]);
  assert.equal(drafts.get('a').text, '检查日志。');
  assert.ok(drafts.get('a').sending);
  ack.resolve(Response.json({ ok: true }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drafts.get('a').text, '');
  assert.equal(drafts.get('a').sending, null);
  assert.equal(requests.length, 1);
});

test('voice sends respect the Enter toggle and retain the combined draft on failure', async () => {
  const drafts = new PromptDrafts();
  const image = { fingerprint: 'attached' };
  drafts.update('a', { text: 'Check', autoSubmit: false, image });
  const calls = [];
  completeDictation(drafts, 'a', 'logs', {
    draft: drafts.get('a'),
    send: async (...args) => { calls.push(args); throw new Error('lost connection'); },
  });
  await Promise.resolve();
  assert.deepEqual(calls, [['Check logs', false, image]]);
  assert.equal(drafts.get('a').text, 'Check logs');
  assert.equal(drafts.get('a').image, image);
  assert.equal(drafts.get('a').failed, true);
});

test('empty results, overflows, late attachments and draft-only stops never send', () => {
  const drafts = new PromptDrafts();
  drafts.update('a', { text: 'before' });
  const calls = [];
  const action = { draft: drafts.get('a'), send: async (...args) => { calls.push(args); } };
  assert.equal(completeDictation(drafts, 'a', '  ', action), 'empty');
  assert.equal(completeDictation(drafts, 'a', 'x'.repeat(8000), action), 'full');
  assert.equal(drafts.get('a').text, 'before');
  drafts.attach('a', { fingerprint: 'late' });
  completeDictation(drafts, 'a', 'after', action);
  assert.equal(drafts.get('a').text, 'before after');
  completeDictation(drafts, 'a', 'offline', 'draft');
  assert.equal(drafts.get('a').text, 'before after offline');
  assert.deepEqual(calls, []);
});
