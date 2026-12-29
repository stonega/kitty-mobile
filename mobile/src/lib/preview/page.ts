import type { AppPalette } from '../appTheme';

type PreviewAssetKey = 'reader' | 'style' | 'diagrams' | 'sqlite';

const assetCache = new Map<PreviewAssetKey, string>();
const assetPending = new Map<PreviewAssetKey, Promise<string>>();

type NodeFs = {
  existsSync(path: string): boolean;
  readFileSync(path: string, encoding: 'utf8'): string;
};
type NodePath = {
  dirname(path: string): string;
  resolve(...paths: string[]): string;
};
type NodeUrl = {
  fileURLToPath(url: string): string;
};

function readNodeAsset(key: PreviewAssetKey): string | null {
  const proc = (
    globalThis as {
      process?: {
        cwd?: () => string;
        getBuiltinModule?: (id: string) => unknown;
      };
    }
  ).process;
  if (typeof proc?.getBuiltinModule !== 'function') return null;
  const fs = proc.getBuiltinModule('node:fs') as NodeFs | undefined;
  const path = proc.getBuiltinModule('node:path') as NodePath | undefined;
  if (!fs || !path) return null;

  const rel = `assets/generated/${key}.txt`;
  const candidates: string[] = [];
  if (typeof proc.cwd === 'function') {
    const cwd = proc.cwd();
    candidates.push(path.resolve(cwd, rel), path.resolve(cwd, 'mobile', rel));
  }
  const url = proc.getBuiltinModule('node:url') as NodeUrl | undefined;
  const match = new Error().stack?.match(/file:\/\/[^\s):]+/);
  if (url?.fileURLToPath && match) {
    try {
      candidates.push(path.resolve(path.dirname(url.fileURLToPath(match[0])), '../../..', rel));
    } catch {
      // ignore malformed stack URL
    }
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const text = fs.readFileSync(candidate, 'utf8');
      assetCache.set(key, text);
      return text;
    }
  }
  return null;
}

function getAssetModule(key: PreviewAssetKey): number {
  switch (key) {
    case 'reader':
      return require('../../../assets/generated/reader.txt') as number;
    case 'style':
      return require('../../../assets/generated/style.txt') as number;
    case 'diagrams':
      return require('../../../assets/generated/diagrams.txt') as number;
    case 'sqlite':
      return require('../../../assets/generated/sqlite.txt') as number;
  }
}

async function readBundledAssetText(moduleId: number): Promise<string> {
  const { Asset } = require('expo-asset') as typeof import('expo-asset');
  const asset = Asset.fromModule(moduleId);
  if (!asset.downloaded || !asset.localUri) {
    await asset.downloadAsync();
  }
  const uri = asset.localUri ?? asset.uri;
  if (!uri) {
    throw new Error('Failed to resolve preview asset URI');
  }
  if (uri.startsWith('file://')) {
    const { File } = require('expo-file-system') as typeof import('expo-file-system');
    return await new File(uri).text();
  }
  const response = await fetch(uri);
  if (!response.ok) {
    throw new Error(`Failed to fetch preview asset: ${response.status}`);
  }
  return await response.text();
}

function loadAsset(key: PreviewAssetKey): Promise<string> {
  const cached = assetCache.get(key);
  if (cached !== undefined) return Promise.resolve(cached);
  const nodeText = readNodeAsset(key);
  if (nodeText !== null) return Promise.resolve(nodeText);
  const pending = assetPending.get(key);
  if (pending) return pending;

  const task = readBundledAssetText(getAssetModule(key))
    .then((text) => {
      assetCache.set(key, text);
      assetPending.delete(key);
      return text;
    })
    .catch((err) => {
      assetPending.delete(key);
      throw err;
    });
  assetPending.set(key, task);
  return task;
}

function getSyncAsset(key: PreviewAssetKey): string | null {
  const cached = assetCache.get(key);
  if (cached !== undefined) return cached;
  return readNodeAsset(key);
}

function buildPreviewHtml(p: AppPalette, style: string, reader: string, extra: string): string {
  const theme = `:root{color-scheme:${p.isDark ? 'dark' : 'light'};--bg:${p.bg};--text:${p.text};--accent:${p.accent};--muted:${p.textMuted};--panel:${p.surface};--border:${p.border};--green:${p.success};--purple:${p.isDark ? '#ceacf8' : '#7044b2'};--orange:${p.warning}}`;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-km'; style-src 'unsafe-inline'; img-src data:; frame-src 'self' about:; base-uri 'none'; form-action 'none'">
<style>${theme}${style}</style></head><body><nav></nav><main></main>
<script nonce="km">${extra}
</script><script nonce="km">${reader}
</script></body></html>`;
}

// Synchronously returns the preview page HTML if all required assets are
// already cached in memory (or running under Node tests).
export function getCachedPreviewPage(p: AppPalette, diagram: boolean, database: boolean): string | null {
  const style = getSyncAsset('style');
  const reader = getSyncAsset('reader');
  if (style === null || reader === null) return null;
  const extraKey: PreviewAssetKey | null = diagram ? 'diagrams' : database ? 'sqlite' : null;
  const extra = extraKey ? getSyncAsset(extraKey) : '';
  if (extra === null) return null;
  return buildPreviewHtml(p, style, reader, extra);
}

// Only application resources go into this document. Content arrives as data
// after the WebView has loaded. No path, bridge URL or auth header is injected.
export async function loadPreviewPage(p: AppPalette, diagram: boolean, database: boolean): Promise<string> {
  const extraKey: PreviewAssetKey | null = diagram ? 'diagrams' : database ? 'sqlite' : null;
  const [style, reader, extra] = await Promise.all([
    loadAsset('style'),
    loadAsset('reader'),
    extraKey ? loadAsset(extraKey) : Promise.resolve(''),
  ]);
  return buildPreviewHtml(p, style, reader, extra);
}

// Synchronous compatibility helper (used by Node tests and cached callers).
export function previewPage(p: AppPalette, diagram: boolean, database: boolean): string {
  const cached = getCachedPreviewPage(p, diagram, database);
  if (cached !== null) return cached;
  throw new Error('Preview assets are not loaded yet; call loadPreviewPage() first.');
}
