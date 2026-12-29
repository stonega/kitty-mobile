// Externalized xterm WebView HTML loader.
// In React Native / Metro, assets/xterm/xterm.txt is bundled as a static raw
// asset and loaded lazily on demand (never embedded inside the Hermes .hbc).
// In Node test runs, XTERM_HTML is read synchronously from assets/xterm/xterm.txt.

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

let cachedHtml: string | null = null;
let pendingHtml: Promise<string> | null = null;

function readNodeXtermHtml(): string | null {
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

  const rel = 'assets/xterm/xterm.txt';
  const candidates: string[] = [];
  if (typeof proc.cwd === 'function') {
    const cwd = proc.cwd();
    candidates.push(path.resolve(cwd, rel), path.resolve(cwd, 'mobile', rel));
  }
  const url = proc.getBuiltinModule('node:url') as NodeUrl | undefined;
  const match = new Error().stack?.match(/file:\/\/[^\s):]+/);
  if (url?.fileURLToPath && match) {
    try {
      candidates.push(path.resolve(path.dirname(url.fileURLToPath(match[0])), '../..', rel));
    } catch {
      // ignore malformed stack URL
    }
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return fs.readFileSync(candidate, 'utf8');
    }
  }
  return null;
}

export const XTERM_HTML: string = (() => {
  const nodeHtml = readNodeXtermHtml();
  if (nodeHtml !== null) {
    cachedHtml = nodeHtml;
    return nodeHtml;
  }
  return '';
})();

export function getCachedXtermHtml(): string | null {
  return cachedHtml;
}

async function readBundledXtermHtml(): Promise<string> {
  const { Asset } = require('expo-asset') as typeof import('expo-asset');
  const assetModule = require('../../assets/xterm/xterm.txt') as number;
  const asset = Asset.fromModule(assetModule);
  if (!asset.downloaded || !asset.localUri) {
    await asset.downloadAsync();
  }
  const uri = asset.localUri ?? asset.uri;
  if (!uri) {
    throw new Error('Failed to resolve xterm HTML asset URI');
  }
  if (uri.startsWith('file://')) {
    const { File } = require('expo-file-system') as typeof import('expo-file-system');
    return await new File(uri).text();
  }
  const response = await fetch(uri);
  if (!response.ok) {
    throw new Error(`Failed to fetch xterm HTML asset: ${response.status}`);
  }
  return await response.text();
}

export function loadXtermHtml(): Promise<string> {
  if (cachedHtml !== null) return Promise.resolve(cachedHtml);
  const nodeHtml = readNodeXtermHtml();
  if (nodeHtml !== null) {
    cachedHtml = nodeHtml;
    return Promise.resolve(nodeHtml);
  }
  if (pendingHtml) return pendingHtml;

  pendingHtml = readBundledXtermHtml()
    .then((html) => {
      cachedHtml = html;
      pendingHtml = null;
      return html;
    })
    .catch((err) => {
      pendingHtml = null;
      throw err;
    });
  return pendingHtml;
}
