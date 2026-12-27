import assert from 'node:assert/strict';
import test from 'node:test';
import { XTERM_HTML } from '../src/lib/xtermHtml.ts';

function createScrollHarness({
  rows = 20,
  cols = 80,
  cellHeight = 15,
  innerHeight = 600,
} = {}) {
  const script = [...XTERM_HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
  const windowListeners = new Map();
  const documentListeners = new Map();
  const messages = [];
  const scrollCalls = [];

  const spacerEl = { id: 'scroll-spacer', style: {} };
  const terminalEl = { id: 'terminal', style: {} };
  const screenEl = {
    children: [],
    appendChild(child) {
      this.children.push(child);
    },
    getBoundingClientRect() {
      return { top: 0, left: 0, width: cols * 8, height: rows * cellHeight };
    },
  };

  let selectionText = '';
  const window = {
    scrollX: 0,
    scrollY: 0,
    innerHeight,
    getSelection() {
      return { toString: () => selectionText };
    },
    setSelectionText(text) {
      selectionText = text;
    },
    scrollTo(x, y) {
      this.scrollX = x;
      this.scrollY = y;
      scrollCalls.push([x, y]);
    },
    ReactNativeWebView: {
      postMessage(raw) {
        messages.push(JSON.parse(raw));
      },
    },
    addEventListener(event, handler) {
      const list = windowListeners.get(event) ?? [];
      list.push(handler);
      windowListeners.set(event, list);
    },
    dispatch(event, payload) {
      for (const handler of windowListeners.get(event) ?? []) {
        handler(payload);
      }
    },
  };

  const document = {
    visibilityState: 'visible',
    body: { scrollHeight: rows * cellHeight, style: {} },
    documentElement: { style: {} },
    getElementById(id) {
      if (id === 'scroll-spacer') return spacerEl;
      if (id === 'terminal') return terminalEl;
      return null;
    },
    createElement(tag) {
      return {
        tag,
        style: {},
        children: [],
        appendChild(c) {
          this.children.push(c);
        },
        replaceChildren(...c) {
          this.children = c;
        },
      };
    },
    addEventListener(event, handler) {
      const list = documentListeners.get(event) ?? [];
      list.push(handler);
      documentListeners.set(event, list);
    },
    dispatch(event, payload) {
      for (const handler of documentListeners.get(event) ?? []) {
        handler(payload);
      }
    },
  };

  let term;
  let rafQueue = [];
  const requestAnimationFrame = (fn) => {
    rafQueue.push(fn);
  };
  const flushRaf = () => {
    const pending = rafQueue;
    rafQueue = [];
    for (const fn of pending) fn();
  };

  class Terminal {
    cols = cols;
    rows = rows;
    options = { fontSize: 11, lineHeight: 1.15 };
    element = { querySelector: () => screenEl };
    selected = false;
    writes = [];
    scrollToLineCalls = [];
    scrollToBottomCalls = 0;
    hasSelection() {
      return this.selected;
    }
    buffer = {
      active: {
        baseY: 0,
        viewportY: 0,
        length: rows,
      },
    };
    _core = {
      _charSizeService: { hasValidSize: true },
      _renderService: {
        dimensions: {
          css: {
            cell: { width: 8, height: cellHeight },
            canvas: { width: cols * 8, height: rows * cellHeight },
          },
        },
      },
    };

    open() {
      term = this;
    }
    resize(nextCols, nextRows) {
      this.cols = nextCols;
      this.rows = nextRows;
      this._core._renderService.dimensions.css.canvas.width = nextCols * 8;
      this._core._renderService.dimensions.css.canvas.height = nextRows * cellHeight;
    }
    refresh() {}
    onScroll() {}
    onResize() {}
    onRender() {}
    scrollToLine(line) {
      this.scrollToLineCalls.push(line);
      this.buffer.active.viewportY = Math.max(0, Math.min(this.buffer.active.baseY, line));
    }
    scrollToBottom() {
      this.scrollToBottomCalls++;
      this.buffer.active.viewportY = this.buffer.active.baseY;
    }
    write(data, callback) {
      this.writes.push(data);
      // Simulate xterm's line buffer count after \x1b[3J\x1b[2J\x1b[H + body
      const body = data
        .replace(/^\x1b\[\?2026h\x1b\[0m\x1b\[3J\x1b\[2J\x1b\[H/, '')
        .replace(/\x1b\[\?2026l$/, '');
      const lineCount = body.length === 0 ? 1 : body.split('\n').length;
      const baseY = Math.max(0, lineCount - this.rows);
      this.buffer.active.baseY = baseY;
      this.buffer.active.viewportY = baseY;
      this.buffer.active.length = baseY + this.rows;
      if (callback) callback();
    }
  }

  new Function('window', 'document', 'Terminal', 'requestAnimationFrame', script)(
    window,
    document,
    Terminal,
    requestAnimationFrame,
  );

  // Drop initial 'ready' message for convenience
  messages.length = 0;

  return {
    window,
    document,
    term,
    spacerEl,
    terminalEl,
    messages,
    scrollCalls,
    flushRaf,
    render: (payload) => window.__kittyRender({ type: 'render', cols, rows, ...payload }),
  };
}

function makeLines(count, trailingNewline = true) {
  const lines = Array.from({ length: count }, (_, i) => `line-${i + 1}`);
  return lines.join('\n') + (trailingNewline ? '\n' : '');
}

test('virtual spacer math covers [0..baseY] cleanly when canvasHeight < innerHeight', () => {
  // rows=20, cellHeight=15 => canvasHeight=300 < innerHeight=600
  const h = createScrollHarness({ rows: 20, cellHeight: 15, innerHeight: 600 });

  // 120 lines => baseY = 100 (trailing \n stripped so no phantom 121st line)
  h.render({
    ansi: makeLines(120, true),
    scrollAnchor: 'bottom',
    scrollEpoch: 1,
  });

  assert.equal(h.term.buffer.active.baseY, 100);
  // spacerHeight = 100 * 15 + max(300, 600) = 2100px
  assert.equal(h.spacerEl.style.height, '2100px');
  // maxScrollTop = 100 * 15 + max(0, 300 - 600) = 1500
  assert.equal(h.window.scrollY, 1500);
  assert.equal(h.terminalEl.style.transform, 'translate3d(0, 1500px, 0)');
  assert.deepEqual(h.messages.at(-1), {
    type: 'scrollState',
    baseY: 100,
    viewportY: 100,
    totalLines: 120,
    atBottom: true,
    rows: 20,
    epoch: 1,
  });

  // Scroll to middle (scrollY = 757 => floor(757/15) = 50, offset = 750px)
  h.window.scrollY = 757;
  h.window.dispatch('scroll');
  h.flushRaf();
  assert.equal(h.term.buffer.active.viewportY, 50);
  assert.equal(h.terminalEl.style.transform, 'translate3d(0, 750px, 0)');
  assert.equal(h.messages.at(-1).atBottom, false);
  assert.equal(h.messages.at(-1).viewportY, 50);

  // Scroll to very top (scrollY = 0 => viewportY = 0, offset = 0px)
  h.window.scrollY = 0;
  h.window.dispatch('scroll');
  h.flushRaf();
  assert.equal(h.term.buffer.active.viewportY, 0);
  assert.equal(h.terminalEl.style.transform, 'translate3d(0, 0px, 0)');

  // Scroll back to bottom (scrollY = 1500 => viewportY = 100, atBottom flips true)
  h.window.scrollY = 1500;
  h.window.dispatch('scroll');
  h.flushRaf();
  assert.equal(h.term.buffer.active.viewportY, 100);
  assert.equal(h.terminalEl.style.transform, 'translate3d(0, 1500px, 0)');
  assert.equal(h.messages.at(-1).atBottom, true);
});

test('virtual spacer math covers [0..baseY] cleanly when canvasHeight > innerHeight', () => {
  // rows=60, cellHeight=15 => canvasHeight=900 > innerHeight=600
  const h = createScrollHarness({ rows: 60, cellHeight: 15, innerHeight: 600 });

  // 160 lines => baseY = 100
  h.render({
    ansi: makeLines(160, true),
    scrollAnchor: 'bottom',
    scrollEpoch: 1,
  });

  assert.equal(h.term.buffer.active.baseY, 100);
  // spacerHeight = 100 * 15 + max(900 + 12, 600) = 2412px (border-box includes 12px vertical padding)
  assert.equal(h.spacerEl.style.height, '2412px');
  // maxScrollTop = 100 * 15 + (912 - 600) = 1812 (lands flush at bottom padding edge)
  assert.equal(h.window.scrollY, 1812);
  assert.equal(h.terminalEl.style.transform, 'translate3d(0, 1500px, 0)');
  assert.equal(h.messages.at(-1).atBottom, true);

  // Scrolling from 1800 to 1500 keeps viewportY clamped at baseY=100 while sliding up through the bottom screen
  h.window.scrollY = 1500;
  h.window.dispatch('scroll');
  h.flushRaf();
  assert.equal(h.term.buffer.active.viewportY, 100);
  assert.equal(h.terminalEl.style.transform, 'translate3d(0, 1500px, 0)');
  assert.equal(h.messages.at(-1).atBottom, false);

  // Scrolling to 0 reaches viewportY=0
  h.window.scrollY = 0;
  h.window.dispatch('scroll');
  h.flushRaf();
  assert.equal(h.term.buffer.active.viewportY, 0);
  assert.equal(h.terminalEl.style.transform, 'translate3d(0, 0px, 0)');
});

test('above-live, bottom, and preserve scroll anchors behave accurately without snapping back', () => {
  const h = createScrollHarness({ rows: 20, cellHeight: 15, innerHeight: 600 });
  const ansi = makeLines(120, false);

  // 1. Pull-triggered 'above-live' reveals lines right above the live screen
  h.render({
    ansi,
    scrollAnchor: 'above-live',
    scrollEpoch: 1,
    pullDeltaY: 60, // 4 lines * 15px
  });
  // targetScrollTop = 100 * 15 - min(60, 6 * 15) = 1440 => viewportY = 96
  assert.equal(h.window.scrollY, 1440);
  assert.equal(h.term.buffer.active.viewportY, 96);
  assert.equal(h.terminalEl.style.transform, 'translate3d(0, 1440px, 0)');
  assert.equal(h.messages.at(-1).atBottom, false);

  // User scrolls further up to scrollY = 600 (viewportY = 40)
  h.window.scrollY = 600;
  h.window.dispatch('scroll');
  h.flushRaf();
  assert.equal(h.term.buffer.active.viewportY, 40);

  // 2. Repeated render with same scrollEpoch and force: true preserves scroll position
  h.render({
    ansi,
    scrollAnchor: 'bottom',
    scrollEpoch: 1,
    force: true,
  });
  assert.equal(h.window.scrollY, 600);
  assert.equal(h.term.buffer.active.viewportY, 40);
  assert.equal(h.terminalEl.style.transform, 'translate3d(0, 600px, 0)');

  // 3. Explicit 'preserve' anchor with a new scrollEpoch also keeps scroll position
  h.render({
    ansi: makeLines(125, false),
    scrollAnchor: 'preserve',
    scrollEpoch: 2,
  });
  assert.equal(h.window.scrollY, 600);
  assert.equal(h.term.buffer.active.viewportY, 40);

  // 4. Explicit 'bottom' with a new scrollEpoch jumps back to bottom
  h.render({
    ansi: makeLines(125, false),
    scrollAnchor: 'bottom',
    scrollEpoch: 3,
  });
  assert.equal(h.term.buffer.active.baseY, 105);
  assert.equal(h.window.scrollY, 1575);
  assert.equal(h.term.buffer.active.viewportY, 105);
  assert.equal(h.messages.at(-1).atBottom, true);
});

test('live mode writes \\x1b[3J to clear scrollback and resets spacer height and offset', () => {
  const h = createScrollHarness({ rows: 20, cellHeight: 15, innerHeight: 600 });

  // Enter scrollback first
  h.render({
    ansi: makeLines(80, true),
    scrollAnchor: 'bottom',
    scrollEpoch: 1,
  });
  assert.equal(h.spacerEl.style.height, '1500px');
  assert.equal(h.terminalEl.style.transform, 'translate3d(0, 900px, 0)');

  // Return to live mode
  h.render({
    ansi: makeLines(10, true),
    scrollAnchor: 'live',
    scrollEpoch: 1,
  });
  assert.ok(h.term.writes.at(-1).includes('\x1b[3J'));
  assert.equal(h.term.buffer.active.baseY, 0);
  assert.equal(h.spacerEl.style.height, '');
  assert.equal(h.terminalEl.style.transform, 'translate3d(0, 0, 0)');
  assert.equal(h.window.scrollY, 0);
});

test('pull-up-at-top touch gesture fires once per valid vertical drag at scrollY <= 1', () => {
  const h = createScrollHarness({ rows: 20, cellHeight: 15, innerHeight: 600 });
  const touch = (x, y) => ({ clientX: x, clientY: y });
  const pullEvents = () => h.messages.filter((m) => m.type === 'requestScrollback');

  // Enter live mode
  h.render({ ansi: makeLines(20, false), scrollAnchor: 'live', scrollEpoch: 0 });

  // 1. Horizontal swipe at top is ignored (dy=32, dx=40 => 32 <= 50)
  h.window.scrollY = 0;
  h.document.dispatch('touchstart', { touches: [touch(100, 100)] });
  h.document.dispatch('touchmove', { touches: [touch(140, 132)], preventDefault() {} });
  h.document.dispatch('touchend', { touches: [] });
  assert.equal(pullEvents().length, 0);

  // 2. Two-finger pinch gesture is ignored
  h.document.dispatch('touchstart', { touches: [touch(100, 100), touch(200, 100)] });
  h.document.dispatch('touchmove', { touches: [touch(100, 160), touch(200, 160)], preventDefault() {} });
  h.document.dispatch('touchend', { touches: [touch(100, 160)] });
  h.document.dispatch('touchmove', { touches: [touch(100, 220)], preventDefault() {} });
  h.document.dispatch('touchend', { touches: [] });
  assert.equal(pullEvents().length, 0);

  // 3. Drag starting when scrollY > 1 does not trigger until scrollY reaches <= 1, then measures from there
  h.window.scrollY = 50;
  h.document.dispatch('touchstart', { touches: [touch(100, 100)] });
  h.document.dispatch('touchmove', { touches: [touch(100, 150)], preventDefault() {} });
  assert.equal(pullEvents().length, 0);
  // Reach top at y=160 -> re-anchors here
  h.window.scrollY = 0;
  h.document.dispatch('touchmove', { touches: [touch(100, 160)], preventDefault() {} });
  assert.equal(pullEvents().length, 0);
  // Small drag (20px <= 28px) does not trigger yet
  h.document.dispatch('touchmove', { touches: [touch(100, 180)], preventDefault() {} });
  assert.equal(pullEvents().length, 0);
  // Pull past 28px (dy = 40px) triggers once
  h.document.dispatch('touchmove', { touches: [touch(100, 200)], preventDefault() {} });
  assert.equal(pullEvents().length, 1);
  assert.deepEqual(pullEvents()[0], { type: 'requestScrollback', trigger: 'pull', deltaY: 40 });
  // Further dragging in the same touch does not double-fire
  h.document.dispatch('touchmove', { touches: [touch(100, 260)], preventDefault() {} });
  assert.equal(pullEvents().length, 1);
  h.document.dispatch('touchend', { touches: [] });

  // 4. Direct vertical pull when already at scrollY <= 1 triggers on new gesture
  h.window.scrollY = 1;
  h.document.dispatch('touchstart', { touches: [touch(120, 100)] });
  h.document.dispatch('touchmove', { touches: [touch(125, 135)], preventDefault() {} });
  h.document.dispatch('touchend', { touches: [] });
  assert.equal(pullEvents().length, 2);
  assert.deepEqual(pullEvents()[1], { type: 'requestScrollback', trigger: 'pull', deltaY: 35 });

  // 5. Active xterm or DOM text selection suppresses pull-up-at-top trigger
  h.window.scrollY = 0;
  h.term.selected = true;
  h.document.dispatch('touchstart', { touches: [touch(120, 100)] });
  h.document.dispatch('touchmove', { touches: [touch(120, 160)], preventDefault() {} });
  h.document.dispatch('touchend', { touches: [] });
  assert.equal(pullEvents().length, 2);
  h.term.selected = false;

  h.window.setSelectionText('selected');
  h.document.dispatch('touchstart', { touches: [touch(120, 100)] });
  h.document.dispatch('touchmove', { touches: [touch(120, 160)], preventDefault() {} });
  h.document.dispatch('touchend', { touches: [] });
  assert.equal(pullEvents().length, 2);
  h.window.setSelectionText('');

  // 6. While in scrollback mode, pulling down at scrollY === 0 does NOT emit requestScrollback
  h.render({ ansi: makeLines(80, false), scrollAnchor: 'bottom', scrollEpoch: 1 });
  h.window.scrollY = 0;
  h.document.dispatch('touchstart', { touches: [touch(120, 100)] });
  h.document.dispatch('touchmove', { touches: [touch(120, 160)], preventDefault() {} });
  h.document.dispatch('touchend', { touches: [] });
  assert.equal(pullEvents().length, 2);
});

test('scroll spacer clips overflow and #terminal does not stretch to spacer height', () => {
  const spacerBlock = XTERM_HTML.match(/#scroll-spacer\s*\{[^}]*\}/)?.[0] ?? '';
  const terminalBlock = XTERM_HTML.match(/#terminal\s*\{[^}]*\}/)?.[0] ?? '';
  assert.match(spacerBlock, /overflow:\s*hidden\s*;/);
  assert.match(spacerBlock, /vertical-align:\s*top\s*;/);
  assert.doesNotMatch(terminalBlock, /min-height:\s*100%/);
});
