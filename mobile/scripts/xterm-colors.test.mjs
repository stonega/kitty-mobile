import assert from 'node:assert/strict';
import test from 'node:test';
import { Terminal as XTerm } from '@xterm/xterm/lib/xterm.mjs';
import { XTERM_HTML } from '../src/lib/xtermHtml.ts';

// Exercise the WebView bootstrap without mounting a browser renderer.
function renderFrame(ansi, scrollToBottom = false) {
  const script = [...XTERM_HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
  const window = { addEventListener() {} };
  const document = { addEventListener() {}, getElementById() {} };
  let frame;
  class Terminal {
    open() {}
    resize() {}
    write(data) { frame = data; }
  }
  new Function('window', 'document', 'Terminal', script)(window, document, Terminal);
  window.__kittyRender({ type: 'render', ansi, scrollToBottom });
  return frame;
}

test('Kitty RGB channels survive xterm parsing in live and scrollback frames', async () => {
  const ansi = '\x1b[1;38:2:99:168:248;48:2:40:40:40;4;58:2:142:192:124mX';
  for (const scrollback of [false, true]) {
    const frame = renderFrame(ansi, scrollback);
    assert.ok(frame.includes('58:2::142:192:124m'));
    const term = new XTerm({ allowProposedApi: true });
    try {
      await new Promise(resolve => term.write(frame, resolve));
      const cell = term.buffer.active.getLine(0).getCell(0);
      assert.equal(cell.getFgColor(), 0x63a8f8);
      assert.equal(cell.getBgColor(), 0x282828);
    } finally {
      term.dispose();
    }
  }
});

test('standard RGB, indexed colors and literal text pass through unchanged', () => {
  const ansi = '\x1b[38:2::1:2:3;48:2:0:4:5:6mA\x1b[38;2;7;8;9mB\x1b[38:5:23;44mC\x1b[m;38:2:1:2:3m';
  assert.ok(renderFrame(ansi).includes(ansi));
});
