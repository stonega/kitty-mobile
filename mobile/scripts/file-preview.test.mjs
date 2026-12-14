import assert from 'node:assert/strict';
import test from 'node:test';
import { fileLinks, parseTarget, readerLines, systemFile } from '../src/lib/fileLinks.ts';
import {
  localName,
  openFile,
  readDocument,
  pageSize,
  inlineImage,
  release,
} from '../src/lib/preview/client.ts';
import { previewPage } from '../src/lib/preview/page.ts';
import {
  AccessRequired,
  readAccess,
  requestAccess,
  requestStatus,
  revoke,
} from '../src/lib/preview/access.ts';

test('terminal paths preserve exact ranges and parse line/column suffixes', () => {
  const line = '截图：./报告.png，see "dir/one two.jpg" and app.ts:23:4, (go/main.go#L9)';
  const links = fileLinks(line);
  assert.deepEqual(
    links.map((h) => line.slice(h.start, h.end)),
    ['./报告.png', 'dir/one two.jpg', 'app.ts:23:4', 'go/main.go#L9'],
  );
  assert.deepEqual(
    links.map((h) => parseTarget(h.target)),
    [
      { path: './报告.png' },
      { path: 'dir/one two.jpg' },
      { path: 'app.ts', line: 23, column: 4 },
      { path: 'go/main.go', line: 9, column: 1 },
    ],
  );
  assert.equal(fileLinks('file ../dir/my\\ file.md')[0].target, '../dir/my file.md');
  assert.equal(parseTarget('file:///tmp/my%20file.png').path, '/tmp/my file.png');
  assert.equal(parseTarget('file://localhost/tmp/%25.md').path, '/tmp/%.md');
  assert.equal(parseTarget('./a%20b').path, './a%20b');
});

test('terminal and Reader recognize files handled by system viewers without capturing web links', () => {
  const line = '"年度 报告.PDF" book.epub x.7z legacy.doc video.avi ./blob.unknown https://example.org/x.pdf';
  const names = ['年度 报告.PDF', 'book.epub', 'x.7z', 'legacy.doc', 'video.avi', './blob.unknown'];
  for (const hits of [fileLinks(line), readerLines(line, (s) => s)[0].links]) {
    assert.deepEqual(
      hits.map((hit) => hit.target),
      names,
    );
    assert.deepEqual(
      hits.map((hit) => line.slice(hit.start, hit.end)),
      names,
    );
  }
  for (const name of names.slice(0, -1)) assert.equal(systemFile(name), true, name);
  for (const name of ['a.md', 'doc.pdf.ts', 'x.docx', 'x.jpg', 'v.mp4', 'data.zip']) {
    assert.equal(systemFile(name), false, name);
  }
});

test('temporary copies use a safe local basename and preserve the extension', () => {
  assert.equal(localName('/secret/年度 报告.pdf'), '年度 报告.pdf');
  assert.equal(localName('/project/..%2fraw#1?:\\file.7z'), '.._2fraw_1___file.7z');
  for (const name of ['', '/dir/', '/dir/.', '/dir/..']) assert.throws(() => localName(name), /invalid/);
});

test('no remote URLs, arbitrary schemes, controls, or ambiguous file authorities', () => {
  for (const value of [
    'https://host/doc.md',
    'file://elsewhere/path.md',
    'file:////etc/passwd',
    'javascript:alert(1)',
    '//host/file.jpg',
    'file:///%00.png',
    'file:///a%',
    'a\nb',
  ]) {
    assert.equal(parseTarget(value), null, value);
  }
  assert.deepEqual(fileLinks('https://example.org/x.png ssh://host/home/file.ts'), []);
});

test('Reader preserves explicit OSC targets and does not follow the display label', () => {
  const strip = (s) => s.replace(/\x1b\][^\x1b\x07]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[\d+m/g, '');
  for (const end of ['\x07', '\x1b\\']) {
    const [row] = readerLines(
      'a \x1b]8;id=1;file:///real.md' + end + '\x1b[34m./label.png\x1b[0m\x1b]8;;' + end + ' after.txt',
      strip,
    );
    assert.equal(row.text, 'a ./label.png after.txt');
    assert.deepEqual(
      row.links.map((x) => x.target),
      ['file:///real.md', 'after.txt'],
    );
    assert.deepEqual(
      row.links.map((x) => row.text.slice(x.start, x.end)),
      ['./label.png', 'after.txt'],
    );
  }
});

test('offline viewer code parses, loading optional engines only when requested', () => {
  for (const [charts, sql] of [
    [false, false],
    [true, false],
    [false, true],
  ]) {
    const page = previewPage({ isDark: true }, charts, sql);
    const scripts = [...page.matchAll(/<script nonce="km">([\s\S]*?)<\/script>/g)];
    assert.equal(scripts.length, 2);
    for (const [, code] of scripts) new Function(code);
    assert.ok(page.includes("default-src 'none'"));
    assert.equal(!!scripts[0][1].trim(), charts || sql);
  }
});

const ctx = {
  base: 'http://127.0.0.1:8787',
  socket: '/tmp/test',
  id: 1,
  pid: 2,
  cwd: '/tmp/work',
  token: 'demo-test-token',
};
const file = { id: '1234567890abcdef'.repeat(2), path: '/tmp/work/one.ts', size: 3, kind: 'code' };
const { signal } = new AbortController();

