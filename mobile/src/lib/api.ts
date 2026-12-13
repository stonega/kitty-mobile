import type {
  RouteType,
  ServerConfig,
  ServerMetrics,
  ServerProfile,
  SessionsResponse,
  TerminalThemeColors,
} from '../types/kitty';

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function isLanUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  let hostname = '';
  try {
    const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
      ? trimmed
      : `http://${trimmed}`;
    hostname = new URL(withScheme).hostname.toLowerCase();
  } catch {
    const match = trimmed.match(/^(?:[a-zA-Z][a-zA-Z0-9+.-]*:\/\/)?([^/:?#]+)/);
    hostname = (match?.[1] ?? '').toLowerCase();
  }
  if (!hostname) return false;
  if (hostname === 'localhost' || hostname === '::1' || hostname === '[::1]') return true;
  if (hostname.endsWith('.local')) return true;
  if (hostname.startsWith('127.')) return true;
  if (hostname.startsWith('10.')) return true;
  if (hostname.startsWith('192.168.')) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname)) return true;
  return false;
}

const LAN_PROBE_TIMEOUT_MS = 650;
const REMOTE_PROBE_TIMEOUT_MS = 1500;

export interface ResolvedEndpoint {
  url: string;
  route: RouteType;
  latencyMs?: number;
}

async function probeHealthLatency(
  baseUrl: string,
  timeoutMs: number
): Promise<{ ok: boolean; latencyMs?: number }> {
  if (!baseUrl) return { ok: false };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  try {
    const res = await fetch(`${baseUrl}/api/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    if (res.status === 200) {
      return { ok: true, latencyMs };
    }
    return { ok: false };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveBestEndpoint(
  cfg: ServerConfig | ServerProfile
): Promise<ResolvedEndpoint> {
  const primary = normalizeBaseUrl(cfg.url || '');
  const explicitLocal = cfg.localUrl ? normalizeBaseUrl(cfg.localUrl) : '';
  const explicitRemote = cfg.remoteUrl ? normalizeBaseUrl(cfg.remoteUrl) : '';

  const lanUrl = explicitLocal || (primary && isLanUrl(primary) ? primary : '');
  const remoteUrl = explicitRemote || (primary && !isLanUrl(primary) ? primary : '');

  if (lanUrl && remoteUrl) {
    const lanProbe = await probeHealthLatency(lanUrl, LAN_PROBE_TIMEOUT_MS);
    if (lanProbe.ok) {
      return { url: lanUrl, route: 'lan', latencyMs: lanProbe.latencyMs };
    }
    // LAN unreachable or timed out -> fall back to remote and measure latency
    const remoteProbe = await probeHealthLatency(remoteUrl, REMOTE_PROBE_TIMEOUT_MS);
    return {
      url: remoteUrl,
      route: 'remote',
      ...(remoteProbe.ok ? { latencyMs: remoteProbe.latencyMs } : {}),
    };
  }

  if (lanUrl) {
    const lanProbe = await probeHealthLatency(lanUrl, LAN_PROBE_TIMEOUT_MS);
    return {
      url: lanUrl,
      route: 'lan',
      ...(lanProbe.ok ? { latencyMs: lanProbe.latencyMs } : {}),
    };
  }
  if (remoteUrl) {
    const remoteProbe = await probeHealthLatency(remoteUrl, REMOTE_PROBE_TIMEOUT_MS);
    return {
      url: remoteUrl,
      route: 'remote',
      ...(remoteProbe.ok ? { latencyMs: remoteProbe.latencyMs } : {}),
    };
  }
  const route: RouteType = isLanUrl(primary) ? 'lan' : 'remote';
  const probe = primary
    ? await probeHealthLatency(
        primary,
        route === 'lan' ? LAN_PROBE_TIMEOUT_MS : REMOTE_PROBE_TIMEOUT_MS
      )
    : { ok: false };
  return {
    url: primary,
    route,
    ...(probe.ok ? { latencyMs: probe.latencyMs } : {}),
  };
}

export async function checkHealth(url: string): Promise<{ ok: boolean; version?: string }> {
  const base = normalizeBaseUrl(url);
  const res = await fetch(`${base}/api/health`);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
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
  type?: 'tab' | 'window';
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
    if (!res.ok) throw new Error(await parseErrorMessage(res, 'Failed to send input'));
    const data = await res.json();
    if (data?.ok !== true) throw new Error('Bridge did not confirm input');
    return data;
  } finally {
    clearTimeout(timer);
  }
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

export interface PlainTextResponse {
  text: string;
  lines: number;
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

export function buildWindowWsUrl(cfg: ServerConfig, socket: string, windowId: number): string {
  const base = normalizeBaseUrl(cfg.url);
  const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
  const params = new URLSearchParams({
    socket,
    id: String(windowId),
    token: cfg.token,
  });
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
