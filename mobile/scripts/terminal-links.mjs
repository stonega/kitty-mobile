import { parseTerminalTarget, terminalLinks } from '../src/lib/fileLinks.ts';

// Positions are zero-based buffer cells with an exclusive right edge.
function span(row, left, right, link) {
  return { row, left, right, link };
}

// OSC 8 targets are not present in buffer text. Take their exact endpoints from
// xterm's parser and use markers so the positions survive scrollback trimming.
function trackOsc(term) {
  let pending;
  let writing = [];
  let displayed = [];
  term.parser.registerOscHandler(8, data => {
    const buffer = term.buffer.active;
    if (pending) {
      const { marker, left, target } = pending;
      const rows = buffer.baseY + buffer.cursorY - marker.line;
      if (marker.line >= 0 && rows >= 0) {
        writing.push({ marker, left, target, rows, right: buffer.cursorX });
      } else marker.dispose();
      pending = undefined;
    }
    const sep = data.indexOf(';');
    if (sep >= 0 && sep < data.length - 1) {
      const marker = term.registerMarker();
      if (marker) pending = { marker, left: buffer.cursorX, target: data.slice(sep + 1) };
    }
    // We draw and activate these links ourselves. No browser navigation.
    return true;
  });
  return {
    commit() {
      pending?.marker.dispose();
      pending = undefined;
      for (const item of displayed) item.marker.dispose();
      displayed = writing;
      writing = [];
    },
    spans(first, last) {
      const result = [];
      const buffer = term.buffer.active;
      for (const { marker, left, target, rows, right } of displayed) {
        const start = marker.line;
        if (start < 0 || start > last || start + rows < first) continue;
        const link = { target, label: '' };
        for (let n = 0; n <= rows; n++) {
          const line = buffer.getLine(start + n);
          if (!line) break;
          const a = n ? 0 : left;
          const b = n === rows ? right : term.cols;
          if (b <= a) continue;
          link.label += line.translateToString(n !== rows, a, b);
          result.push(span(start + n, a, b, link));
        }
      }
      return result;
    },
  };
}

// Only map offsets when a logical line actually contains a candidate. A CJK
// cell has one text offset but covers two columns, including at the right edge.
function inferred(buffer, first, last, explicit, cols) {
  const result = [];
  let row = first;
  // Bound work on scrollback with very long soft-wrapped output. A valid
  // target is at most 4096 characters and a glyph can occupy two cells.
  const margin = Math.ceil(8192 / cols) + 1;
  while (row > Math.max(0, first - margin) && buffer.getLine(row)?.isWrapped) row--;
  while (row <= last) {
    const lines = [];
    let text = '';
    do {
      const line = buffer.getLine(row);
      if (!line) return result;
      lines.push({ line, row, offset: text.length });
      text += line.translateToString(!buffer.getLine(row + 1)?.isWrapped);
      row++;
    } while (row <= last + margin && buffer.getLine(row)?.isWrapped);

    const hits = terminalLinks(text);
    if (!hits.length) continue;
    const cells = [];
    for (const { line, row, offset } of lines) {
      let i = offset;
      for (let x = 0; x < line.length && i < text.length; x++) {
        const cell = line.getCell(x);
        const width = cell.getWidth();
        if (!width) continue;
        const end = i + (cell.getChars().length || 1);
        while (i < end) cells[i++] = { x, row, width };
      }
    }
    for (const { start, end, target } of hits) {
      const a = cells[start], b = cells[end - 1];
      if (!a || !b) continue;
      const link = { target, label: text.slice(start, end) };
      const parts = [];
      for (let y = a.row; y <= b.row; y++) {
        parts.push(span(y, y === a.row ? a.x : 0, y === b.row ? b.x + b.width : cols, link));
      }
      // Even a rejected OSC target blocks auto-detection under its label.
      if (!parts.some(p => explicit.some(e => p.row === e.row && p.left < e.right && p.right > e.left))) {
        result.push(...parts);
      }
    }
  }
  return result;
}

// Infer the input area from the cursor line, its soft wraps and the
// contiguous shaded rows of editors like Codex.
function isInputRow(term, row) {
  const buffer = term.buffer.active;
  const cursor = buffer.baseY + buffer.cursorY;
  if (row === cursor) return true;
  const first = Math.min(row, cursor), last = Math.max(row, cursor);
  let y = last;
  while (y > first && buffer.getLine(y)?.isWrapped) y--;
  if (y === first) return true;

  const x = Math.min(buffer.cursorX, term.cols - 1);
  const cell = buffer.getLine(cursor)?.getCell(x);
  if (!cell || cell.isBgDefault()) return false;
  for (let i = first; i <= last; i++) {
    const other = buffer.getLine(i)?.getCell(x);
    if (other?.getBgColorMode() !== cell.getBgColorMode() ||
        other.getBgColor() !== cell.getBgColor()) return false;
  }
  return true;
}

