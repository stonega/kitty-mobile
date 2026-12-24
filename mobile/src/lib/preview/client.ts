import { trustedTransport } from '../development.ts';
import { systemFile, type PreviewTarget } from '../fileLinks.ts';

export type Context = {
  base: string;
  token: string;
  socket: string;
  id: number;
  pid: number;
  cwd: string;
};
export type FileInfo = {
  id: string;
  path: string;
  size: number;
  kind: string;
  version: string;
  modified: number;
};
export type Document = {
  text: string;
  start: number;
  next: number;
};
export type DirEntry = {
  name: string;
  path: string;
  is_dir: boolean;
  kind?: string;
  size: number;
  modified: number;
};
export type DirListing = {
  path: string;
  cwd: string;
  parent?: string;
  entries: DirEntry[];
  truncated?: boolean;
};
export const pageSize = 256 * 1024;
export const maxEditSize = 2 * 1024 * 1024;
const cap = 8 * 1024 * 1024;
const editableKinds = new Set([
  'code',
  'text',
  'markdown',
  'config',
  'table',
  'html',
  'svg',
  'mermaid',
  'diff',
  'notebook',
]);

export function isEditableFile(file: Pick<FileInfo, 'kind' | 'path' | 'size'>): boolean {
  if (!editableKinds.has(file.kind)) return false;
  if (file.kind === 'code' && systemFile(file.path)) return false;
  return file.size <= maxEditSize;
}

export function localName(path: string) {
  const name = path
    .split('/')
    .pop()
    ?.replace(/[\\/:*?"<>|%#\x00-\x1f\x7f]/g, '_');
  if (!name || name === '.' || name === '..') throw Error('invalid');
  return name;
}

export function source(ctx: Context, file: FileInfo) {
  return { uri: ctx.base + '/api/preview/' + file.id, headers: { Authorization: 'Bearer ' + ctx.token } };
}

export async function openFile(
  ctx: Context,
  target: PreviewTarget,
  signal: AbortSignal,
  parent?: string,
): Promise<FileInfo> {
  if (!trustedTransport(ctx.base)) throw Error('secure');
  const { socket, id, pid, cwd } = ctx;
  const res = await fetch(ctx.base + '/api/preview/open', {
    method: 'POST',
    signal,
    headers: { Authorization: 'Bearer ' + ctx.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: target.path, socket, id, pid, cwd, parent }),
  });
  const file = await res.json().catch(() => null);
  if (res.status === 403 && file?.error === 'access_required') throw Error('upgrade');
  if (!res.ok) throw Error(file?.error || (res.status === 404 ? 'upgrade' : 'unavailable'));
  if (
    !file ||
    !/^[a-f0-9]{32}$/.test(file.id) ||
    typeof file.path !== 'string' ||
    typeof file.kind !== 'string' ||
    !Number.isSafeInteger(file.size) ||
    file.size < 0
  )
    throw Error('invalid');
  return file;
}

export function release(ctx: Context, file: FileInfo) {
  const { uri, headers } = source(ctx, file);
  void fetch(uri, { method: 'DELETE', headers }).catch(() => {});
}

function base64(bytes: Uint8Array) {
  const parts: string[] = [];
  // Use multiples of three so intermediate chunks need no padding.
  for (let i = 0; i < bytes.length; i += 12288)
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 12288))));
  return parts.join('');
}

export async function readDocument(
  ctx: Context,
  file: FileInfo,
  signal: AbortSignal,
  start = 0,
): Promise<Document> {
  const { uri, headers } = source(ctx, file);
  const summary = ['office', 'archive'].includes(file.kind);
  const binary = file.kind === 'sqlite' || file.kind === 'image';
  const paged = ['code', 'text', 'diff'].includes(file.kind);
  // The bridge defaults to source code for unfamiliar extensions.
  if (file.kind === 'unsupported' || (file.kind === 'code' && systemFile(file.path)))
    throw Error('unsupported');
  if (!paged && !summary && file.size > cap) throw Error('limit');
  const end = paged ? Math.min(start + pageSize, file.size) : file.size;
  const partial = paged && (start > 0 || end < file.size);
  const res = await fetch(uri + (summary ? '?view=summary' : ''), {
    signal,
    headers: partial ? { ...headers, Range: 'bytes=' + start + '-' + (end - 1) } : headers,
  });
  if (!res.ok || (partial && res.status !== 206))
    throw Error([409, 410].includes(res.status) ? 'changed' : res.status === 422 ? 'limit' : 'unavailable');
  const data = new Uint8Array(await res.arrayBuffer());
  if (binary) return { text: base64(data), start, next: end };
  if (data.includes(0)) throw Error('unsupported');
  // Don't split a UTF-8 character at the byte boundary.
  let length = data.length;
  if (end < file.size && length) {
    let i = length - 1;
    while (i > 0 && data[i] >> 6 === 2) i--;
    const width = data[i] >= 240 ? 4 : data[i] >= 224 ? 3 : data[i] >= 192 ? 2 : 1;
    if (i + width > length) length = i;
  }
  if (paged && start + length < file.size && length > 0) {
    const newline = data.lastIndexOf(10, length - 1);
    if (newline >= length / 2) length = newline + 1;
  }
  const text = new TextDecoder().decode(data.subarray(0, length));
  if (file.kind === 'code') {
    // Keep unknown text formats readable even if a few characters were lost.
    const invalid = text.match(/[\x01-\x08\x0e-\x1a\x1c-\x1f\uFFFD]/g)?.length ?? 0;
    if (invalid > text.length / 50) throw Error('unsupported');
  }
  return { text, start, next: start + length };
}

