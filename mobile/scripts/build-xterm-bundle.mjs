import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileLinks, systemFile } from '../src/lib/fileLinks.ts';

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

const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<style>
${safeCss}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
  width: 100%;
  height: 100%;
  background: #0d1117;
  color: #e6edf3;
  overflow: auto;
  -webkit-overflow-scrolling: touch;
}
#terminal {
  padding: 6px 8px;
  display: inline-block;
  min-width: 100%;
  min-height: 100%;
}
.xterm-viewport {
  overflow: visible !important;
}
</style>
</head>
<body>
<div id="terminal"></div>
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

  ${systemFile.toString()}
  ${fileLinks.toString()}
  let lastTap = 0, copyOnly = false;
  function activate(event, target, hidden) {
    event.preventDefault();
    if (!target || target.length > 4096 || term.hasSelection() || Date.now()-lastTap < 400) return;
    lastTap = Date.now();
    window.ReactNativeWebView?.postMessage(JSON.stringify({type:'preview', target, hidden, copyOnly}));
  }
  const term = new Terminal({
    linkHandler: {allowNonHttpProtocols:true, activate: (e, uri) => activate(e, uri, true)},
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
  term.open(document.getElementById('terminal'));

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

  function linksOnRow(row) {
      const lines = term.buffer.active;
      let top = row-1;
      while (top>0 && row-top<32 && lines.getLine(top)?.isWrapped) top--;
      let text = '';
      const cells = [];
      for (let y=top; y<top+64; y++) {
        const line=lines.getLine(y);
        if (!line || (y!==top && !line.isWrapped)) break;
        for (let col=0; col<line.length; col++) {
          const cell=line.getCell(col);
          if (!cell?.getWidth()) continue;
          const chars=cell.getChars() || ' ';
          for (let j=0;j<chars.length;j++) cells.push({x:col+1, y:y+1});
          text+=chars;
        }
      }
      return fileLinks(text).map(hit=>({
        text:hit.target, range:{start:cells[hit.start], end:cells[hit.end-1]},
        activate:(e, target)=>activate(e, target, false)
      })).filter(link=>link.range.start.y<=row && link.range.end.y>=row);
  }
  term.registerLinkProvider?.({provideLinks:(row,done)=>done(linksOnRow(row))});

  // Draw affordances outside xterm's text so copying the line and ANSI
  // attributes are unaffected. Process only visible rows with likely paths.
  if (term.element) {
    const screen=term.element.querySelector('.xterm-screen');
    const marks=document.createElement('div');
    marks.style.cssText='position:absolute;inset:0;pointer-events:none;z-index:4';
    screen.appendChild(marks);
    let scheduled=false;
    const schedule=()=>{
      if (scheduled) return;
      scheduled=true;
      requestAnimationFrame(()=>{
        scheduled=false;
        const box=screen.getBoundingClientRect();
        if (!box.height || !box.width) return;
        const h=box.height/term.rows, w=box.width/term.cols;
        const buffer=term.buffer.active;
        const frag=document.createDocumentFragment();
        for(let i=Math.max(0,Math.floor(-box.top/h));i<term.rows && box.top+h*i<innerHeight;i++){
          const y=i+buffer.viewportY+1;
          const line=buffer.getLine(y-1);
          if(!line || (!line.isWrapped && !buffer.getLine(y)?.isWrapped && !/[./]|README|Makefile|Dockerfile/.test(line.translateToString(true))))continue;
          for(const {range:{start,end}} of linksOnRow(y)){
            const a=start.y===y?start.x-1:0, b=end.y===y?end.x:term.cols;
            const mark=document.createElement('i');
            mark.style.cssText='position:absolute;border-bottom:1px solid #55b5ef99;left:'+a*w+'px;top:'+((i+1)*h-1)+'px;width:'+(b-a)*w+'px';
            frag.append(mark);
          }
        }
        marks.replaceChildren(frag);
      });
    };
    term.onRender(schedule);
    term.onScroll(schedule);
    window.addEventListener('scroll',schedule,{passive:true});
  }

  // Some mobile WebViews synthesize a click without the mousemove xterm uses
  // for hit testing. Replay only a stationary single touch. Never consume drags.
  let finger;
  document.addEventListener('touchstart', e=>{
    finger=e.touches.length===1 ? {x:e.touches[0].clientX,y:e.touches[0].clientY,t:Date.now()} : null;
  },{passive:true});
  document.addEventListener('touchmove', e=>{
    if (finger && (e.touches.length!==1 || Math.hypot(e.touches[0].clientX-finger.x,e.touches[0].clientY-finger.y)>7)) finger=null;
  },{passive:true});
  document.addEventListener('touchcancel', ()=>{finger=null;},{passive:true});
  document.addEventListener('touchend', e=>{
    const tap=finger;
    finger=null;
    if (!tap || e.touches.length || term.hasSelection()) return;
    const el=document.elementFromPoint(tap.x,tap.y);
    if (!el?.closest('.xterm-screen')) return;
    copyOnly=Date.now()-tap.t>450;
    for (const type of ['mousemove','mousedown','mouseup']) {
      el.dispatchEvent(new MouseEvent(type,{bubbles:true,clientX:tap.x,clientY:tap.y,view:window}));
    }
    copyOnly=false;
  },{passive:true});

  let lastAnsi = '';
  let lastCols = 0;
  let lastRows = 0;
  let lastScroll = false;

  // Kitty omits the color-space field in RGB SGR. Without it xterm.js
  // interprets the red channel as a color-space ID and displays G:B:0.
  function normalizeKittyColors(ansi) {
    if (!ansi.includes(':2:')) return ansi;
    return ansi.replace(/\\x1b\\[[0-9:;]*m/g, function(sgr) {
      return sgr.replace(/([\\[;](?:38|48|58):2:)(\\d+:\\d+:\\d+)(?=[;m])/g, '$1:$2');
    });
  }

  function handleMessage(raw) {
    try {
      const msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (msg.type === 'render') {
        const cols = Math.max(40, Math.min(400, msg.cols || 120));
        const rows = Math.max(10, Math.min(200, msg.rows || 40));
        // One Kitty Unicode placeholder plus its row/column marks occupies
        // one cell. Keep subsequent text in its original column.
        const ansi = (msg.ansi || '').replace(/\\u{10eeee}\\p{M}*/gu, ' ');
        const scrollToBottom = !!msg.scrollToBottom;

        if (
          ansi === lastAnsi &&
          cols === lastCols &&
          rows === lastRows &&
          scrollToBottom === lastScroll
        ) {
          return;
        }
        lastAnsi = ansi;
        lastCols = cols;
        lastRows = rows;
        lastScroll = scrollToBottom;

        if (term.cols !== cols || term.rows !== rows) {
          term.resize(cols, rows);
        }

        // Atomic DEC 2026 synchronized update: never call term.reset() before write,
        // so xterm.js paints the updated frame in one tear-free pass without flashing black.
        const body = normalizeKittyColors(scrollToBottom ? ansi : ansi.replace(/\\r?\\n$/, ''));
        const frame = scrollToBottom
          ? '\\x1b[?2026h\\x1b[0m\\x1b[3J\\x1b[2J\\x1b[H' + body + '\\x1b[?2026l'
          : '\\x1b[?2026h\\x1b[0m\\x1b[H\\x1b[2J' + body + '\\x1b[?2026l';

        term.write(frame, function() {
          if (scrollToBottom) {
            term.scrollToBottom();
            window.scrollTo(window.scrollX, document.body.scrollHeight);
          }
        });
      } else if (msg.type === 'graphics') {
        setGraphics(msg.image);
      } else if (msg.type === 'fontSize' && msg.size) {
        const clamped = Math.max(7, Math.min(18, Math.round(msg.size)));
        if (term.options.fontSize !== clamped) {
          term.options.fontSize = clamped;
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

  // Two-finger pinch-to-zoom for crisp xterm.js font size scaling
  let pinchStartDist = 0;
  let pinchStartSize = 10;
  let pinchLastEmitted = 10;

  function touchDistance(touches) {
    const dx = touches[0].clientX - touches[1].clientX;
    const dy = touches[0].clientY - touches[1].clientY;
    return Math.hypot(dx, dy);
  }

  document.addEventListener('touchstart', function(e) {
    if (e.touches && e.touches.length === 2) {
      pinchStartDist = touchDistance(e.touches);
      pinchStartSize = term.options.fontSize || 10;
      pinchLastEmitted = pinchStartSize;
    }
  }, { passive: true });

  document.addEventListener('touchmove', function(e) {
    if (e.touches && e.touches.length === 2 && pinchStartDist > 0) {
      e.preventDefault();
      const dist = touchDistance(e.touches);
      const ratio = dist / pinchStartDist;
      const next = Math.max(7, Math.min(18, Math.round(pinchStartSize * ratio)));
      if (next !== pinchLastEmitted) {
        pinchLastEmitted = next;
        term.options.fontSize = next;
        if (window.ReactNativeWebView) {
          window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'fontSizeChange', size: next }));
        }
      }
    }
  }, { passive: false });

  function endPinch(e) {
    if (!e.touches || e.touches.length < 2) {
      pinchStartDist = 0;
    }
  }
  document.addEventListener('touchend', endPinch, { passive: true });
  document.addEventListener('touchcancel', endPinch, { passive: true });

  document.addEventListener('message', function(e) { handleMessage(e.data); });
  window.addEventListener('message', function(e) { handleMessage(e.data); });
  window.__kittyRender = handleMessage;

  if (window.ReactNativeWebView) {
    window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'ready' }));
  }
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

const outDir = path.join(root, 'src/lib');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'xtermHtml.ts');
fs.writeFileSync(
  outFile,
  `// Auto-generated by scripts/build-xterm-bundle.mjs\nexport const XTERM_HTML = ${JSON.stringify(html)};\n`,
  'utf8'
);
console.log('Generated', outFile, `(${Math.round(html.length / 1024)} KB)`);
