import type {
  RouteType,
  ServerConfig,
  ServerMetrics,
  SessionsResponse,
  TerminalThemeColors,
} from '../types/kitty';
import { getServerUrls, isLanUrl, isTailnet } from './serverProfiles.ts';
import {
  DeviceUnreachableError,
  resolveDevice,
  type ResolveDeviceOptions,
  type VerifiedRoutes,
} from './deviceRoutes.ts';
import { rememberVerifiedEndpoint } from './endpointCache.ts';
export { isLanUrl } from './serverProfiles.ts';

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

const LAN_PROBE_TIMEOUT_MS = 650;
const REMOTE_PROBE_TIMEOUT_MS = 1500;
const MANUAL_LAN_PREFERENCE_WINDOW_MS = 150;

export interface ResolvedEndpoint {
  url: string;
  route: RouteType;
  latencyMs?: number;
  verified?: VerifiedRoutes;
}

function probeEndpoints(
  urls: string[],
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<{ url: string; latencyMs: number } | undefined> {
  if (!urls.length) return Promise.resolve(undefined);
  // All LAN candidates share one deadline. Stop as soon as one bridge responds.
  return new Promise((resolve) => {
    const controller = new AbortController();
    const startedAt = Date.now();
    let pending = urls.length;

    const onExternalAbort = () => finish();
    const timer = setTimeout(() => finish(), timeoutMs);

    function finish(url?: string) {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
      controller.abort();
      resolve(url ? { url, latencyMs: Math.max(1, Date.now() - startedAt) } : undefined);
    }

    if (externalSignal) {
      if (externalSignal.aborted) {
        finish();
        return;
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    for (const url of urls) {
      checkHealth(url, controller.signal).then(
        () => finish(url),
        () => {
          if (--pending === 0) finish();
        }
      );
    }
  });
}

// Only new pinned devices can be saved pending connectivity. Never replace
// existing credentials offline or turn a failed identity check into success.
export async function resolveForPairing(cfg: ServerConfig, isNew: boolean) {
  try {
    return await resolveBestEndpoint(cfg);
  } catch (err) {
    if (err instanceof DeviceUnreachableError && isNew && cfg.deviceId && cfg.remoteUrls?.some(isTailnet)) {
      return null;
    }
    throw err;
  }
}

export async function resolveBestEndpoint(
  cfg: ServerConfig,
  options?: ResolveDeviceOptions
): Promise<ResolvedEndpoint> {
  if (cfg.deviceId) {
    const resolved = await resolveDevice(cfg, false, options);
    rememberVerifiedEndpoint(cfg, resolved);
    return resolved;
  }
  const { localUrls, remoteUrl } = getServerUrls(cfg);
  const preferred = cfg.preferredUrl?.trim().replace(/\/+$/, '') || '';
  const allUrls = [...localUrls, ...(remoteUrl ? [remoteUrl] : [])];
  if (preferred && allUrls.includes(preferred)) {
    const route: RouteType = isLanUrl(preferred) ? 'lan' : 'remote';
    const probed = await probeEndpoints([preferred], route === 'lan' ? LAN_PROBE_TIMEOUT_MS : REMOTE_PROBE_TIMEOUT_MS);
    const resolved: ResolvedEndpoint = probed ? { ...probed, route } : { url: preferred, route };
    if (probed) rememberVerifiedEndpoint(cfg, resolved);
    return resolved;
  }

  const hintOrigin =
    options?.lastRouteHint?.routeKind === 'remote'
      ? normalizeBaseUrl(options.lastRouteHint.origin)
      : '';
  let remoteOrigin = '';
  if (remoteUrl) {
    try {
      remoteOrigin = new URL(remoteUrl).origin;
    } catch {
      remoteOrigin = normalizeBaseUrl(remoteUrl);
    }
  }
  if (hintOrigin && remoteUrl && localUrls.length > 0 && hintOrigin === remoteOrigin) {
    const startedAt = Date.now();
    const lanCancel = new AbortController();
    const remoteCancel = new AbortController();
    const lanPromise = probeEndpoints(localUrls, LAN_PROBE_TIMEOUT_MS, lanCancel.signal);
    const remotePromise = probeEndpoints([remoteUrl], REMOTE_PROBE_TIMEOUT_MS, remoteCancel.signal);
    const winner = await Promise.race([
      lanPromise.then((result) => ({ kind: 'lan' as const, result })),
      remotePromise.then((result) => ({ kind: 'remote' as const, result })),
    ]);
    if (winner.kind === 'lan') {
      if (winner.result) {
        remoteCancel.abort();
        const resolved: ResolvedEndpoint = { ...winner.result, route: 'lan' };
        rememberVerifiedEndpoint(cfg, resolved);
        return resolved;
      }
      const remoteResult = await remotePromise;
      if (remoteResult) {
        const resolved: ResolvedEndpoint = { ...remoteResult, route: 'remote' };
        rememberVerifiedEndpoint(cfg, resolved);
        return resolved;
      }
    } else if (winner.result) {
      const remainingLanWindow = Math.max(0, MANUAL_LAN_PREFERENCE_WINDOW_MS - (Date.now() - startedAt));
      let lanWithinWindow: Awaited<typeof lanPromise> = undefined;
      if (remainingLanWindow > 0) {
        lanWithinWindow = await new Promise<Awaited<typeof lanPromise>>((resolve) => {
          let settled = false;
          const timer = setTimeout(() => {
            if (!settled) {
              settled = true;
              resolve(undefined);
            }
          }, remainingLanWindow);
          void lanPromise.then((result) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(result);
            }
          });
        });
      }
      if (lanWithinWindow) {
        const resolved: ResolvedEndpoint = { ...lanWithinWindow, route: 'lan' };
        rememberVerifiedEndpoint(cfg, resolved);
        return resolved;
      }
      lanCancel.abort();
      const resolved: ResolvedEndpoint = { ...winner.result, route: 'remote' };
      rememberVerifiedEndpoint(cfg, resolved);
      return resolved;
    } else {
      const lanResult = await lanPromise;
      if (lanResult) {
        const resolved: ResolvedEndpoint = { ...lanResult, route: 'lan' };
        rememberVerifiedEndpoint(cfg, resolved);
        return resolved;
      }
    }
    return { url: remoteUrl, route: 'remote' };
  }

  const lan = await probeEndpoints(localUrls, LAN_PROBE_TIMEOUT_MS);
  if (lan) {
    const resolved: ResolvedEndpoint = { ...lan, route: 'lan' };
    rememberVerifiedEndpoint(cfg, resolved);
    return resolved;
  }
  if (remoteUrl) {
    const remote = await probeEndpoints([remoteUrl], REMOTE_PROBE_TIMEOUT_MS);
    if (remote) {
      const resolved: ResolvedEndpoint = { ...remote, route: 'remote' };
      rememberVerifiedEndpoint(cfg, resolved);
      return resolved;
    }
  }
  // Still allow a direct connection attempt when the health check timed out.
  if (remoteUrl) return { url: remoteUrl, route: 'remote' };
  return { url: localUrls[0] || '', route: localUrls.length ? 'lan' : 'remote' };
}

export async function checkHealth(
  url: string,
  signal?: AbortSignal
): Promise<{ ok: boolean; version?: string }> {
  const base = normalizeBaseUrl(url);
  const res = await fetch(`${base}/api/health`, { signal });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const health = await res.json();
  if (health?.ok !== true) throw new Error('Invalid bridge health response');
  return health;
}

export async function fetchMetrics(cfg: ServerConfig): Promise<ServerMetrics> {
  const base = normalizeBaseUrl(cfg.url);
  const res = await fetch(`${base}/api/metrics`, {
    headers: {
      Authorization: `Bearer ${cfg.token}`,
    },
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to fetch metrics'));
  }
  return res.json();
}

export async function fetchSessions(
  cfg: ServerConfig,
  options: { preview?: boolean } = {}
): Promise<SessionsResponse> {
  const base = normalizeBaseUrl(cfg.url);
  const query = options.preview === false ? '?preview=false' : '';
  const res = await fetch(`${base}/api/sessions${query}`, {
    headers: {
      Authorization: `Bearer ${cfg.token}`,
    },
  });
  if (res.status === 401) {
    throw new Error('Unauthorized: invalid token');
  }
  if (!res.ok) {
    throw new Error(`Failed to fetch sessions (HTTP ${res.status})`);
  }
  return res.json();
}

export async function fetchServerTheme(cfg: ServerConfig): Promise<TerminalThemeColors | null> {
  const base = normalizeBaseUrl(cfg.url);
  if (!base) return null;
  try {
    const res = await fetch(`${base}/api/theme`, {
      headers: {
        Authorization: `Bearer ${cfg.token}`,
      },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { colors?: TerminalThemeColors | null };
    if (data?.colors && typeof data.colors === 'object') {
      return data.colors;
    }
    return null;
  } catch {
    return null;
  }
}

export interface LaunchWindowOptions {
  sourceWindowId?: number;
  cwd?: string;
  title?: string;
  type?: 'tab' | 'window' | 'os-window';
  location?: 'hsplit' | 'vsplit';
}

export interface LaunchWindowResponse {
  ok: boolean;
  id?: number;
}

async function parseErrorMessage(res: Response, fallback: string): Promise<string> {
  if (res.status === 401) {
    return 'Unauthorized: invalid token';
  }
  try {
    const body = (await res.json()) as { error?: string };
    if (body?.error) return body.error;
  } catch {
    // ignore JSON parse errors
  }
  return `${fallback} (HTTP ${res.status})`;
}

export async function launchWindow(
  cfg: ServerConfig,
  socket: string,
  opts: LaunchWindowOptions = {}
): Promise<LaunchWindowResponse> {
  const base = normalizeBaseUrl(cfg.url);
  const payload: Record<string, unknown> = { socket };
  if (opts.sourceWindowId) payload.source_window_id = opts.sourceWindowId;
  if (opts.cwd) payload.cwd = opts.cwd;
  if (opts.title) payload.title = opts.title;
  if (opts.type) payload.type = opts.type;
  if (opts.location) payload.location = opts.location;

  const res = await fetch(`${base}/api/window/launch`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to launch window'));
  }
  return res.json();
}

export async function broadcastToWindows(
  cfg: ServerConfig,
  targets: { socket: string; id: number }[],
  opts: { text?: string; keys?: string[]; submit?: boolean }
): Promise<{
  ok: boolean;
  results: { socket: string; id: number; ok: boolean; error?: string }[];
}> {
  const base = normalizeBaseUrl(cfg.url);
  const payload: Record<string, unknown> = { targets };
  if (opts.text !== undefined) payload.text = opts.text;
  if (opts.keys !== undefined) payload.keys = opts.keys;
  if (opts.submit !== undefined) payload.submit = opts.submit;

  const res = await fetch(`${base}/api/windows/broadcast`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to broadcast to windows'));
  }
  return res.json();
}

export async function closeWindow(
  cfg: ServerConfig,
  socket: string,
  id: number
): Promise<{ ok: boolean }> {
  const base = normalizeBaseUrl(cfg.url);
  const res = await fetch(`${base}/api/window/close`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ socket, id }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to close window'));
  }
  return res.json();
}

export async function focusWindow(
  cfg: ServerConfig,
  socket: string,
  id: number
): Promise<void> {
  const base = normalizeBaseUrl(cfg.url);
  const res = await fetch(`${base}/api/window/focus`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ socket, id }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to focus window'));
  }
}

export async function focusTab(
  cfg: ServerConfig,
  socket: string,
  id: number
): Promise<void> {
  const base = normalizeBaseUrl(cfg.url);
  const res = await fetch(`${base}/api/tab/focus`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ socket, id }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to focus tab'));
  }
}

export async function closeTab(
  cfg: ServerConfig,
  socket: string,
  id: number
): Promise<{ ok: boolean }> {
  const base = normalizeBaseUrl(cfg.url);
  const res = await fetch(`${base}/api/tab/close`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ socket, id }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to close tab'));
  }
  return res.json();
}