export function install(term) {
  const screen = term.element.querySelector('.xterm-screen');
  const marks = document.createElement('div');
  marks.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:4';
  screen.appendChild(marks);
  const osc = trackOsc(term);
  let spans, active, scheduled = false, writing = 0, listRequested = false;
  let hasCursor = false;

  function index() {
    if (spans) return spans;
    const buffer = term.buffer.active;
    const first = buffer.viewportY, last = first + term.rows - 1;
    const explicit = osc.spans(first, last);
    spans = [...inferred(buffer, first, last, explicit, term.cols), ...explicit.filter(s => parseTerminalTarget(s.link.target))]
      .filter(s => s.row >= first && s.row <= last)
      .sort((a, b) => a.row - b.row || a.left - b.left);
    return spans;
  }

  function geometry() {
    const box = screen.getBoundingClientRect();
    return { x: box.left, y: box.top, w: box.width / term.cols, h: box.height / term.rows, top: term.buffer.active.viewportY };
  }

  function draw() {
    scheduled = false;
    if (writing) return;
    const { w, h, top } = geometry();
    if (!w || !h) return;
    const frag = document.createDocumentFragment();
    // Paint the terminal viewport, including rows currently clipped by the
    // outer WebView. Normal page scrolling then moves the marks with the text.
    for (const item of index()) {
      const mark = document.createElement('i');
      const color = active?.items.includes(item) ? 'background:#55b5ef55;' : '';
      mark.style.cssText = 'position:absolute;border-bottom:1px solid #55b5efbb;' + color +
        'left:' + item.left*w + 'px;top:' + (item.row-top)*h + 'px;width:' +
        (item.right-item.left)*w + 'px;height:' + h + 'px';
      frag.append(mark);
    }
    marks.replaceChildren(frag);
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(draw);
  }
  function cancel() {
    if (!active) return;
    clearTimeout(active.timer);
    active = undefined;
    schedule();
  }
  function reset() {
    cancel();
    spans = undefined;
    schedule();
  }

  function pick(x, y) {
    const g = geometry();
    if (!g.w || !g.h) return null;
    const items = index().filter(s => {
      const left = g.x + s.left*g.w;
      const right = g.x + s.right*g.w;
      const center = g.y + (s.row-g.top+0.5)*g.h;
      return x >= left-9 && x <= right+9 && Math.abs(y-center) <= Math.max(10, g.h/2+4);
    });
    if (items.length) return { items };
    const row = Math.floor((y - g.y) / g.h);
    if (!hasCursor || row < 0 || row >= term.rows || !isInputRow(term, g.top + row)) return null;
    return { items, inputRow: g.top + row };
  }

  function post(items, mode) {
    const links = [...new Map(items.map(s => [s.link.target, s.link])).values()];
    if (links.length > 1 && mode !== 'list') mode = 'nearby';
    window.ReactNativeWebView?.postMessage(JSON.stringify({ type: 'links', links, mode }));
  }

  function unchanged() {
    if (!active || writing || term.hasSelection()) return false;
    const hit = pick(active.x, active.y);
    if (!hit || hit.inputRow !== active.inputRow) return false;
    const { items } = hit;
    if (items.length !== active.items.length || items.some((s, i) => {
      const prev = active.items[i];
      return s.row !== prev.row || s.left !== prev.left || s.right !== prev.right ||
        s.link.target !== prev.link.target || s.link.label !== prev.link.label;
    })) return false;
    active.items = items;
    return true;
  }
  function finish(mode) {
    if (unchanged()) {
      if (active.items.length) post(active.items, mode);
      else if (mode === 'tap') window.ReactNativeWebView?.postMessage(JSON.stringify({ type: 'inputTap' }));
    }
    cancel();
  }

  // Pointer events handle a physical mouse and a single touch once each.
  // Never replay synthetic mouse clicks or throttle a second, distinct tap.
  document.addEventListener('pointerdown', e => {
    cancel();
    if (writing || !e.isPrimary || e.button !== 0 || term.hasSelection() ||
        !screen.contains(e.target)) return;
    const x = e.clientX, y = e.clientY;
    const hit = pick(x, y);
    if (!hit) return;
    // Avoid a second, compatibility mouse gesture selecting the text under
    // a rapid tap. Native scrolling still cancels the pointer.
    if (e.pointerType === 'touch') e.preventDefault();
    active = { x, y, ...hit, id: e.pointerId, timer: setTimeout(() => finish('menu'), 450) };
    schedule();
  }, true);
  function moved(e) {
    return active.id !== e.pointerId || Math.hypot(e.clientX-active.x, e.clientY-active.y) > 7;
  }
  document.addEventListener('pointermove', e => { if (active && moved(e)) cancel(); }, true);
  document.addEventListener('pointerup', e => {
    if (!active) return;
    if (moved(e)) cancel();
    else finish('tap');
  }, true);
  document.addEventListener('pointercancel', cancel, true);
  document.addEventListener('scroll', cancel, true);
  window.addEventListener('blur', cancel);
  term.onScroll(reset);
  term.onResize(reset);
  term.onRender(schedule);
  return {
    begin() { writing++; },
    commit(cursorVisible) {
      hasCursor = cursorVisible;
      osc.commit();
      spans = undefined;
      writing--;
      if (active && !unchanged()) cancel();
      if (!writing && listRequested) {
        listRequested = false;
        post(index(), 'list');
      }
      schedule();
    },
    list() {
      if (writing) listRequested = true;
      else post(index(), 'list');
    },
  };
}
