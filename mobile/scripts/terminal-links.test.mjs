import assert from 'node:assert/strict';
import test from 'node:test';
import { Terminal as XTerm } from '@xterm/xterm/lib/xterm.mjs';
import { XTERM_HTML } from '../src/lib/xtermHtml.ts';
import { readerLines, terminalLinks, validLinks } from '../src/lib/fileLinks.ts';
import { desktopLink } from '../src/lib/development.ts';

const url = 'https://example.org/kitty?lang=zh#usage';
const osc = (label, target = url) => '\x1b]8;id=docs;' + target + '\x1b\\' + label + '\x1b]8;;\x1b\\';
const strip = text => text.replace(/\x1b\][^\x1b\x07]*(?:\x07|\x1b\\)/g, '');

test('detect plain URLs, developer services and dotfiles without treating commands as paths', () => {
  const text = '详见：https://example.org/a_(b)。 (http://localhost:8080/docs) localhost:3000 .env.local .gitignore /help /model';
  const hits = terminalLinks(text);
  assert.deepEqual(hits.map(h => h.target), [
    'https://example.org/a_(b)', 'http://localhost:8080/docs', 'http://localhost:3000', '.env.local', '.gitignore',
  ]);
  assert.equal(text.slice(hits[2].start, hits[2].end), 'localhost:3000');
  const mixed = '请打开src/app.ts:16 看看，参见https://example.org/guide。';
  assert.deepEqual(terminalLinks(mixed).map(h => mixed.slice(h.start, h.end)),
    ['src/app.ts:16', 'https://example.org/guide']);
  assert.equal(terminalLinks('"请打开src/app.ts"')[0].target, '请打开src/app.ts');
  assert.deepEqual(terminalLinks('https://name@host/file.md ssh://host/foo.ts'), []);
  assert.deepEqual(terminalLinks('README.md', [{ start: 0, end: 9, target: 'javascript:evil' }]), []);
});

test('the Reader carries OSC targets across hard breaks and deduplicates the list', () => {
  const rows = readerLines(osc('Kitty\n官方文档') + ' ' + url, strip);
  assert.deepEqual(rows.map(r => r.links.map(l => l.target)), [[url], [url, url]]);
  const link = { label: 'Kitty 官方文档', target: url };
  assert.deepEqual(validLinks([link, null, { label: 'bad', target: 'intent://bad' }, { ...link, label: url }]), [link]);
});

test('desktop routes preserve the path and cannot change the relay origin', () => {
  for (const host of ['localhost', '127.0.0.1', '0.0.0.0', '[::1]']) {
    assert.deepEqual(desktopLink(new URL('http://' + host + ':5173/docs/?id=7#more')),
      { port: 5173, path: '/docs/?id=7#more' });
  }
  assert.equal(desktopLink(new URL('http://localhost.example.org:5173/')), null);
  assert.equal(desktopLink(new URL('http://localhost:5173//other.org')).port, null);
  assert.equal(desktopLink(new URL('https://localhost:5173')).port, null);
});

// Exercise the actual bundled browser handlers with the real xterm parser and
// buffer. The DOM here only supplies a fixed grid, event listeners and a clock.
function terminal(t) {
  const script = [...XTERM_HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
  const events = {};
  const messages = [];
  const layers = [];
  const screen = {
    appendChild: child => layers.push(child),
    contains: node => node === screen,
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 240, height: 120 }),
  };
  const window = {
    addEventListener() {},
    ReactNativeWebView: { postMessage(data) {
      const message = JSON.parse(data);
      if (message.type === 'links') messages.push(message);
    } },
  };
  const document = {
    getElementById() {},
    createElement: () => ({ style: {}, replaceChildren(child) { this.items = child.items; } }),
    createDocumentFragment: () => ({ items: [], append(item) { this.items.push(item); } }),
    addEventListener(type, fn) { events[type] = fn; },
  };
  let frame, timer, draw;
  class Terminal extends XTerm {
    open() { t.after(() => this.dispose()); }
    get element() { return { querySelector: () => screen }; }
    hasSelection() { return false; }
    write(data, done) {
      frame = new Promise(resolve => super.write(data, () => { done(); resolve(); }));
    }
  }
  new Function('window', 'document', 'Terminal', 'requestAnimationFrame', 'setTimeout', 'clearTimeout', script)(
    window, document, Terminal, fn => { draw = fn; }, fn => { timer = fn; }, () => { timer = undefined; },
  );
  function pointer(type, x = 9, y = 6) {
    events[type]({ target: screen, clientX: x, clientY: y, isPrimary: true, button: 0, pointerId: 1 });
  }
  return {
    messages, pointer,
    render: async ansi => {
      window.__kittyRender({ type: 'render', ansi, cols: 40, rows: 10 });
      await frame;
      draw();
    },
    marks: () => layers.at(-1).items,
    list: () => window.__kittyRender({ type: 'links' }),
    hold: () => timer?.(),
    tap(x, y) { pointer('pointerdown', x, y); pointer('pointerup', x, y); },
  };
}

test('a changing live frame never retargets a tap or hold', async t => {
  const s = terminal(t);
  await s.render('first.ts');
  s.pointer('pointerdown');
  await s.render('second.ts');
  s.pointer('pointerup');
  await s.render(osc('Docs'));
  s.pointer('pointerdown');
  await s.render(osc('Docs', 'https://other.example/'));
  s.hold();
  s.pointer('pointerup');
  assert.deepEqual(s.messages, []);
  s.pointer('pointerdown');
  await s.render(osc('Docs', 'https://other.example/') + '\nnew output');
  s.pointer('pointerup');
  assert.equal(s.messages[0].links[0].target, 'https://other.example/');
});

test('marks, hit testing and the list agree on OSC, wide characters and soft wraps', async t => {
  const s = terminal(t);
  await s.render(osc('A') + '\n./文件\nLICENSE\n' + ' '.repeat(36) + 'src/file.ts\n' + osc('bad.md', 'javascript:bad'));
  assert.equal(s.marks().length, 5);
  assert.match(s.marks()[1].style.cssText, /width:36px/);
  s.list();
  assert.deepEqual(s.messages.shift().links.map(l => l.target), [url, './文件', 'LICENSE', 'src/file.ts']);
  s.tap(3, 6);
  s.tap(33, 18);
  s.tap(9, 54);
  assert.deepEqual(s.messages.map(m => m.links[0].target), [url, './文件', 'src/file.ts']);
});

test('nearby choices, movement at release, cancellation and long press are mutually exclusive', async t => {
  const s = terminal(t);
  await s.render('first.ts\nsecond.ts');
  s.tap(9, 12);
  assert.equal(s.messages[0].mode, 'nearby');
  assert.deepEqual(s.messages.shift().links.map(l => l.target), ['first.ts', 'second.ts']);
  s.pointer('pointerdown');
  s.pointer('pointerup', 9, 18);
  s.pointer('pointerdown');
  s.pointer('pointercancel');
  s.hold();
  s.pointer('pointerdown');
  s.hold();
  s.pointer('pointerup');
  assert.deepEqual(s.messages.map(m => m.mode), ['menu']);
});