export async function setWindowTitle(
  cfg: ServerConfig,
  socket: string,
  id: number,
  title: string
): Promise<void> {
  const base = normalizeBaseUrl(cfg.url);
  const res = await fetch(`${base}/api/window/title`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ socket, id, title }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to rename window'));
  }
}

export async function clearWindow(
  cfg: ServerConfig,
  socket: string,
  id: number
): Promise<void> {
  const base = normalizeBaseUrl(cfg.url);
  const res = await fetch(`${base}/api/window/clear`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ socket, id }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to clear window'));
  }
}

export type ScrollAmount = 'page_up' | 'page_down' | 'home' | 'end' | number;

export async function scrollWindow(
  cfg: ServerConfig,
  socket: string,
  id: number,
  amount: ScrollAmount
): Promise<void> {
  const base = normalizeBaseUrl(cfg.url);
  const res = await fetch(`${base}/api/window/scroll`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ socket, id, amount }),
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to scroll window'));
  }
}

export const MAX_FILE_UPLOAD_BYTES = 50 * 1024 * 1024;

export type PromptDeliveryFailureReason = 'too_large' | 'unsupported';

export class PromptDeliveryError extends Error {
  reason?: PromptDeliveryFailureReason;

  constructor(message: string, reason?: PromptDeliveryFailureReason) {
    super(message);
    this.name = 'PromptDeliveryError';
    this.reason = reason;
  }
}

