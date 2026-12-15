export interface DevService {
  id: string;
  socket: string;
  windowId: number;
  project: string;
  port: number;
  path: string;
  kind: 'web' | 'expo';
  runtimes?: string[];
  platforms?: Record<string, { runtime: string; url: string }>;
}

export function isService(value: unknown): value is DevService {
  if (!value || typeof value !== 'object') return false;
  const s = value as DevService;
  return typeof s.id === 'string' && /^[a-f0-9]{32}$/.test(s.id) &&
    Number.isInteger(s.port) && s.port >= 1024 && s.port <= 65535 &&
    typeof s.socket === 'string' && typeof s.project === 'string' && Number.isInteger(s.windowId) &&
    (s.runtimes == null || Array.isArray(s.runtimes)) &&
    (s.kind === 'web' || s.kind === 'expo') &&
    typeof s.path === 'string' && /^\/(?!\/)[a-z0-9_./~-]*$/i.test(s.path);
}

function localHost(host: string) {
  return /^(?:localhost|\[::1\]|0\.0\.0\.0)$/.test(host) || /^127\.\d+\.\d+\.\d+$/.test(host);
}

// A terminal's localhost is the desktop. Only use an already discovered
// service for this window, and never derive a relay port from terminal text.
export function desktopLink(url: URL) {
  if (!localHost(url.hostname.replace(/\.$/, ''))) return null;
  const path = url.pathname + url.search + url.hash;
  const supported = url.protocol === 'http:' && !!url.port && /^\/(?!\/)/.test(path);
  return { port: supported ? Number(url.port) : null, path };
}

function lanHost(host: string) {
  return localHost(host) || host.endsWith('.local') ||
    /^(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(host);
}

export function trustedTransport(base: string): boolean {
  try {
    const url = new URL(base);
    return !url.username && !url.password && !url.search && !url.hash &&
      (url.protocol === 'https:' || (url.protocol === 'http:' && lanHost(url.hostname)));
  } catch { return false; }
}

export function sameOrigin(url: string, origin: string): boolean {
  try {
    const target = new URL(url);
    return !target.username && !target.password && target.origin === new URL(origin).origin;
  } catch { return false; }
}

export function lanPreview(base: string, service: DevService) {
  if (!trustedTransport(base)) return null;
  const host = new URL(base).hostname;
  if (!lanHost(host) || localHost(host)) return null;
  return 'http://' + host + ':' + service.port + service.path;
}

export type ExpoTarget = { url: string; tunnel: boolean } | 'unreachable' | 'unsupported';

// Never hand arbitrary schemes from terminal output or an HTTP server to the OS.
export function expoTarget(service: DevService, platform: string, base: string, canRelay: boolean): ExpoTarget {
  const launch = service.platforms?.[platform];
  if (service.kind !== 'expo' || !launch || !Array.isArray(service.runtimes)) return 'unsupported';
  try {
    const url = new URL(launch.url);
    if (url.username || url.password || !url.hostname) return 'unsupported';
    if (!service.runtimes.includes('expo')) return 'unsupported';
    const picker = !launch.runtime && url.pathname === '/_expo/loading' && /^https?:$/.test(url.protocol);
    if (!picker && !(launch.runtime === 'expo' && /^exps?:$/.test(url.protocol))) return 'unsupported';
    if (!lanHost(url.hostname)) return { url: launch.url, tunnel: false };
    if (platform === 'android' && canRelay) {
      return { url: 'exp://127.0.0.1:' + service.port + (picker ? '' : url.search), tunnel: true };
    }
    if (lanHost(new URL(base).hostname) && !localHost(url.hostname)) {
      return { url: launch.url, tunnel: false };
    }
    return 'unreachable';
  } catch { return 'unsupported'; }
}

export function portNumber(raw: string): number | null {
  if (!/^\d{4,5}$/.test(raw)) return null;
  const port = Number(raw);
  return port >= 1024 && port <= 65535 ? port : null;
}
