export type FileLink = { target: string; start: number; end: number };
export type PreviewTarget = { path: string; line?: number; column?: number };
export type TerminalLink = { target: string; label: string };
export type LinkRequest = {
  links: TerminalLink[];
  mode: 'tap' | 'menu' | 'nearby' | 'list';
};

export function systemFile(path: string): boolean {
  return /\.(?:pdf|epub|mobi|azw3?|djvu|rtf|doc|xls|ppt|docm|xlsm|pptm|odt|ods|odp|pages|numbers|psd|ai|eps|tiff?|ico|raw|dng|cr2|nef|svgz|avi|wmv|flv|mpe?g|3gp|m2ts|vob|aiff?|wma|m4b|mid|midi|amr|ape|7z|rar|bz2|xz|zst|lz4|tbz2?|txz|jar|iso|dmg|ttf|otf|woff2?|bin|dat|wasm|parquet|feather|glb|usdz|stl)$/i.test(path);
}

export function fileLinks(line: string): FileLink[] {
  const found: FileLink[] = [];
  const tokens =
    /(?:^|[\s([{"'`<>=,;:，：])("[^"\n]+"|'[^'\n]+'|`[^`\n]+`|(?:\\ |[^\s"'`<>\[\]{}()，。；：])+)/gu;
  for (const match of line.matchAll(tokens)) {
    const token = match[1];
    const quoted = /^["'`]/.test(token);
    const prefix = quoted ? '' : token.match(/^(?:请打开|请查看|请参考|详见|参见)(?=[a-zA-Z_]|\.\.?\/|~\/)/u)?.[0] ?? '';
    const raw = quoted ? token.slice(1, -1) : token.slice(prefix.length).replace(/[.,;:!?]+$/, '');
    const start = match.index! + match[0].length - token.length + Number(quoted) + prefix.length;
    const target = raw.replace(/\\ /g, ' ');
    if (
      !target ||
      target.length > 4096 ||
      (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(target) && !/^file:\/\//i.test(target))
    )
      continue;
    const name = target.replace(/(?::\d+(?::\d+)?|#L\d+(?:C\d+)?)$/i, '');
    if (/^[\w+.-]+:/.test(name) && !/^file:\/\//i.test(name)) continue;
    if (/^\/(?:help|model|status|permissions|new|resume|clear|compact|diff|review|init|exit|quit|plan|mcp|skills|config|login|logout)$/.test(name)) continue;
    if (
      /^(?:file:\/\/|~\/|\.{0,2}\/).+[^/]$/i.test(name) ||
      /\/[^/]+\.[\w+-]{1,20}$/.test(name) ||
      systemFile(name) ||
      /^\.(?:env(?:\.[\w.-]+)?|gitignore|gitattributes|gitmodules|dockerignore|editorconfig|npmrc|nvmrc|prettierrc|eslintrc|bashrc|zshrc)$/i.test(name) ||
      /(?:^|\/)(?:Makefile|Dockerfile|README|LICENSE|CHANGELOG|Gemfile|Procfile|CMakeLists\.txt)$/i.test(
        name,
      ) ||
      /\.(?:md|mdown|markdown|mmd|mermaid|mdx|txt|log|out|err|csv|tsv|diff|patch|jsonc?|jsonl|ya?ml|toml|ini|conf|cfg|xml|html?|svg|css|scss|less|vue|svelte|astro|jsx?|tsx?|[mc][jt]s|pyi?|rb|go|rs|sh|fish|zsh|bash|c|cc|cpp|h|hpp|m|mm|cs|java|kt|kts|swift|php|dart|scala|sql|lua|pl|r|exs?|erl|hs|zig|proto|gradle|mod|sum|lock|ipynb|sqlite3?|db3?|docx|xlsx|pptx|zip|tar|tgz|gz|png|jpe?g|webp|gif|heic|heif|avif|bmp|mp4|m4v|mkv|webm|mov|mp3|wav|opus|ogg|oga|aac|flac|m4a)$/i.test(
        name,
      )
    ) {
      found.push({ target, start, end: start + raw.length });
    }
  }
  return found;
}

export function parseTarget(value: string): PreviewTarget | null {
  if (!value || value.length > 4096) return null;
  const match = /(?::(\d+)(?::(\d+))?|#L(\d+)(?:C(\d+))?)$/i.exec(value);
  let path = match ? value.slice(0, match.index) : value;
  if (/^file:/i.test(path)) {
    if (!/^file:\/\/(?:localhost)?\/(?!\/)/i.test(path) || /[?#]/.test(path)) return null;
    try {
      path = decodeURIComponent(path.replace(/^file:\/\/(?:localhost)?/i, ''));
    } catch {
      return null;
    }
  }
  if (!path || /^(?:[a-z][a-z\d+.-]*:|\/\/)|[\x00-\x1f\x7f]/i.test(path)) return null;
  if (!match) return { path };
  return { path, line: Number(match[1] || match[3]), column: Number(match[2] || match[4]) || 1 };
}

// Only terminal links can open web URLs. Document previews stay file-only.
export function parseTerminalTarget(value: string): PreviewTarget | { url: string } | null {
  if (!/^https?:\/\/[^/]/i.test(value)) return parseTarget(value);
  if (value.length > 4096 || /[\s\\\x00-\x1f\x7f]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (!url.hostname || url.username || url.password) return null;
    return { url: url.href };
  } catch {
    return null;
  }
}

// Recheck WebView data before using a destination in native UI or calling the OS.
export function validLinks(items: TerminalLink[]): TerminalLink[] {
  const unique = new Map<string, TerminalLink>();
  for (const item of items) {
    if (typeof item?.target !== 'string' || typeof item.label !== 'string' ||
        unique.has(item.target) || !parseTerminalTarget(item.target)) continue;
    unique.set(item.target, { target: item.target, label: item.label.slice(0, 4096) || item.target });
  }
  return [...unique.values()];
}

// Explicit OSC ranges take priority, including rejected targets. Never reinterpret
// a misleading link label as a file path or a different web address.
export function terminalLinks(text: string, explicit: FileLink[] = []): FileLink[] {
  const hits = [...explicit];
  const overlaps = (start: number, end: number) =>
    hits.some((h) => h.start < end && start < h.end);
  const web = /(?:^|[\s([{"'<>\x60，。：；\u4e00-\u9fff])((?:https?:\/\/|www\.|(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d+)[^\s"'<>\x60，。；！？]*)/giu;
  for (const match of text.matchAll(web)) {
    const start = match.index! + match[0].length - match[1].length;
    let label = match[1].replace(/[.,;:!?}\x60]+$/, '');
    // Preserve balanced parentheses in paths such as /wiki/Kitty_(terminal).
    for (const [left, right] of [['(', ')'], ['[', ']']]) {
      const extra = label.split(right).length - label.split(left).length;
      for (let i = 0; i < extra && label.endsWith(right); i++) label = label.slice(0, -1);
    }
    const end = start + label.length;
    if (overlaps(start, end)) continue;
    const target = /^https?:/i.test(label) ? label : (/^www\./i.test(label) ? 'https://' : 'http://') + label;
    hits.push({ start, end, target });
  }
  // File matches are already disjoint. Only check them against higher-priority ranges.
  const files = fileLinks(text).filter(hit => !overlaps(hit.start, hit.end));
  return hits.concat(files).filter((hit) => parseTerminalTarget(hit.target)).sort((a, b) => a.start - b.start);
}

// Keep open OSC spans across hard line breaks, but index the stripped text
// so search highlighting and link labels refer to the same character ranges.
export function readerLines(ansi: string, strip: (value: string) => string) {
  let target = '';
  return ansi.split(/\r?\n/).map((raw) => {
    const text = strip(raw);
    const explicit: FileLink[] = [];
    let start = 0;
    for (const m of raw.matchAll(/\x1b\]8;[^;\x07\x1b]*;([^\x07\x1b]*)(?:\x07|\x1b\\)/g)) {
      const end = strip(raw.slice(0, m.index)).length;
      if (target && start < end) explicit.push({ start, end, target });
      start = end;
      target = m[1];
    }
    if (target && start < text.length) explicit.push({ start, end: text.length, target });
    return { text, links: terminalLinks(text, explicit) };
  });
}