export interface WindowFileUploadResponse {
  ok: boolean;
  path: string;
  name: string;
  bytes: number;
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1).replace(/\.0$/, '') : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1).replace(/\.0$/, '') : Math.round(mb)} MB`;
}

// A prompt may already have reached Kitty when the connection drops. Require a
// positive bridge response and never retry an ambiguous POST automatically.
async function postWindowInput(
  cfg: ServerConfig,
  kind: 'text' | 'image',
  payload: Record<string, unknown>
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), kind === 'image' ? 45000 : 12000);
  try {
    const res = await fetch(`${normalizeBaseUrl(cfg.url)}/api/window/${kind}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) {
      const msg = await parseErrorMessage(res, 'Failed to send input');
      if (res.status === 413) throw new PromptDeliveryError(msg, 'too_large');
      throw new Error(msg);
    }
    const data = await res.json();
    if (data?.ok !== true) throw new Error('Bridge did not confirm input');
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export function buildWindowFileUploadRequest(
  cfg: ServerConfig,
  socket: string,
  id: number,
  opts: { filename: string; caption?: string; submit?: boolean }
): { url: string; headers: Record<string, string>; parameters: Record<string, string> } {
  const parameters: Record<string, string> = {
    socket,
    id: String(id),
    filename: opts.filename,
    submit: opts.submit ? 'true' : 'false',
  };
  if (opts.caption) {
    parameters.caption = opts.caption;
  }
  return {
    url: `${normalizeBaseUrl(cfg.url)}/api/window/file`,
    headers: {
      Authorization: `Bearer ${cfg.token}`,
    },
    parameters,
  };
}

