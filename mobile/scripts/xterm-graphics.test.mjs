import assert from 'node:assert/strict';
import test from 'node:test';
import { XTERM_HTML } from '../src/lib/xtermHtml.ts';

function element(tag) {
  return {
    tag, style: {}, children: [],
    get firstChild() { return this.children[0]; },
    appendChild(child) { this.children.push(child); },
    replaceChildren(...children) { this.children = children; },
  };
}

// Run the actual generated WebView script with a minimal viewport.
function bootstrap() {
  const script = [...XTERM_HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
  const screen = element('screen');
  const window = { addEventListener() {} };
  const document = { addEventListener() {}, getElementById() {}, createElement: element };
  let term;
  class Terminal {
    element = { querySelector: () => screen };
    buffer = { active: { baseY: 0, viewportY: 0 } };
    open() { term = this; }
    resize(cols, rows) { this.cols = cols; this.rows = rows; this.resizeHandler(); }
    onScroll(callback) { (this.scrollHandlers ??= []).push(callback); }
    onResize(callback) { this.resizeHandler = callback; }
    onRender() {}
    write(data) { this.frame = data; }
  }
  new Function('window', 'document', 'Terminal', script)(window, document, Terminal);
  const render = window.__kittyRender;
  render({ type: 'render', cols: 100, rows: 40, ansi: 'hello' });
  return { render, term, layer: screen.firstChild };
}

const image = { x: 10, y: 2.5, width: 20, height: 5, png: 'iVBORw0KGgo=' };

test('graphics track fractional cells, scrolling and resizing without rewriting the text', () => {
  const { render, term, layer } = bootstrap();
  const firstFrame = term.frame;
  render({ type: 'graphics', image });
  assert.equal(term.frame, firstFrame);
  const img = layer.firstChild;
  assert.equal(img.src, 'data:image/png;base64,' + image.png);
  assert.equal(img.style.left, '10%');
  assert.equal(img.style.top, '6.25%');
  assert.equal(img.style.width, '20%');
  assert.equal(img.style.height, '12.5%');
  term.buffer.active.baseY = 5;
  term.scrollHandlers[0]();
  assert.equal(img.style.top, '18.75%');
  render({ type: 'render', ansi: 'updated text', cols: 200, rows: 40 });
  assert.equal(layer.firstChild, img);
  assert.equal(img.style.left, '5%');
  assert.equal(img.style.width, '10%');
  render({ type: 'graphics', image: null });
  assert.equal(layer.children.length, 0);
});

test('invalid geometry clears a previous image and cannot load an external URL', () => {
  const { render, layer } = bootstrap();
  render({ type: 'graphics', image });
  render({ type: 'graphics', image: { ...image, png: 'https://example.org/' } });
  assert.ok(layer.firstChild.src.startsWith('data:image/png;base64,'));
  render({ type: 'graphics', image: { ...image, width: -5 } });
  assert.equal(layer.children.length, 0);
});

test('Kitty placeholder marks consume exactly one cell in live and history text', () => {
  const { render, term } = bootstrap();
  for (const scrollToBottom of [false, true]) {
    render({ type: 'render', ansi: 'A\u{10eeee}\u0305\u030d\u1dd9\u{10eeee}B e\u0301', scrollToBottom });
    assert.ok(term.frame.includes('A  B e\u0301'));
  }
});
