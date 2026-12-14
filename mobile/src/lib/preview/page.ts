import type { AppPalette } from '../appTheme';
import { reader } from './generated/reader.ts';
import { style } from './generated/style.ts';
import { diagrams } from './generated/diagrams.ts';
import { sqlite } from './generated/sqlite.ts';

// Only application resources go into this document. Content arrives as data
// after the WebView has loaded. No path, bridge URL or auth header is injected.
export function previewPage(p: AppPalette, diagram: boolean, database: boolean) {
  const extra = diagram ? diagrams : database ? sqlite : '';
  const theme = `:root{color-scheme:${p.isDark ? 'dark' : 'light'};--bg:${p.bg};--text:${p.text};--accent:${p.accent};--muted:${p.textMuted};--panel:${p.surface};--border:${p.border};--green:${p.success};--purple:${p.isDark ? '#ceacf8' : '#7044b2'};--orange:${p.warning}}`;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-km'; style-src 'unsafe-inline'; img-src data:; frame-src 'self' about:; base-uri 'none'; form-action 'none'">
<style>${theme}${style}</style></head><body><nav></nav><main></main>
<script nonce="km">${extra}
</script><script nonce="km">${reader}
</script></body></html>`;
}
