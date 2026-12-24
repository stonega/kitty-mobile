import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fileLinks,
  parseTarget,
  parseTerminalTarget,
  readerLines,
  systemFile,
} from '../src/lib/fileLinks.ts';
import {
  isEditableFile,
  listDirectory,
  localName,
  maxEditSize,
  openFile,
  readDocument,
  readTextForEdit,
  pageSize,
  inlineImage,
  release,
  safeDecodePath,
  saveFile,
} from '../src/lib/preview/client.ts';
import {
  applyEditorChange,
  createEditorHistory,
  insertEditorToken,
  MAX_EDITOR_HISTORY,
  redoEditorChange,
  undoEditorChange,
} from '../src/lib/preview/textEditorState.ts';
import { previewPage } from '../src/lib/preview/page.ts';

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

test('system files stay separate from web links ending in file extensions', () => {
  const line = '"年度 报告.PDF" book.epub x.7z legacy.doc video.avi ./blob.unknown https://example.org/x.pdf';
  const names = ['年度 报告.PDF', 'book.epub', 'x.7z', 'legacy.doc', 'video.avi', './blob.unknown'];
  const reader = readerLines(line, (s) => s)[0].links;
  assert.deepEqual(reader.map(h => h.target), [...names, 'https://example.org/x.pdf']);
  assert.equal(parseTarget(reader.at(-1).target), null);
  for (const hits of [fileLinks(line), reader.slice(0, -1)]) {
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

function stripLinkAnsi(s) {
  return s.replace(/\x1b\][^\x1b\x07]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[\d*m/g, '');
}

test('Reader preserves explicit OSC targets and does not follow the display label', () => {
  for (const end of ['\x07', '\x1b\\']) {
    const [row] = readerLines(
      'a \x1b]8;id=1;file:///real.md' + end + '\x1b[34m./label.png\x1b[0m\x1b]8;;' + end + ' after.txt',
      stripLinkAnsi,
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

test('terminal and Reader keep the web destination behind an OSC 8 label', () => {
  const url = 'https://sw.kovidgoyal.net/kitty/kittens/panel/?lang=zh#usage';
  for (const terminator of ['\x07', '\x1b\\']) {
    const [row] = readerLines(
      '请看 \x1b]8;;' + url + terminator + '\x1b[4mKitty 官方文档\x1b]8;;' + terminator + '\x1b[24m。',
      stripLinkAnsi,
    );
    assert.equal(row.text, '请看 Kitty 官方文档。');
    assert.equal(row.links.length, 1);
    const { start, end, target } = row.links[0];
    assert.equal(row.text.slice(start, end), 'Kitty 官方文档');
    assert.deepEqual(parseTerminalTarget(target), { url });
    assert.equal(parseTarget(target), null);
  }
});

test('terminal links distinguish web URLs from files and reject unsafe destinations', () => {
  const url = 'http://example.org:8080/doc.md#L12';
  assert.deepEqual(parseTerminalTarget(url), { url });
  assert.deepEqual(parseTerminalTarget('file:///tmp/doc.md#L12'), {
    path: '/tmp/doc.md', line: 12, column: 1,
  });
  for (const value of [
    'javascript:alert(1)',
    'intent://host',
    'data:text/plain,example',
    'file://remote/a',
    '//example.org',
    'https:///example.org',
    'https://',
    'https://host:99999',
    'https://trusted.example@other.example/',
    'https://example.org\\other',
    'https://example.org/\na',
    'https://example.org/' + 'x'.repeat(4096),
  ]) {
    assert.equal(parseTerminalTarget(value), null, value);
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

test('a legacy bridge requiring approval prompts an update without retrying', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options.method]);
    return Response.json({ error: 'access_required' }, { status: 403 });
  });
  await assert.rejects(openFile(ctx, { path: 'one.ts' }, signal), /upgrade/);
  await assert.rejects(inlineImage(ctx, file, 'sibling.png', signal), /upgrade/);
  assert.deepEqual(calls, Array(2).fill([ctx.base + '/api/preview/open', 'POST']));
});

test('a file opens directly with a single authenticated request', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, ctx.base + '/api/preview/open');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer ' + ctx.token);
    assert.deepEqual(JSON.parse(options.body), {
      path: file.path,
      socket: ctx.socket,
      id: ctx.id,
      pid: ctx.pid,
      cwd: ctx.cwd,
    });
    return Response.json(file);
  });
  assert.deepEqual(await openFile(ctx, { path: file.path }, signal), file);
  assert.equal(fetch.mock.callCount(), 1);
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

test('directory listing authenticates, validates response, and prompts upgrade on legacy bridge', async (t) => {
  const listing = {
    path: '/tmp/work',
    cwd: '/tmp/work',
    parent: '/tmp',
    entries: [{ name: 'README.md', path: '/tmp/work/README.md', is_dir: false, kind: 'markdown', size: 12, modified: 1 }],
  };
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, ctx.base + '/api/preview/list');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer ' + ctx.token);
    assert.deepEqual(JSON.parse(options.body), {
      path: '',
      socket: ctx.socket,
      id: ctx.id,
      pid: ctx.pid,
      cwd: ctx.cwd,
    });
    return Response.json(listing);
  });
  assert.deepEqual(await listDirectory(ctx, '', signal), listing);

  fetch.mock.mockImplementation(async () => new Response('not found', { status: 404 }));
  await assert.rejects(listDirectory(ctx, '', signal), /upgrade/);
  await assert.rejects(
    listDirectory({ ...ctx, base: 'http://public.example.org' }, '', signal),
    /secure/,
  );
});