export async function listDirectory(
  ctx: Context,
  path: string,
  signal: AbortSignal,
): Promise<DirListing> {
  if (!trustedTransport(ctx.base)) throw Error('secure');
  const { socket, id, pid, cwd } = ctx;
  const res = await fetch(ctx.base + '/api/preview/list', {
    method: 'POST',
    signal,
    headers: { Authorization: 'Bearer ' + ctx.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, socket, id, pid, cwd }),
  });
  const data = await res.json().catch(() => null);
  if (res.status === 403 && data?.error === 'access_required') throw Error('upgrade');
  if (!res.ok) throw Error(data?.error || (res.status === 404 ? 'upgrade' : 'unavailable'));
  if (!data || typeof data.path !== 'string' || !Array.isArray(data.entries)) throw Error('invalid');
  return data;
}

export async function readTextForEdit(
  ctx: Context,
  file: FileInfo,
  signal: AbortSignal,
): Promise<string> {
  if (!editableKinds.has(file.kind) || (file.kind === 'code' && systemFile(file.path)))
    throw Error('unsupported');
  if (file.size > maxEditSize) throw Error('limit');
  const { uri, headers } = source(ctx, file);
  const res = await fetch(uri, { signal, headers });
  if (!res.ok)
    throw Error([409, 410].includes(res.status) ? 'changed' : res.status === 422 ? 'limit' : 'unavailable');
  const data = new Uint8Array(await res.arrayBuffer());
  if (data.length > maxEditSize) throw Error('limit');
  if (data.includes(0)) throw Error('unsupported');
  const text = new TextDecoder().decode(data);
  if (file.kind === 'code') {
    const invalid = text.match(/[\x01-\x08\x0e-\x1a\x1c-\x1f\uFFFD]/g)?.length ?? 0;
    if (invalid > text.length / 50) throw Error('unsupported');
  }
  return text;
}

export async function saveFile(
  ctx: Context,
  path: string,
  content: string,
  signal: AbortSignal,
  version?: string,
): Promise<FileInfo> {
  if (!trustedTransport(ctx.base)) throw Error('secure');
  if (new TextEncoder().encode(content).length > maxEditSize) throw Error('limit');
  const { socket, id, pid, cwd } = ctx;
  const res = await fetch(ctx.base + '/api/preview/save', {
    method: 'POST',
    signal,
    headers: { Authorization: 'Bearer ' + ctx.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, socket, id, pid, cwd, version: version ?? '', content }),
  });
  const file = await res.json().catch(() => null);
  if (res.status === 403 && file?.error === 'access_required') throw Error('upgrade');
  if (!res.ok)
    throw Error(
      file?.error ||
        (res.status === 404
          ? 'upgrade'
          : res.status === 409
            ? 'changed'
            : res.status === 413
              ? 'limit'
              : res.status === 422
                ? 'unsupported'
                : 'unavailable'),
    );
  if (
    !file ||
    !/^[a-f0-9]{32}$/.test(file.id) ||
    typeof file.path !== 'string' ||
    typeof file.kind !== 'string' ||
    !Number.isSafeInteger(file.size) ||
    file.size < 0
  )
    throw Error('invalid');
  return file;
}

export function safeDecodePath(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export async function inlineImage(ctx: Context, parent: FileInfo, raw: string, signal: AbortSignal) {
  if (!raw || raw.length > 2048 || /^(?:[a-z][\w+.-]*:|[~/])/i.test(raw)) return;
  const path = safeDecodePath(raw);
  if (/^(?:[~/])|:\/\//.test(path)) return;
  const ext = path.split('.').pop()?.toLowerCase();
  if (!ext || !['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)) return;
  const file = await openFile(ctx, { path }, signal, parent.id);
  try {
    if (file.kind !== 'image' || file.size > 2 * 1024 * 1024) return;
    const { text } = await readDocument(ctx, file, signal);
    return 'data:image/' + (ext === 'jpg' ? 'jpeg' : ext) + ';base64,' + text;
  } finally {
    release(ctx, file);
  }
}
