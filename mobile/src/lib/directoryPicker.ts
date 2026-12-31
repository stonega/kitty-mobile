import type { DirEntry } from './preview/client.ts';

export type DirectoryCrumb = {
  label: string;
  path: string;
};

export function initialBrowsePath(value: string, paneCwd?: string): string {
  return value.trim() || paneCwd?.trim() || '~';
}

export function stripTrailingSlash(path: string): string {
  if (!path || path === '/') return path;
  return path.replace(/\/+$/, '');
}

export function buildDirectoryCrumbs(fullPath: string, homePath?: string): DirectoryCrumb[] {
  const clean = stripTrailingSlash(fullPath.trim());
  if (!clean) return [];
  if (clean === '/') return [{ label: '/', path: '/' }];

  const cleanHome = homePath ? stripTrailingSlash(homePath.trim()) : '';
  if (cleanHome && (clean === cleanHome || clean.startsWith(cleanHome + '/'))) {
    const crumbs: DirectoryCrumb[] = [{ label: '~', path: cleanHome }];
    const rel = clean.slice(cleanHome.length).replace(/^\/+/, '');
    if (!rel) return crumbs;
    let acc = cleanHome;
    for (const part of rel.split('/').filter(Boolean)) {
      acc += '/' + part;
      crumbs.push({ label: part, path: acc });
    }
    return crumbs;
  }

  const parts = clean.split('/').filter(Boolean);
  const crumbs: DirectoryCrumb[] = [];
  let acc = '';
  for (const part of parts) {
    acc += '/' + part;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

export function filterDirectories(
  entries: DirEntry[],
  opts: { query?: string; showHidden?: boolean } = {},
): DirEntry[] {
  const q = (opts.query ?? '').trim().toLowerCase();
  const showHidden = Boolean(opts.showHidden);
  return entries.filter((item) => {
    if (!item.is_dir) return false;
    if (!showHidden && item.name.startsWith('.')) return false;
    if (q && !item.name.toLowerCase().includes(q)) return false;
    return true;
  });
}

export function shouldFallbackBrowsePath(
  requestedPath: string,
  error: unknown,
  fallbackCwd?: string,
): string | null {
  if (requestedPath !== '~') return null;
  const code = error instanceof Error ? error.message : '';
  if (code !== 'unavailable') return null;
  const fallback = (fallbackCwd ?? '').trim();
  if (!fallback || !fallback.startsWith('/')) return null;
  return fallback;
}
