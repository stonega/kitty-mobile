export type FileLink = { target: string; start: number; end: number };
export type PreviewTarget = { path: string; line?: number; column?: number };

// Also embedded in the offline terminal bundle. Keep both functions standalone.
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
    const raw = quoted ? token.slice(1, -1) : token.replace(/[.,;:!?]+$/, '');
    const start = match.index! + match[0].length - token.length + Number(quoted);
    const target = raw.replace(/\\ /g, ' ');
    if (
      !target ||
      target.length > 4096 ||
      (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(target) && !/^file:\/\//i.test(target))
    )
      continue;
    const name = target.replace(/(?::\d+(?::\d+)?|#L\d+(?:C\d+)?)$/i, '');
    if (/^[\w+.-]+:/.test(name) && !/^file:\/\//i.test(name)) continue;
    if (
      /^(?:file:\/\/|~\/|\.{0,2}\/).+[^/]$/i.test(name) ||
      /\/[^/]+\.[\w+-]{1,20}$/.test(name) ||
      systemFile(name) ||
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

// OSC targets disappear when ANSI escapes are removed. Record their ranges in
// the same plain string the Reader searches, even when labels contain color.
export function readerLines(ansi: string, strip: (value: string) => string) {
  return ansi.split(/\r?\n/).map((raw) => {
    const text = strip(raw);
    const links: FileLink[] = [];
    for (const m of raw.matchAll(
      /\x1b\]8;[^;\x07\x1b]*;([^\x07\x1b]+)(?:\x07|\x1b\\)(.*?)\x1b\]8;;(?:\x07|\x1b\\)/g,
    )) {
      const start = strip(raw.slice(0, m.index)).length;
      links.push({ start, end: start + strip(m[2]).length, target: m[1] });
    }
    for (const hit of fileLinks(text)) {
      if (!links.some((other) => hit.start < other.end && hit.end > other.start)) links.push(hit);
    }
    return { text, links: links.filter((a) => parseTarget(a.target)).sort((a, b) => a.start - b.start) };
  });
}