test('system formats do not fetch file contents until the user requests a copy', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('sample'));
  for (const info of [
    { ...file, kind: 'unsupported', path: 'report.pdf' },
    { ...file, kind: 'unsupported', path: 'file.unknown' },
    { ...file, path: 'legacy.XLS' },
    { ...file, path: 'video.avi', size: 2 ** 32 },
  ]) {
    await assert.rejects(readDocument(ctx, info, signal), /unsupported/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('unknown binary data offers system viewing while unknown text still opens inline', async (t) => {
  const info = { ...file, path: '/project/blob.unknown' };
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array([255, 254, 171])));
  await assert.rejects(readDocument(ctx, info, signal), /unsupported/);
  fetch.mock.mockImplementation(async () => new Response('abc'));
  assert.equal((await readDocument(ctx, info, signal)).text, 'abc');
  assert.equal((await readDocument(ctx, file, signal)).text, 'abc');
});

test('a blocked preview or inline image can never submit an access request by itself', async (t) => {
  const choices = [
    { path: file.path, kind: 'file', label: 'file' },
    { path: ctx.cwd, kind: 'directory', label: 'project' },
  ];
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options.method]);
    return Response.json({ error: 'access_required', choices }, { status: 403 });
  });
  await assert.rejects(openFile(ctx, { path: 'one.ts' }, signal), (err) => {
    assert.ok(err instanceof AccessRequired);
    assert.deepEqual(err.choices, choices);
    return true;
  });
  await assert.rejects(inlineImage(ctx, file, 'sibling.png', signal), AccessRequired);
  assert.deepEqual(calls, Array(2).fill([ctx.base + '/api/preview/open', 'POST']));
});

test('access management uses authenticated native requests and sends only the selected scope', async (t) => {
  const choice = { kind: 'directory', path: ctx.cwd, label: 'project' };
  const pending = { ...choice, id: file.id, persistent: true, status: 'pending', deadline: 123 };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(!url.includes(ctx.token));
    assert.equal(options.headers.Authorization, 'Bearer ' + ctx.token);
    calls.push([options.method, url.slice(ctx.base.length + '/api/preview/'.length), options.body]);
    if (url.endsWith('/access')) return Response.json({ policy: 'ask', roots: [], grants: [], pending });
    if (url.includes('/grants/')) return new Response(null, { status: 204 });
    return Response.json(options.method === 'DELETE' ? { ...pending, status: 'cancelled' } : pending);
  });
  await assert.rejects(requestStatus(ctx, '../open', true), /invalid/);
  await assert.rejects(readAccess({ ...ctx, base: 'http://public.example.org' }), /secure/);
  await assert.rejects(revoke(ctx, 'bad'), /invalid/);
  assert.deepEqual(await requestAccess(ctx, choice, true), pending);
  assert.deepEqual((await readAccess(ctx)).pending, pending);
  assert.equal((await requestStatus(ctx, file.id)).status, 'pending');
  assert.equal((await requestStatus(ctx, file.id, true)).status, 'cancelled');
  await revoke(ctx, file.id);
  assert.deepEqual(calls, [
    ['POST', 'requests', JSON.stringify({ kind: 'directory', path: ctx.cwd, persistent: true })],
    ['GET', 'access', undefined],
    ['GET', 'requests/' + file.id, undefined],
    ['DELETE', 'requests/' + file.id, undefined],
    ['DELETE', 'grants/' + file.id, undefined],
  ]);
});

test('only the native client receives credentials and child paths use the parent reference', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options]);
    return Response.json(file);
  });
  const opened = await openFile(ctx, { path: 'one.ts', line: 5 }, signal, 'parent');
  const body = JSON.parse(calls[0][1].body);
  assert.deepEqual(body, {
    path: 'one.ts',
    socket: ctx.socket,
    id: 1,
    pid: 2,
    cwd: ctx.cwd,
    parent: 'parent',
  });
  release(ctx, opened);
  assert.equal(calls[1][1].method, 'DELETE');
  for (const [url, options] of calls) {
    assert.ok(!url.includes(ctx.token));
    assert.equal(options.headers.Authorization, 'Bearer ' + ctx.token);
  }
  await assert.rejects(
    openFile({ ...ctx, base: 'http://public.example.org' }, { path: 'one.ts' }, signal),
    /secure/,
  );
  for (const raw of [
    '/secret.png',
    'https://example.org/p.png',
    'data:text/plain,foo',
    'file:///private/img.png',
    '%2Fprivate.jpg',
    '../../.env',
  ]) {
    assert.equal(await inlineImage(ctx, file, raw, signal), undefined);
  }
  assert.equal(calls.length, 2);
});

test('byte-range pages do not lose a UTF-8 code point across the boundary', async (t) => {
  const text = 'a'.repeat(pageSize - 1) + '测试';
  const bytes = new TextEncoder().encode(text);
  const info = { ...file, size: bytes.length };
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    const [, start, end] = headers.Range.match(/bytes=(\d+)-(\d+)/);
    return new Response(bytes.slice(+start, +end + 1), { status: 206 });
  });
  const a = await readDocument(ctx, info, signal);
  const b = await readDocument(ctx, info, signal, a.next);
  assert.equal(a.next, pageSize - 1);
  assert.equal(a.text + b.text, text);
});

test('reject changed and binary content, refuse oversized rich documents before fetching', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 409 }));
  await assert.rejects(
    readDocument(ctx, { ...file, size: 10 * 1024 * 1024, kind: 'sqlite' }, signal),
    /limit/,
  );
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(readDocument(ctx, file, signal), /changed/);
  fetch.mock.mockImplementation(async () => new Response(new Uint8Array([0, 20, 40])));
  await assert.rejects(readDocument(ctx, file, signal), /unsupported/);
});