export function parseWindowFileUploadResult(status: number, body: string): WindowFileUploadResponse {
  if (status === 401) {
    throw new Error('Unauthorized: invalid token');
  }
  let parsed: Record<string, unknown> | null = null;
  try {
    const candidate = JSON.parse(body);
    if (candidate && typeof candidate === 'object') {
      parsed = candidate as Record<string, unknown>;
    }
  } catch {
    // non-JSON response (e.g. older bridge 404 page not found or proxy error)
  }
  const errorMessage = typeof parsed?.error === 'string' && parsed.error ? parsed.error : '';
  if (status === 413) {
    throw new PromptDeliveryError(errorMessage || 'File exceeds 50 MB limit', 'too_large');
  }
  if (status === 404) {
    throw new PromptDeliveryError(errorMessage || 'Bridge does not support file uploads', 'unsupported');
  }
  if (status < 200 || status >= 300) {
    throw new Error(errorMessage || `Failed to send file (HTTP ${status})`);
  }
  if (parsed?.ok !== true || typeof parsed.path !== 'string' || typeof parsed.bytes !== 'number') {
    throw new Error('Bridge did not confirm input');
  }
  return {
    ok: true,
    path: parsed.path,
    name: typeof parsed.name === 'string' ? parsed.name : '',
    bytes: parsed.bytes,
  };
}

export async function sendWindowText(
  cfg: ServerConfig,
  socket: string,
  id: number,
  text: string,
  submit: boolean
): Promise<void> {
  // Give TUIs like Codex a complete paste event even for one line. The bridge
  // sends Enter separately when requested, outside the pasted text.
  await postWindowInput(cfg, 'text', { socket, id, text, submit, bracketed_paste: 'auto' });
}

