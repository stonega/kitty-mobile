import assert from 'node:assert/strict';
import test from 'node:test';
import { draftKey, hasDraft, PromptDrafts } from '../src/lib/promptDrafts.ts';
import { sendWindowImage, sendWindowText } from '../src/lib/api.ts';

const win = { id: 7, pid: 42 };
const a = draftKey('work', '/tmp/kitty-a', win);
const b = draftKey('work', '/tmp/kitty-b', win);
const image = { source: 'clipboard', fingerprint: 'img-1', dataBase64: 'YQ==', mimeType: 'image/png', previewUri: 'data:image/png;base64,YQ==' };

test('drafts follow the window across title and route changes, not across profiles, sockets or PIDs', () => {
  const drafts = new PromptDrafts();
  const before = drafts.snapshot();
  drafts.update(a, { text: ' 你好\nworld ', autoSubmit: false });
  drafts.attach(a, image);
  assert.equal(before.size, 0);
  assert.equal(drafts.get(draftKey('work', '/tmp/kitty-a', { ...win, title: 'new title' })).text, ' 你好\nworld ');
  assert.equal(drafts.get(a).autoSubmit, false);
  assert.equal(drafts.get(a).image, image);
  for (const key of [b, draftKey('home', '/tmp/kitty-a', win),
    draftKey('work', '/tmp/kitty-a', { ...win, pid: 99 }),
    draftKey('work', '/tmp/kitty-a', { ...win, id: 8 })]) {
    assert.equal(hasDraft(drafts.get(key)), false);
    assert.equal(drafts.get(key).autoSubmit, true);
  }
});

test('automatic clipboard preview is offered once, never replaces a gallery draft, and can be explicitly pasted', () => {
  const drafts = new PromptDrafts();
  drafts.attach(a, image, true);
  drafts.attach(b, image, true);
  assert.equal(drafts.get(b).image, null);
  drafts.update(a, { image: null });
  drafts.attach(a, image, true);
  assert.equal(drafts.snapshot().size, 0);
  const gallery = { ...image, source: 'gallery', fingerprint: 'picked' };
  drafts.attach(b, gallery);
  drafts.attach(b, { ...image, fingerprint: 'new' }, true);
  assert.equal(drafts.get(b).image, gallery);
  drafts.attach(b, image);
  assert.equal(drafts.get(b).image, image);
});

test('one pending request per window, with independent edits and immutable snapshots', async () => {
  const drafts = new PromptDrafts();
  drafts.update(a, { text: 'first', image });
  const sent = drafts.get(a);
  const requests = [];
  const { promise, resolve } = Promise.withResolvers();
  const deliver = (...args) => { requests.push(args); return promise; };
  const sending = drafts.send(a, sent, deliver);
  await drafts.send(a, sent, deliver);
  await drafts.send(a, drafts.get(a), deliver);
  assert.deepEqual(requests, [['first', true, image]]);
  assert.equal(drafts.get(a).text, 'first');
  drafts.update(a, { text: 'new edit' });
  drafts.update(b, { text: 'other' });
  resolve();
  await sending;
  assert.equal(drafts.get(a).text, 'new edit');
  assert.equal(drafts.get(a).image, null);
  assert.equal(drafts.get(b).text, 'other');
  assert.equal(sent.text, 'first');
});

test('unconfirmed sends retain caption, image and insert mode until a successful manual retry', async () => {
  const drafts = new PromptDrafts();
  drafts.update(a, { text: 'caption', image, autoSubmit: false });
  await drafts.send(a, drafts.get(a), async () => { throw new Error('lost connection'); });
  assert.equal(drafts.get(a).failed, true);
  assert.equal(drafts.get(a).sending, null);
  const requests = [];
  await drafts.send(a, drafts.get(a), async (...args) => { requests.push(args); });
  assert.deepEqual(requests, [['caption', false, image]]);
  assert.equal(hasDraft(drafts.get(a)), false);
  assert.equal(drafts.get(a).autoSubmit, false);
  assert.equal(drafts.get(a).failed, false);
});

test('quick commands do not consume unrelated drafts or attach their images', async () => {
  const drafts = new PromptDrafts();
  drafts.update(a, { text: 'unrelated', image });
  const requests = [];
  const deliver = async (...args) => { requests.push(args); };
  await drafts.send(a, drafts.get(a), deliver, '/help');
  assert.deepEqual(requests, [['/help', true, null]]);
  assert.equal(drafts.get(a).text, 'unrelated');
  drafts.update(a, { text: '/help' });
  await drafts.send(a, drafts.get(a), deliver, '/help');
  assert.equal(drafts.get(a).text, '');
  assert.equal(drafts.get(a).image, image);
});

test('removal releases attachments and ignores late results, even for a reused key', async () => {
  const drafts = new PromptDrafts();
  const other = draftKey('work-2', '/tmp/kitty-a', win);
  drafts.update(other, { text: 'other' });
  drafts.update(a, { text: 'first', image });
  const old = Promise.withResolvers();
  const pending = drafts.send(a, drafts.get(a), () => old.promise);
  drafts.clearProfile('work');
  assert.deepEqual([...drafts.snapshot().keys()], [other]);
  drafts.update(a, { text: 'first' });
  const current = Promise.withResolvers();
  const sending = drafts.send(a, drafts.get(a), () => current.promise);
  old.resolve();
  await pending;
  assert.ok(drafts.get(a).sending);
  drafts.discard(a);
  current.reject(new Error('timeout'));
  await sending;
  assert.deepEqual([...drafts.snapshot().keys()], [other]);
});

const cfg = { url: 'http://localhost:8787/', token: 'test-only' };

test('bridge requests address the exact window and require a positive acknowledgement', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push([url, init.method, init.headers.Authorization, JSON.parse(init.body)]);
    return Response.json({ ok: true, bytes: 1 });
  });
  await sendWindowText(cfg, '/tmp/kitty-a', 7, 'one\ntwo', false);
  await sendWindowImage(cfg, '/tmp/kitty-a', 7, { dataBase64: 'YQ==', caption: 'test', submit: true });
  assert.deepEqual(requests, [
    ['http://localhost:8787/api/window/text', 'POST', 'Bearer test-only',
      { socket: '/tmp/kitty-a', id: 7, text: 'one\ntwo', submit: false, bracketed_paste: 'auto' }],
    ['http://localhost:8787/api/window/image', 'POST', 'Bearer test-only',
      { socket: '/tmp/kitty-a', id: 7, data_base64: 'YQ==', caption: 'test', submit: true }],
  ]);
});

test('HTTP errors, a portal response and missing acknowledgements do not clear or replay a prompt', async (t) => {
  const responses = [Response.json({}, { status: 502 }), new Response('<html>'), Response.json({}), Response.json({ ok: false })];
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => responses.shift());
  const drafts = new PromptDrafts();
  drafts.update(a, { text: 'run' });
  for (let i = 1; i <= 4; i++) {
    await drafts.send(a, drafts.get(a), (text, submit) => sendWindowText(cfg, '/tmp/kitty-a', 7, text, submit));
    assert.equal(drafts.get(a).text, 'run');
    assert.equal(drafts.get(a).failed, true);
    assert.equal(fetchMock.mock.callCount(), i);
  }
});
