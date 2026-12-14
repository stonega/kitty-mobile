import { marked } from 'marked';
import purify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import kotlin from 'highlight.js/lib/languages/kotlin';
import swift from 'highlight.js/lib/languages/swift';
import dart from 'highlight.js/lib/languages/dart';
import katex from 'katex';
import { parse as yaml } from 'yaml';
import { parse as toml } from 'smol-toml';

for (const [name, language] of Object.entries({ kotlin, swift, dart })) hljs.registerLanguage(name, language);
const post = (message) => window.ReactNativeWebView?.postMessage(JSON.stringify(message));
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = String(text);
  if (className) node.className = className;
  return node;
};
const nav = document.querySelector('nav');
const main = document.querySelector('main');
const sendCopy = (text) => post({ type: 'copy', text });
function button(label, fn, parent = nav) {
  const b = el('button', label);
  b.onclick = fn;
  parent.append(b);
  return b;
}
function grid(rows, parent = main, heading = true) {
  const table = el('table');
  for (const [i, cells] of rows.entries()) {
    const tr = el('tr');
    for (const cell of cells)
      tr.append(
        el(
          i === 0 && heading ? 'th' : 'td',
          cell instanceof Uint8Array ? '[' + cell.length + ' bytes]' : (cell ?? 'NULL'),
        ),
      );
    table.append(tr);
  }
  parent.append(table);
}
function csv(text, separator) {
  const rows = [];
  let row = [],
    field = '',
    quote = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && (quote || !field)) {
      if (quote && text[i + 1] === '"') {
        field += '"';
        i++;
      } else quote = !quote;
    } else if (!quote && (ch === separator || ch === '\n')) {
      row.push(field);
      field = '';
      if (ch === '\n') {
        rows.push(row);
        row = [];
      }
      if (row.length > 256 || rows.length >= 2000) break;
    } else field += ch;
  }
  if (field || row.length) rows.push([...row, field]);
  return rows;
}
function highlight(code, lang) {
  if (!lang || !hljs.getLanguage(lang) || code.textContent.length > 8000) return;
  code.innerHTML = hljs.highlight(code.textContent, { language: lang, ignoreIllegals: true }).value;
}
function list(text, options, labels) {
  main.className = 'listing wrap';
  const { ext, kind, line, column, first = 1 } = options;
  const lang =
    {
      tsx: 'typescript',
      jsx: 'javascript',
      kt: 'kotlin',
      sh: 'bash',
      zsh: 'bash',
      mjs: 'javascript',
      toml: 'ini',
      jsonc: 'json',
    }[ext] || ext;
  const rows = text.split('\n');
  const offset = options.end
    ? Math.max(0, rows.length - 15000)
    : Math.min(Math.max(0, rows.length - 15000), Math.max(0, (line || 0) - first - 500));
  const wrap = button(labels.wrap, () => wrap.classList.toggle('active', main.classList.toggle('wrap')));
  wrap.className = 'active';
  button(labels.end, () => window.scrollTo(0, document.body.scrollHeight));
  let selected;
  if (offset) main.append(el('p', labels.limit));
  for (let i = offset; i < rows.length && i < offset + 15000; i++) {
    const content = rows[i],
      index = first + i;
    const row = el('div', null, 'line');
    const number = el('span', index, 'num');
    number.onclick = () => sendCopy(content);
    const code = el('code', content || ' ');
    if (kind === 'diff') {
      if (content.startsWith('+')) row.classList.add('add');
      if (content.startsWith('-')) row.classList.add('remove');
      if (content.startsWith('@@')) row.classList.add('chunk');
    } else if (index !== line && rows.length <= 4000) highlight(code, lang);
    row.append(number, code);
    if (index === line) {
      row.classList.add('target');
      selected = row;
      if (column > 0 && content.length >= column)
        code.replaceChildren(
          content.slice(0, column - 1),
          el('mark', content[column - 1]),
          content.slice(column),
        );
    }
    main.append(row);
  }
  if (rows.length > offset + 15000) main.append(el('p', labels.limit));
  if (selected) requestAnimationFrame(() => selected.scrollIntoView({ block: 'center' }));
}
function config(text, ext) {
  if (ext === 'yml' || ext === 'yaml') return yaml(text, { maxAliasCount: 0 });
  if (ext === 'toml') return toml(text);
  if (ext === 'xml') {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror') || doc.doctype) throw Error();
    function expand(node, depth) {
      if (depth > 48) throw Error();
      if (!node.attributes.length && !node.children.length) return node.textContent;
      const values = Object.create(null);
      for (const a of node.attributes) values['@' + a.name] = a.value;
      for (const child of node.children) {
        const key = child.tagName;
        const value = expand(child, depth + 1);
        if (!(key in values)) values[key] = value;
        else if (Array.isArray(values[key])) values[key].push(value);
        else values[key] = [values[key], value];
      }
      const content = [...node.childNodes]
        .filter((c) => c.nodeType === 3)
        .map((c) => c.textContent.trim())
        .join('');
      if (content) values['#text'] = content;
      return values;
    }
    return { [doc.documentElement.tagName]: expand(doc.documentElement, 0) };
  }
  return JSON.parse(text);
}
function tree(value, parent, depth = 0) {
  if (value instanceof Date) value = value.toISOString();
  if (value === null || typeof value !== 'object') {
    parent.append(el('code', JSON.stringify(value)));
    return;
  }
  const entries = Object.entries(value);
  const d = el('details');
  d.open = depth < 2;
  d.append(el('summary', (Array.isArray(value) ? '[] ' : '{} ') + entries.length));
  parent.append(d);
  d.ontoggle = () => {
    if (!d.open || d.childElementCount > 1 || depth >= 40) return;
    for (const [key, v] of entries.slice(0, 1000)) {
      const child = el('div');
      child.append(el('b', key + '  '));
      tree(v, child, depth + 1);
      d.append(child);
    }
    if (entries.length > 1000) d.append(el('p', '…'));
  };
}
let diagramID = 0;
async function diagram(source, figure) {
  try {
    if (!window.mermaid || source.length > 32000 || /%%\s*{|^\s*---|^\s*click\s/im.test(source))
      throw Error();
    const { svg } = await window.mermaid.render('diagram' + ++diagramID, source);
    figure.innerHTML = purify.sanitize(svg, {
      USE_PROFILES: { svg: true, svgFilters: true },
      FORBID_TAGS: ['a', 'image', 'use', 'foreignObject', 'animate', 'set'],
    });
  } catch {
    figure.replaceChildren(el('pre', source));
  }
}
function math(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode())
    if (!walker.currentNode.parentElement.closest('pre,code') && walker.currentNode.data.includes('$'))
      nodes.push(walker.currentNode);
  for (const node of nodes) {
    const parts = node.data.split(/(\$\$[^$]+\$\$|\$[^$\n]+\$)/g);
    node.replaceWith(
      ...parts.map((v, i) => {
        if (i % 2 === 0 || v.length > 4096) return v;
        const display = v.startsWith('$$'),
          n = display ? 2 : 1;
        const span = el('span');
        katex.render(v.slice(n, -n), span, {
          output: 'mathml',
          displayMode: display,
          trust: false,
          throwOnError: false,
          maxSize: 10,
          maxExpand: 300,
        });
        return span;
      }),
    );
  }
}
let images = [];
window.previewImage = (index, data) => {
  if (images[index] && /^data:image\/(png|jpeg|gif|webp);base64,/.test(data)) images[index].src = data;
};
async function markdown(text, parent, labels) {
  const html = marked.parse(text, { gfm: true });
  const body = purify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    USE_PROFILES: { html: true },
    SANITIZE_NAMED_PROPS: true,
    FORBID_TAGS: [
      'style',
      'form',
      'button',
      'video',
      'audio',
      'source',
      'iframe',
      'object',
      'base',
      'meta',
      'link',
    ],
    FORBID_ATTR: ['style', 'srcset', 'name', 'target', 'action', 'formaction', 'autofocus', 'popover'],
  });
  for (const link of body.querySelectorAll('a')) {
    const path = link.getAttribute('href');
    link.removeAttribute('href');
    if (!path) continue;
    link.onclick = () => {
      if (path.startsWith('#')) document.getElementById(path.slice(1))?.scrollIntoView();
      else post({ type: 'link', path });
    };
  }
  for (const img of body.querySelectorAll('img')) {
    const path = img.getAttribute('src');
    if (!path || /^data:image\/(png|jpeg|gif|webp);base64,/i.test(path)) continue;
    img.removeAttribute('src');
    img.alt = img.alt || path;
    img.onclick = () => post({ type: 'link', path });
    if (images.length < 8 && !/^(?:[a-z][\w+.-]*:|[~/])/i.test(path))
      post({ type: 'image', path, index: images.push(img) - 1 });
  }
  parent.append(body);
  math(parent);
  for (const code of parent.querySelectorAll('pre > code')) {
    const source = code.textContent;
    const lang = code.className.replace(/^language-/, '');
    if (lang === 'mermaid') {
      const figure = el('figure');
      code.parentElement.replaceWith(figure);
      await diagram(source, figure);
    } else {
      highlight(code, lang);
      const pre = code.parentElement;
      pre.prepend(button(labels.copy, () => sendCopy(source), pre));
    }
  }
}
async function notebook(text, labels) {
  const { cells } = JSON.parse(text);
  const join = (s) => (Array.isArray(s) ? s.join('') : String(s ?? ''));
  for (const [i, cell] of cells.slice(0, 200).entries()) {
    const block = el('section');
    main.append(block);
    block.append(el('header', i + 1 + ' · ' + cell.cell_type));
    if (cell.cell_type === 'markdown') {
      await markdown(join(cell.source), block, labels);
      continue;
    }
    block.append(el('pre', join(cell.source)));
    for (const out of (cell.outputs || []).slice(0, 32)) {
      const image = out.data?.['image/png'];
      if (image) {
        const img = el('img');
        img.src = 'data:image/png;base64,' + join(image);
        block.append(img);
      } else
        block.append(el('pre', join(out.text ?? out.data?.['text/plain'] ?? out.traceback ?? out.ename)));
    }
  }
  if (cells.length > 200) main.append(el('p', labels.limit));
}

