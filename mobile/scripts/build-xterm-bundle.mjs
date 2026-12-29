import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const xtermJs = fs.readFileSync(
  path.join(root, 'node_modules/@xterm/xterm/lib/xterm.js'),
  'utf8'
);
const xtermCss = fs.readFileSync(
  path.join(root, 'node_modules/@xterm/xterm/css/xterm.css'),
  'utf8'
);

// Escape closing script tags safely for inline HTML embedding
const safeJs = xtermJs.replace(/<\/script>/gi, '<\\/script>');
const safeCss = xtermCss.replace(/<\/style>/gi, '<\\/style>');

const linkScript = buildSync({
  absWorkingDir: root,
  entryPoints: ['scripts/terminal-links.mjs'],
  bundle: true,
  format: 'iife',
  globalName: 'terminalLinks',
  write: false,
}).outputFiles[0].text;

const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<style>
${safeCss}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
  min-width: 100%;
  min-height: 100%;
  background: #0d1117;
  color: #e6edf3;
  -webkit-overflow-scrolling: touch;
}
#scroll-spacer {
  position: relative;
  display: inline-block;
  vertical-align: top;
  box-sizing: border-box;
  padding: 6px 8px;
  min-width: 100%;
  min-height: 100%;
  overflow: hidden;
}
#terminal {
  display: inline-block;
  vertical-align: top;
  min-width: 100%;
  will-change: transform;
}
.xterm-viewport {
  overflow: visible !important;
}
</style>
</head>
<body>
<div id="scroll-spacer"><div id="terminal"></div></div>
<script>${safeJs}</script>
<script>
(function() {
  const THEMES = {
    'github-dark': {
      background: '#0d1117',
      foreground: '#e6edf3',
      cursor: '#58a6ff',
      selectionBackground: '#264f78',
      black: '#484f58',
      red: '#ff7b72',
      green: '#3fb950',
      yellow: '#d29922',
      blue: '#58a6ff',
      magenta: '#bc8cff',
      cyan: '#39c5cf',
      white: '#b1bac4',
      brightBlack: '#6e7681',
      brightRed: '#ffa198',
      brightGreen: '#56d364',
      brightYellow: '#e3b341',
      brightBlue: '#79c0ff',
      brightMagenta: '#d2a8ff',
      brightCyan: '#56d4dd',
      brightWhite: '#f0f6fc'
    },
    'catppuccin-mocha': {
      background: '#1e1e2e',
      foreground: '#cdd6f4',
      cursor: '#f5e0dc',
      selectionBackground: '#585b70',
      black: '#45475a',
      red: '#f38ba8',
      green: '#a6e3a1',
      yellow: '#f9e2af',
      blue: '#89b4fa',
      magenta: '#f5c2e7',
      cyan: '#94e2d5',
      white: '#bac2de',
      brightBlack: '#585b70',
      brightRed: '#f38ba8',
      brightGreen: '#a6e3a1',
      brightYellow: '#f9e2af',
      brightBlue: '#89b4fa',
      brightMagenta: '#f5c2e7',
      brightCyan: '#94e2d5',
      brightWhite: '#a6adc8'
    },
    'tokyo-night': {
      background: '#1a1b26',
      foreground: '#c0caf5',
      cursor: '#c0caf5',
      selectionBackground: '#33467c',
      black: '#15161e',
      red: '#f7768e',
      green: '#9ece6a',
      yellow: '#e0af68',
      blue: '#7aa2f7',
      magenta: '#bb9af7',
      cyan: '#7dcfff',
      white: '#a9b1d6',
      brightBlack: '#414868',
      brightRed: '#f7768e',
      brightGreen: '#9ece6a',
      brightYellow: '#e0af68',
      brightBlue: '#7aa2f7',
      brightMagenta: '#bb9af7',
      brightCyan: '#7dcfff',
      brightWhite: '#c0caf5'
    },
    'solarized-dark': {
      background: '#002b36',
      foreground: '#839496',
      cursor: '#93a1a1',
      selectionBackground: '#073642',
      black: '#073642',
      red: '#dc322f',
      green: '#859900',
      yellow: '#b58900',
      blue: '#268bd2',
      magenta: '#d33682',
      cyan: '#2aa198',
      white: '#eee8d5',
      brightBlack: '#002b36',
      brightRed: '#cb4b16',
      brightGreen: '#586e75',
      brightYellow: '#657b83',
      brightBlue: '#839496',
      brightMagenta: '#6c71c4',
      brightCyan: '#93a1a1',
      brightWhite: '#fdf6e3'
    },
    'github-light': {
      background: '#ffffff',
      foreground: '#1f2328',
      cursor: '#0969da',
      selectionBackground: '#b6e3ff',
      black: '#24292f',
      red: '#cf222e',
      green: '#116329',
      yellow: '#9a6700',
      blue: '#0969da',
      magenta: '#8250df',
      cyan: '#1b7c83',
      white: '#6e7781',
      brightBlack: '#57606a',
      brightRed: '#a40e26',
      brightGreen: '#1a7f37',
      brightYellow: '#7d4e00',
      brightBlue: '#218bff',
      brightMagenta: '#a475f9',
      brightCyan: '#3192aa',
      brightWhite: '#8c959f'
    },
    'catppuccin-latte': {
      background: '#eff1f5',
      foreground: '#4c4f69',
      cursor: '#dc8a78',
      selectionBackground: '#acb0be',
      black: '#5c5f77',
      red: '#d20f39',
      green: '#40a02b',
      yellow: '#df8e1d',
      blue: '#1e66f5',
      magenta: '#ea76cb',
      cyan: '#179299',
      white: '#acb0be',
      brightBlack: '#6c6f85',
      brightRed: '#d20f39',
      brightGreen: '#40a02b',
      brightYellow: '#df8e1d',
      brightBlue: '#1e66f5',
      brightMagenta: '#ea76cb',
      brightCyan: '#179299',
      brightWhite: '#bcc0cc'
    },
    'solarized-light': {
      background: '#fdf6e3',
      foreground: '#586e75',
      cursor: '#586e75',
      selectionBackground: '#eee8d5',
      black: '#073642',
      red: '#dc322f',
      green: '#859900',
      yellow: '#b58900',
      blue: '#268bd2',
      magenta: '#d33682',
      cyan: '#2aa198',
      white: '#eee8d5',
      brightBlack: '#002b36',
      brightRed: '#cb4b16',
      brightGreen: '#586e75',
      brightYellow: '#657b83',
      brightBlue: '#839496',
      brightMagenta: '#6c71c4',
      brightCyan: '#93a1a1',
      brightWhite: '#fdf6e3'
    }
  };

  ${linkScript}
  const term = new Terminal({
    cols: 120,
    rows: 40,
    fontSize: 11,
    fontFamily: 'Menlo, Monaco, Consolas, "Courier New", monospace',
    lineHeight: 1.15,
    scrollback: 5000,
    disableStdin: true,
    convertEol: true,
    cursorBlink: false,
    theme: THEMES['github-dark']
  });
  const spacerEl = document.getElementById('scroll-spacer');
  const terminalEl = document.getElementById('terminal');
  term.open(terminalEl);

  // The image is a masked crop of the Kitty pane. Percentage positions
  // follow the xterm grid through font changes and WebView pinch zoom.
  let setGraphics = () => {};
  if (term.element) {
    const layer = document.createElement('div');
    layer.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;user-select:none;z-index:3';
    term.element.querySelector('.xterm-screen').appendChild(layer);
    let current;
    function positionImage() {
      if (!current) return;
      const { x, y, width, height } = current;
      const { baseY, viewportY } = term.buffer.active;
      const style = layer.firstChild.style;
      style.left = x / term.cols * 100 + '%';
      style.top = (y + baseY - viewportY) / term.rows * 100 + '%';
      style.width = width / term.cols * 100 + '%';
      style.height = height / term.rows * 100 + '%';
    }
    setGraphics = image => {
      current = null;
      layer.replaceChildren();
      if (!image || typeof image.png !== 'string' || !image.png ||
          ![image.x, image.y, image.width, image.height].every(Number.isFinite) ||
          image.width <= 0 || image.height <= 0) return;
      const img = document.createElement('img');
      img.style.position = 'absolute';
      img.alt = '';
      img.src = 'data:image/png;base64,' + image.png;
      layer.appendChild(img);
      current = image;
      positionImage();
    };
    term.onScroll(positionImage);
    term.onResize(positionImage);
  }

  const links = term.element && term.parser ? terminalLinks.install(term) : null;

  let lastSessionKey = '';
  let lastAnsi = '';
  let lastCols = 0;
  let lastRows = 0;
  let lastInScrollback = false;
  let lastScrollAnchor = 'live';
  let lastScrollEpoch = 0;
  let lastAppliedScrollEpoch = -1;
  let currentInScrollback = false;
  let currentScrollEpoch = 0;
  let currentReportScrollState = false;
  let lastReportedAtBottom = null;
  let scrollSyncScheduled = false;

  // Kitty omits the color-space field in RGB SGR. Without it xterm.js
  // interprets the red channel as a color-space ID and displays G:B:0.
  function normalizeKittyColors(ansi) {
    if (!ansi.includes(':2:')) return ansi;
    return ansi.replace(/\\x1b\\[[0-9:;]*m/g, function(sgr) {
      return sgr.replace(/([\\[;](?:38|48|58):2:)(\\d+:\\d+:\\d+)(?=[;m])/g, '$1:$2');
    });
  }

  function hasInvalidCellSize() {
    const core = term && term._core;
    if (core && core._charSizeService && core._charSizeService.hasValidSize === false) {
      return true;
    }
    const dims = core && core._renderService && core._renderService.dimensions;
    if (dims && dims.css && dims.css.cell && (dims.css.cell.width <= 0 || dims.css.cell.height <= 0)) {
      return true;
    }
    return false;
  }

  function measureCellAndCanvas() {
    const core = term && term._core;
    const dims = core && core._renderService && core._renderService.dimensions;
    if (dims && dims.css && dims.css.cell && dims.css.cell.height > 0) {
      const cellHeight = dims.css.cell.height;
      const canvasHeight =
        dims.css.canvas && dims.css.canvas.height > 0
          ? dims.css.canvas.height
          : cellHeight * ((term && term.rows) || 40);
      return { cellHeight: cellHeight, canvasHeight: canvasHeight };
    }
    const screen =
      term && term.element && typeof term.element.querySelector === 'function'
        ? term.element.querySelector('.xterm-screen')
        : null;
    if (screen && typeof screen.getBoundingClientRect === 'function') {
      const rect = screen.getBoundingClientRect();
      if (rect && rect.height > 0 && term.rows > 0) {
        return { cellHeight: rect.height / term.rows, canvasHeight: rect.height };
      }
    }
    const fontSize = (term && term.options && term.options.fontSize) || 11;
    const lineHeight = (term && term.options && term.options.lineHeight) || 1.15;
    const cellHeight = fontSize * lineHeight;
    return { cellHeight: cellHeight, canvasHeight: cellHeight * ((term && term.rows) || 40) };
  }

  function getScrollMetrics() {
    const buffer = term && term.buffer && term.buffer.active;
    const baseY = (buffer && typeof buffer.baseY === 'number' && buffer.baseY > 0) ? buffer.baseY : 0;
    const viewportY = (buffer && typeof buffer.viewportY === 'number' && buffer.viewportY > 0) ? buffer.viewportY : 0;
    const rows = (term && typeof term.rows === 'number' && term.rows > 0) ? term.rows : 0;
    const totalLines = (buffer && typeof buffer.length === 'number') ? buffer.length : baseY + rows;
    const measured = measureCellAndCanvas();
    const cellHeight = measured.cellHeight > 0 ? measured.cellHeight : 14;
    const canvasHeight = measured.canvasHeight > 0 ? measured.canvasHeight : cellHeight * (rows || 40);
    const verticalPadding = 12; // #scroll-spacer padding: 6px top + 6px bottom (border-box)
    const paddedCanvasHeight = canvasHeight + verticalPadding;
    const innerHeight = (typeof window.innerHeight === 'number' && window.innerHeight > 0) ? window.innerHeight : 0;
    const spacerHeight = baseY > 0 ? baseY * cellHeight + Math.max(paddedCanvasHeight, innerHeight) : 0;
    const maxScrollTop = baseY > 0
      ? baseY * cellHeight + Math.max(0, paddedCanvasHeight - innerHeight)
      : Math.max(0, paddedCanvasHeight - innerHeight);
    return {
      baseY: baseY,
      viewportY: viewportY,
      rows: rows,
      totalLines: totalLines,
      cellHeight: cellHeight,
      canvasHeight: canvasHeight,
      innerHeight: innerHeight,
      spacerHeight: spacerHeight,
      maxScrollTop: maxScrollTop
    };
  }

  function setTerminalOffset(px) {
    if (terminalEl && terminalEl.style) {
      terminalEl.style.transform = 'translate3d(0, ' + px + 'px, 0)';
    }
  }

  function resetSpacer() {
    if (spacerEl && spacerEl.style) {
      spacerEl.style.height = '';
    }
    if (terminalEl && terminalEl.style) {
      terminalEl.style.transform = 'translate3d(0, 0, 0)';
    }
  }

  function applySpacer(metrics) {
    if (metrics.baseY > 0) {
      if (spacerEl && spacerEl.style) {
        spacerEl.style.height = metrics.spacerHeight + 'px';
      }
    } else {
      resetSpacer();
    }
  }

  function postScrollState(baseY, viewportY, totalLines, atBottom, rows, epoch) {
    if (window.ReactNativeWebView) {
      window.ReactNativeWebView.postMessage(JSON.stringify({
        type: 'scrollState',
        baseY: baseY,
        viewportY: viewportY,
        totalLines: totalLines,
        atBottom: atBottom,
        rows: rows,
        epoch: epoch
      }));
    }
  }

  function getScrollY() {
    return Math.max(
      0,
      window.scrollY ||
        (document.documentElement && document.documentElement.scrollTop) ||
        (document.body && document.body.scrollTop) ||
        0
    );
  }

  function syncViewportToScroll() {
    scrollSyncScheduled = false;
    if (!currentInScrollback) return;
    const metrics = getScrollMetrics();
    if (metrics.baseY <= 0) {
      resetSpacer();
      return;
    }
    const scrollY = getScrollY();
    const targetViewportY = Math.max(
      0,
      Math.min(metrics.baseY, Math.floor(scrollY / metrics.cellHeight))
    );
    if (typeof term.scrollToLine === 'function' && metrics.viewportY !== targetViewportY) {
      term.scrollToLine(targetViewportY);
    }
    setTerminalOffset(targetViewportY * metrics.cellHeight);

    const atBottom =
      targetViewportY >= metrics.baseY &&
      scrollY >= metrics.maxScrollTop - Math.max(2, metrics.cellHeight);
    if (currentReportScrollState && atBottom !== lastReportedAtBottom) {
      lastReportedAtBottom = atBottom;
      postScrollState(
        metrics.baseY,
        targetViewportY,
        metrics.totalLines,
        atBottom,
        metrics.rows,
        currentScrollEpoch
      );
    }
  }

  function scheduleScrollSync() {
    if (!currentInScrollback || scrollSyncScheduled) return;
    scrollSyncScheduled = true;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(syncViewportToScroll);
    } else {
      syncViewportToScroll();
    }
  }

  function refreshTerminal() {
    try {
      if (hasInvalidCellSize() && typeof term.resize === 'function' && term.cols > 0 && term.rows > 0) {
        term.resize(term.cols, term.rows);
      }
      if (typeof term.refresh === 'function' && term.rows > 0) {
        term.refresh(0, term.rows - 1);
      }
    } catch (err) {
      // ignore refresh errors
    }
  }

  function handleViewportResize() {
    refreshTerminal();
    if (currentInScrollback) {
      applySpacer(getScrollMetrics());
      syncViewportToScroll();
    }
  }

  function handleMessage(raw) {
    try {
      const msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (msg.type === 'init') {
        if (msg.fontSize) {
          handleMessage({ type: 'fontSize', size: msg.fontSize });
        }
        if (msg.customTheme) {
          handleMessage({ type: 'customTheme', theme: msg.customTheme });
        } else if (msg.theme) {
          handleMessage({ type: 'theme', name: msg.theme });
        }
        if (msg.render) {
          handleMessage(Object.assign({ type: 'render' }, msg.render));
        }
        if (Object.prototype.hasOwnProperty.call(msg, 'graphics')) {
          handleMessage({ type: 'graphics', image: msg.graphics });
        }
        return;
      }
      if (msg.type === 'render') {
        const cols = Math.max(40, Math.min(400, msg.cols || 120));
        const rows = Math.max(10, Math.min(200, msg.rows || 40));
        // One Kitty Unicode placeholder plus its row/column marks occupies
        // one cell. Keep subsequent text in its original column.
        const ansi = (msg.ansi || '').replace(/\\u{10eeee}\\p{M}*/gu, ' ');
        const rawAnchor = msg.scrollAnchor;
        const scrollAnchor =
          rawAnchor === 'live' ||
          rawAnchor === 'bottom' ||
          rawAnchor === 'above-live' ||
          rawAnchor === 'preserve'
            ? rawAnchor
            : (msg.scrollToBottom ? 'bottom' : 'live');
        const inScrollback = scrollAnchor !== 'live';
        const hasExplicitScrollMeta =
          typeof msg.scrollAnchor === 'string' || typeof msg.scrollEpoch === 'number';
        const scrollEpoch =
          typeof msg.scrollEpoch === 'number' && Number.isFinite(msg.scrollEpoch)
            ? msg.scrollEpoch
            : 0;
        const pullDeltaY =
          typeof msg.pullDeltaY === 'number' && Number.isFinite(msg.pullDeltaY)
            ? msg.pullDeltaY
            : 0;
        const sessionKey = typeof msg.sessionKey === 'string' ? msg.sessionKey : '';
        const sessionChanged = !!sessionKey && sessionKey !== lastSessionKey;
        const force = !!msg.force;

        if (
          !force &&
          !sessionChanged &&
          ansi === lastAnsi &&
          cols === lastCols &&
          rows === lastRows &&
          inScrollback === lastInScrollback &&
          scrollAnchor === lastScrollAnchor &&
          scrollEpoch === lastScrollEpoch
        ) {
          return;
        }
        const wasInScrollback = currentInScrollback && !sessionChanged;
        const prevAppliedEpoch = sessionChanged ? -1 : lastAppliedScrollEpoch;
        const savedScrollY = getScrollY();

        if (sessionChanged) {
          lastSessionKey = sessionKey;
          setGraphics(null);
          if (!inScrollback && typeof window.scrollTo === 'function') {
            window.scrollTo(0, 0);
          }
        }
        lastAnsi = ansi;
        lastCols = cols;
        lastRows = rows;
        lastInScrollback = inScrollback;
        lastScrollAnchor = scrollAnchor;
        lastScrollEpoch = scrollEpoch;
        currentInScrollback = inScrollback;
        currentScrollEpoch = scrollEpoch;
        currentReportScrollState = inScrollback && hasExplicitScrollMeta;

        if (term.cols !== cols || term.rows !== rows) {
          term.resize(cols, rows);
        } else if (force && hasInvalidCellSize() && typeof term.resize === 'function') {
          term.resize(cols, rows);
        }

        // Atomic DEC 2026 synchronized update: never call term.reset() before write,
        // so xterm.js paints the updated frame in one tear-free pass without flashing black.
        // Include \\x1b[3J in both modes so exiting scrollback cleanly clears stale history,
        // and strip a single trailing newline so no phantom blank row is appended.
        const body = normalizeKittyColors(ansi.replace(/\\r?\\n$/, ''));
        const frame = '\\x1b[?2026h\\x1b[0m\\x1b[3J\\x1b[2J\\x1b[H' + body + '\\x1b[?2026l';

        links?.begin();
        term.write(frame, function() {
          // Kitty appends the cursor visibility and position to live snapshots.
          links?.commit(!inScrollback && ansi.includes('\\x1b[?25h'));

          if (!inScrollback) {
            lastAppliedScrollEpoch = -1;
            lastReportedAtBottom = null;
            resetSpacer();
            if (wasInScrollback && typeof window.scrollTo === 'function') {
              window.scrollTo(window.scrollX || 0, 0);
            }
          } else {
            const metrics = getScrollMetrics();
            applySpacer(metrics);

            const shouldPreserve =
              scrollAnchor === 'preserve' ||
              (wasInScrollback && hasExplicitScrollMeta && scrollEpoch === prevAppliedEpoch);
            let targetScrollTop = 0;
            let targetViewportY = metrics.baseY;
            let atBottom = true;

            if (metrics.baseY <= 0) {
              targetScrollTop = 0;
              targetViewportY = 0;
              atBottom = true;
              resetSpacer();
              if (!shouldPreserve && typeof window.scrollTo === 'function') {
                window.scrollTo(window.scrollX || 0, 0);
              }
            } else if (shouldPreserve) {
              targetScrollTop = Math.max(0, Math.min(metrics.maxScrollTop, savedScrollY));
              targetViewportY = Math.max(
                0,
                Math.min(metrics.baseY, Math.floor(targetScrollTop / metrics.cellHeight))
              );
              if (typeof term.scrollToLine === 'function') {
                term.scrollToLine(targetViewportY);
              }
              setTerminalOffset(targetViewportY * metrics.cellHeight);
              if (targetScrollTop !== savedScrollY && typeof window.scrollTo === 'function') {
                window.scrollTo(window.scrollX || 0, targetScrollTop);
              }
              atBottom =
                targetViewportY >= metrics.baseY &&
                targetScrollTop >= metrics.maxScrollTop - Math.max(2, metrics.cellHeight);
            } else if (scrollAnchor === 'above-live') {
              const revealPx = Math.min(
                pullDeltaY > 0 ? pullDeltaY : 120,
                6 * metrics.cellHeight
              );
              targetScrollTop = Math.max(0, metrics.baseY * metrics.cellHeight - revealPx);
              targetViewportY = Math.max(
                0,
                Math.min(metrics.baseY, Math.floor(targetScrollTop / metrics.cellHeight))
              );
              if (typeof term.scrollToLine === 'function') {
                term.scrollToLine(targetViewportY);
              }
              setTerminalOffset(targetViewportY * metrics.cellHeight);
              if (typeof window.scrollTo === 'function') {
                window.scrollTo(window.scrollX || 0, targetScrollTop);
              }
              atBottom =
                targetViewportY >= metrics.baseY &&
                targetScrollTop >= metrics.maxScrollTop - Math.max(2, metrics.cellHeight);
            } else {
              // 'bottom'
              targetScrollTop = metrics.maxScrollTop;
              targetViewportY = metrics.baseY;
              if (typeof term.scrollToBottom === 'function') {
                term.scrollToBottom();
              } else if (typeof term.scrollToLine === 'function') {
                term.scrollToLine(metrics.baseY);
              }
              setTerminalOffset(metrics.baseY * metrics.cellHeight);
              if (typeof window.scrollTo === 'function') {
                window.scrollTo(window.scrollX || 0, targetScrollTop);
              }
              atBottom = true;
            }

            lastAppliedScrollEpoch = scrollEpoch;
            lastReportedAtBottom = atBottom;
            if (hasExplicitScrollMeta) {
              postScrollState(
                metrics.baseY,
                targetViewportY,
                metrics.totalLines,
                atBottom,
                metrics.rows,
                scrollEpoch
              );
            }
          }

          if (force) {
            refreshTerminal();
          }
        });
      } else if (msg.type === 'links') {
        links?.list();
      } else if (msg.type === 'graphics') {
        setGraphics(msg.image);
      } else if (msg.type === 'fontSize' && msg.size) {
        const clamped = Math.max(7, Math.min(18, Math.round(msg.size)));
        if (term.options.fontSize !== clamped) {
          term.options.fontSize = clamped;
          if (currentInScrollback) {
            applySpacer(getScrollMetrics());
            syncViewportToScroll();
          }
        }
      } else if (msg.type === 'theme' && msg.name && THEMES[msg.name]) {
        const nextTheme = THEMES[msg.name];
        term.options.theme = nextTheme;
        document.documentElement.style.background = nextTheme.background;
        document.body.style.background = nextTheme.background;
        document.body.style.color = nextTheme.foreground;
      } else if (msg.type === 'customTheme' && msg.theme && typeof msg.theme === 'object') {
        const merged = Object.assign({}, THEMES['github-dark'], msg.theme);
        term.options.theme = merged;
        if (merged.background) {
          document.documentElement.style.background = merged.background;
          document.body.style.background = merged.background;
        }
        if (merged.foreground) {
          document.body.style.color = merged.foreground;
        }
      }
    } catch (err) {
      // ignore malformed messages
    }
  }

  // Two-finger pinch-to-zoom and single-finger pull-up-at-top scrollback trigger
  let pinchStartDist = 0;
  let pinchStartSize = 10;
  let pinchLastEmitted = 10;
  let pullTracking = false;
  let pullAtTop = false;
  let pullFired = false;
  let pullAnchorX = 0;
  let pullAnchorY = 0;

  function touchDistance(touches) {
    const dx = touches[0].clientX - touches[1].clientX;
    const dy = touches[0].clientY - touches[1].clientY;
    return Math.hypot(dx, dy);
  }

  function hasActiveSelection() {
    if (typeof term.hasSelection === 'function' && term.hasSelection()) {
      return true;
    }
    if (typeof window.getSelection === 'function') {
      const sel = window.getSelection();
      if (sel && typeof sel.toString === 'function' && sel.toString().length > 0) {
        return true;
      }
    }
    return false;
  }

  document.addEventListener('touchstart', function(e) {
    const count = e.touches ? e.touches.length : 0;
    if (count === 2) {
      pullTracking = false;
      pullAtTop = false;
      pinchStartDist = touchDistance(e.touches);
      pinchStartSize = term.options.fontSize || 10;
      pinchLastEmitted = pinchStartSize;
    } else if (count === 1 && !currentInScrollback && !hasActiveSelection()) {
      const t = e.touches[0];
      pullTracking = true;
      pullFired = false;
      pullAtTop = getScrollY() <= 1;
      pullAnchorX = t.clientX;
      pullAnchorY = t.clientY;
    } else {
      pullTracking = false;
      pullAtTop = false;
    }
  }, { passive: true });

  document.addEventListener('touchmove', function(e) {
    const count = e.touches ? e.touches.length : 0;
    if (count === 2 && pinchStartDist > 0) {
      pullTracking = false;
      pullAtTop = false;
      e.preventDefault();
      const dist = touchDistance(e.touches);
      const ratio = dist / pinchStartDist;
      const next = Math.max(7, Math.min(18, Math.round(pinchStartSize * ratio)));
      if (next !== pinchLastEmitted) {
        pinchLastEmitted = next;
        term.options.fontSize = next;
        if (currentInScrollback) {
          applySpacer(getScrollMetrics());
          syncViewportToScroll();
        }
        if (window.ReactNativeWebView) {
          window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'fontSizeChange', size: next }));
        }
      }
      return;
    }
    if (count !== 1) {
      pullTracking = false;
      pullAtTop = false;
      return;
    }
    if (!pullTracking || pullFired || currentInScrollback) return;
    if (hasActiveSelection()) {
      pullTracking = false;
      pullAtTop = false;
      return;
    }
    const t = e.touches[0];
    const scrollY = getScrollY();
    if (!pullAtTop) {
      if (scrollY <= 1) {
        pullAtTop = true;
        pullAnchorX = t.clientX;
        pullAnchorY = t.clientY;
      }
      return;
    }
    if (scrollY > 1) {
      pullAtTop = false;
      return;
    }
    const dx = t.clientX - pullAnchorX;
    const dy = t.clientY - pullAnchorY;
    if (dy > 28 && dy > Math.abs(dx) * 1.25) {
      pullFired = true;
      if (window.ReactNativeWebView) {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'requestScrollback',
          trigger: 'pull',
          deltaY: Math.round(dy)
        }));
      }
    }
  }, { passive: false });

  function endPinch(e) {
    const count = e.touches ? e.touches.length : 0;
    if (count < 2) {
      pinchStartDist = 0;
    }
    if (count === 0) {
      pullTracking = false;
      pullAtTop = false;
      pullFired = false;
    }
  }
  document.addEventListener('touchend', endPinch, { passive: true });
  document.addEventListener('touchcancel', endPinch, { passive: true });

  const bootId =
    Date.now().toString(36) +
    '-' +
    Math.random().toString(36).slice(2, 10) +
    '-' +
    Math.random().toString(36).slice(2, 10);

  window.__kittyPing = function() {
    if (window.ReactNativeWebView) {
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'ready', bootId: bootId }));
    }
  };

  document.addEventListener('message', function(e) { handleMessage(e.data); });
  window.addEventListener('message', function(e) { handleMessage(e.data); });
  window.addEventListener('scroll', scheduleScrollSync, { passive: true });
  window.addEventListener('resize', handleViewportResize);
  window.addEventListener('load', function() {
    window.__kittyPing();
  });
  window.addEventListener('pageshow', function(e) {
    if (e && e.persisted) {
      window.__kittyPing();
    }
    refreshTerminal();
  });
  document.addEventListener('visibilitychange', function() {
    if (document.visibilityState !== 'hidden') {
      refreshTerminal();
    }
  });
  window.__kittyRender = handleMessage;

  window.__kittyPing();
})();
</script>
</body>
</html>`;

// Validate generated inline script syntax at build time so regressions fail fast
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
const inlineScript = scripts.at(-1)?.[1];
if (!inlineScript) {
  throw new Error('Failed to locate inline xterm bootstrap script');
}
new Function(inlineScript);

const outDir = path.join(root, 'assets/xterm');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'xterm.txt');
if (!fs.existsSync(outFile) || fs.readFileSync(outFile, 'utf8') !== html) {
  fs.writeFileSync(outFile, html, 'utf8');
}
console.log('Generated', outFile, `(${Math.round(html.length / 1024)} KB)`);