test('editable file detection, full text read, and optimistic save handle limits and conflicts', async (t) => {
  assert.equal(isEditableFile({ kind: 'markdown', path: '/tmp/work/README.md', size: 100 }), true);
  assert.equal(isEditableFile({ kind: 'code', path: '/tmp/work/app.ts', size: maxEditSize }), true);
  assert.equal(isEditableFile({ kind: 'code', path: '/tmp/work/big.ts', size: maxEditSize + 1 }), false);
  assert.equal(isEditableFile({ kind: 'code', path: '/tmp/work/report.pdf', size: 100 }), false);
  assert.equal(isEditableFile({ kind: 'image', path: '/tmp/work/a.png', size: 100 }), false);

  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('hello world\n'));
  assert.equal(await readTextForEdit(ctx, file, signal), 'hello world\n');

  fetch.mock.mockImplementation(async () => new Response(new Uint8Array([0, 65, 66])));
  await assert.rejects(readTextForEdit(ctx, file, signal), /unsupported/);

  const updated = { ...file, size: 11, modified: 2000, version: 'v2' };
  fetch.mock.mockImplementation(async (url, options) => {
    assert.equal(url, ctx.base + '/api/preview/save');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer ' + ctx.token);
    assert.deepEqual(JSON.parse(options.body), {
      path: file.path,
      socket: ctx.socket,
      id: ctx.id,
      pid: ctx.pid,
      cwd: ctx.cwd,
      version: 'v1',
      content: 'hello world',
    });
    return Response.json(updated);
  });
  assert.deepEqual(await saveFile(ctx, file.path, 'hello world', signal, 'v1'), updated);

  fetch.mock.mockImplementation(async () => Response.json({ error: 'changed' }, { status: 409 }));
  await assert.rejects(saveFile(ctx, file.path, 'hello world', signal, 'v1'), /changed/);

  await assert.rejects(saveFile(ctx, file.path, 'a'.repeat(maxEditSize + 1), signal, 'v1'), /limit/);
});

test('safeDecodePath and inlineImage handle literal percent signs without throwing URIError', async (t) => {
  assert.equal(safeDecodePath('100%_coverage.png'), '100%_coverage.png');
  assert.equal(safeDecodePath('sub/my%20chart.png'), 'sub/my chart.png');
  assert.equal(safeDecodePath('discount_50%.md'), 'discount_50%.md');

  const openedPaths = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/api/preview/open')) {
      const body = JSON.parse(options.body);
      openedPaths.push(body.path);
      return Response.json({ ...file, path: '/tmp/work/' + body.path, kind: 'image', size: 3 });
    }
    if (options?.method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    return new Response(new Uint8Array([1, 2, 3]));
  });

  const dataUri = await inlineImage(ctx, file, '100%_coverage.png', signal);
  assert.equal(dataUri, 'data:image/png;base64,AQID');
  assert.deepEqual(openedPaths, ['100%_coverage.png']);
});

test('text editor history updates are pure, bounded, and insertEditorToken honors bracket offset', () => {
  let state = createEditorHistory('hello');
  // Pure reducers return identical results when invoked twice (StrictMode safety).
  const once = applyEditorChange(state, 'hello world');
  const twice = applyEditorChange(state, 'hello world');
  assert.deepEqual(once, twice);
  assert.equal(once.undoStack.length, 1);

  state = applyEditorChange(once, 'hello world!');
  state = undoEditorChange(state);
  assert.equal(state.draft, 'hello world');
  assert.deepEqual(state.undoStack, ['hello']);
  assert.deepEqual(state.redoStack, ['hello world!']);

  state = redoEditorChange(state);
  assert.equal(state.draft, 'hello world!');
  assert.deepEqual(state.undoStack, ['hello', 'hello world']);
  assert.deepEqual(state.redoStack, []);

  // Bound undo history to MAX_EDITOR_HISTORY entries.
  let bounded = createEditorHistory('v0');
  for (let i = 1; i <= MAX_EDITOR_HISTORY + 10; i++) {
    bounded = applyEditorChange(bounded, `v${i}`);
  }
  assert.equal(bounded.undoStack.length, MAX_EDITOR_HISTORY);
  assert.equal(bounded.undoStack[0], 'v10');

  // Quick-token insertion honors bracket cursor offset and replaces selected text.
  assert.deepEqual(insertEditorToken('fn', { start: 2, end: 2 }, '()', 1), {
    text: 'fn()',
    cursor: 3,
  });
  assert.deepEqual(insertEditorToken('let x = old;', { start: 8, end: 11 }, '{}', 1), {
    text: 'let x = {};',
    cursor: 9,
  });
  assert.deepEqual(insertEditorToken('abc', { start: 1, end: 1 }, '  '), {
    text: 'a  bc',
    cursor: 3,
  });
});