export async function sendWindowImage(
  cfg: ServerConfig,
  socket: string,
  id: number,
  opts: { dataBase64: string; mimeType?: string; caption?: string; submit?: boolean }
): Promise<{ ok: boolean; path: string; bytes: number }> {
  const payload: Record<string, unknown> = {
    socket,
    id,
    data_base64: opts.dataBase64,
  };
  if (opts.mimeType !== undefined) payload.mime_type = opts.mimeType;
  if (opts.caption !== undefined) payload.caption = opts.caption;
  if (opts.submit !== undefined) payload.submit = opts.submit;

  return postWindowInput(cfg, 'image', payload);
}

export interface WindowTextResponse {
  text: string;
  truncated?: boolean;
  total_lines?: number;
}

export async function fetchWindowText(
  cfg: ServerConfig,
  socket: string,
  id: number,
  opts: {
    extent?: 'screen' | 'all';
    ansi?: boolean;
    cursor?: boolean;
    maxLines?: number;
    signal?: AbortSignal;
  } = {}
): Promise<WindowTextResponse> {
  const base = normalizeBaseUrl(cfg.url);
  const params = new URLSearchParams({
    socket,
    id: String(id),
    ansi: opts.ansi === false ? 'false' : 'true',
    cursor: opts.cursor ? 'true' : 'false',
  });
  if (opts.extent) {
    params.set('extent', opts.extent);
  }
  if (opts.maxLines && opts.maxLines > 0) {
    params.set('max_lines', String(Math.floor(opts.maxLines)));
  }
  const res = await fetch(`${base}/api/window/text?${params.toString()}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
    },
    signal: opts.signal,
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to fetch window text'));
  }
  const data = (await res.json()) as {
    text?: unknown;
    truncated?: unknown;
    total_lines?: unknown;
  };
  return {
    text: typeof data?.text === 'string' ? data.text : '',
    ...(typeof data?.truncated === 'boolean' ? { truncated: data.truncated } : {}),
    ...(typeof data?.total_lines === 'number' ? { total_lines: data.total_lines } : {}),
  };
}

export interface PlainTextResponse {
  text: string;
  lines: string[];
  cols?: number;
  rows?: number;
  title?: string;
  cwd?: string;
}

export async function fetchPlainText(
  cfg: ServerConfig,
  socket: string,
  id: number,
  extent?: 'screen' | 'all'
): Promise<PlainTextResponse> {
  const base = normalizeBaseUrl(cfg.url);
  const params = new URLSearchParams({
    socket,
    id: String(id),
  });
  if (extent) {
    params.set('extent', extent);
  }
  const res = await fetch(`${base}/api/window/plain?${params.toString()}`, {
    headers: {
      Authorization: `Bearer ${cfg.token}`,
    },
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to fetch plain text'));
  }
  return res.json();
}

export async function exportWindowTranscript(
  cfg: ServerConfig,
  socket: string,
  id: number,
  format: 'md' | 'txt' = 'md'
): Promise<string> {
  const base = normalizeBaseUrl(cfg.url);
  const params = new URLSearchParams({
    socket,
    id: String(id),
    format,
  });
  const res = await fetch(`${base}/api/window/export?${params.toString()}`, {
    headers: {
      Authorization: `Bearer ${cfg.token}`,
    },
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, 'Failed to export window transcript'));
  }
  return res.text();
}

export function buildWindowWsUrl(
  cfg: ServerConfig,
  socket: string,
  windowId: number,
  options?: { graphics?: boolean }
): string {
  const base = normalizeBaseUrl(cfg.url);
  const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
  const params = new URLSearchParams({
    socket,
    id: String(windowId),
    token: cfg.token,
  });
  if (options?.graphics !== false) {
    params.set('graphics', '1');
  }
  return `${wsBase}/ws/window?${params.toString()}`;
}

export function formatCwd(cwd: string): string {
  if (!cwd) return '';
  return cwd.replace(/^\/home\/[^/]+/, '~').replace(/^\/Users\/[^/]+/, '~');
}

export function getPrimaryProcessName(
  fg?: { cmdline: string[] }[],
  fallback?: string[]
): string {
  const cmd = fg?.[0]?.cmdline?.[0] || fallback?.[0] || 'shell';
  const parts = cmd.split('/');
  return parts[parts.length - 1] || cmd;
}