async function database(base64, labels) {
  const SQL = await window.initSqlJs();
  const db = new SQL.Database(Uint8Array.from(atob(base64), (x) => x.charCodeAt(0)));
  db.run('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
  const tables =
    db.exec(
      "SELECT name, sql FROM sqlite_schema WHERE type='table' AND sql NOT LIKE 'CREATE VIRTUAL%' ORDER BY name LIMIT 100",
    )[0]?.values || [];
  const select = el('select');
  nav.prepend(select);
  for (const [name] of tables) select.add(new Option(name));
  if (!tables.length) {
    db.close();
    main.append(el('p', labels.empty));
    return;
  }
  const show = () => {
    main.replaceChildren();
    const [name, schema] = tables[select.selectedIndex];
    main.append(el('pre', schema));
    const data = db.exec('SELECT * FROM "' + name.replaceAll('"', '""') + '" LIMIT 100')[0];
    if (data) grid([data.columns, ...data.values]);
    else main.append(el('p', labels.empty));
    main.append(el('small', labels.sample));
  };
  select.onchange = show;
  show();
}
function search(labels) {
  const input = el('input');
  input.placeholder = labels.search;
  input.type = 'search';
  const count = el('small');
  nav.append(input, count);
  let matches = [],
    idx = -1;
  function next(step = 1) {
    if (!matches.length) return;
    matches[idx]?.classList.remove('current');
    idx = (idx + step + matches.length) % matches.length;
    matches[idx].classList.add('current');
    matches[idx].scrollIntoView({ block: 'center' });
    count.textContent = idx + 1 + '/' + matches.length;
  }
  button('↑', () => next(-1));
  button('↓', () => next());
  input.oninput = () => {
    matches.forEach((n) => n.classList.remove('current', 'hit'));
    const q = input.value.toLowerCase();
    const lines = main.querySelectorAll('.line,tr,pre,p,li,h1,h2,h3,h4,details > div');
    matches = q ? [...lines].filter((n) => n.textContent.toLowerCase().includes(q)) : [];
    matches.forEach((n) => n.classList.add('hit'));
    count.textContent = q ? '0/' + matches.length : '';
    idx = -1;
    next();
  };
  input.onkeydown = (e) => {
    if (e.key === 'Enter') next();
  };
}

window.loadPreview = async (opts) => {
  const { kind, labels, ext } = opts;
  const text = opts.text.replace(/\r\n/g, '\n');
  images = [];
  nav.replaceChildren();
  main.replaceChildren();
  main.className = '';
  try {
    if (window.mermaid)
      window.mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: opts.dark ? 'dark' : 'default',
        htmlLabels: false,
        flowchart: { htmlLabels: false },
        suppressErrorRendering: true,
      });
    const structured = ['archive', 'office', 'sqlite'].includes(kind);
    const rich = ['html', 'svg', 'markdown', 'table', 'config', 'notebook', 'mermaid'].includes(kind);
    if (rich)
      button(opts.raw ? labels.render : labels.source, () => window.loadPreview({ ...opts, raw: !opts.raw }));
    if (!structured) button(labels.copy, () => sendCopy(text));
    if (opts.raw || (!rich && !structured)) list(text, opts, labels);
    else if (kind === 'archive' || kind === 'office') {
      const report = JSON.parse(text);
      for (const part of report.sections) {
        main.append(el('h3', part.name));
        grid(part.rows, main, false);
      }
      if (report.truncated) main.append(el('p', labels.limit));
    } else if (kind === 'sqlite') await database(text, labels);
    else if (kind === 'table') {
      const rows = csv(text, ext === 'tsv' ? '\t' : ',');
      grid(rows);
      if (rows.length >= 2000) main.append(el('p', labels.limit));
    } else if (kind === 'markdown') {
      await markdown(text, main, labels);
      const headings = main.querySelectorAll('h1,h2,h3,h4');
      if (headings.length) {
        const select = el('select');
        select.add(new Option(labels.contents));
        headings.forEach((h) => {
          h.id = h.textContent.trim().toLowerCase().replace(/\s+/g, '-');
          select.add(new Option(h.textContent.slice(0, 50)));
        });
        select.onchange = () => headings[select.selectedIndex - 1]?.scrollIntoView({ block: 'center' });
        nav.prepend(select);
      }
    } else if (kind === 'notebook') await notebook(text, labels);
    else if (kind === 'mermaid') await diagram(text, main);
    else if (kind === 'html' || kind === 'svg') {
      const frame = el('iframe');
      frame.setAttribute('sandbox', '');
      const policy =
        "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
      frame.srcdoc =
        '<meta http-equiv="Content-Security-Policy" content="' +
        policy +
        '"><style>svg{max-width:100%;height:auto}</style>' +
        purify.sanitize(text, {
          FORBID_TAGS: ['iframe', 'object', 'embed', 'form', 'a', 'meta', 'link', 'base', 'animate', 'set'],
          FORBID_ATTR: ['src', 'href', 'xlink:href', 'action', 'srcset', 'poster', 'background'],
        });
      main.append(frame);
    } else if (kind === 'config') {
      try {
        tree(config(text, ext), main);
      } catch {
        list(text, opts, labels);
      }
    }
    if (!['html', 'svg', 'mermaid'].includes(kind) || opts.raw) search(labels);
    if (!text) main.append(el('p', labels.empty));
    if (opts.end) requestAnimationFrame(() => window.scrollTo(0, document.body.scrollHeight));
    post({ type: 'ready' });
  } catch {
    main.replaceChildren(el('p', labels.error));
    post({ type: 'ready', failed: true });
  }
};
post({ type: 'load' });
