import type { ServerConfig, ServerProfile } from '../types/kitty';
import { toByteArray } from 'base64-js';
import { bytesToHex } from '@noble/hashes/utils.js';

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
  // A DNS name such as 10.example.ts.net can start with a private IP prefix.
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return false;
  if (hostname.startsWith('127.')) return true;
  if (hostname.startsWith('10.')) return true;
  if (hostname.startsWith('192.168.')) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname)) return true;
  return false;
}

function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeUrl(value: unknown): string {
  const url = trimmed(value).replace(/\/+$/, '');
  if (!url) return '';
  try {
    return new URL(url).toString().replace(/\/+$/, '');
  } catch {
    return url;
  }
}

function uniqueLocalUrls(values: unknown[]): string[] {
  const urls = new Set<string>();
  for (const value of values) {
    const url = trimmed(value);
    if (!url) continue;
    urls.add(normalizeUrl(url.includes('://') ? url : `http://${url}`));
  }
  return [...urls];
}

export function getServerUrls(cfg: Partial<ServerConfig>) {
  const primary = normalizeUrl(cfg.url);
  const localUrls = uniqueLocalUrls(
    Array.isArray(cfg.localUrls) ? cfg.localUrls : [cfg.localUrl]
  );
  let remoteUrl = normalizeUrl(cfg.remoteUrl);
  // A legacy profile may only have url. At runtime it can also be the selected LAN address.
  if (primary && primary !== remoteUrl && !localUrls.includes(primary)) {
    if (isLanUrl(primary)) {
      if (!localUrls.length) localUrls.push(primary);
    } else if (!remoteUrl) {
      remoteUrl = primary;
    }
  }
  return { remoteUrl, localUrls };
}

export function normalizeServerConfig(cfg: Partial<ServerConfig>): ServerConfig {
  if (cfg.deviceId) {
    return deviceConfig(cfg, [...(cfg.localUrls ?? []), ...(cfg.remoteUrls ?? []), cfg.remoteUrl ?? '']);
  }
  const { remoteUrl, localUrls } = getServerUrls(cfg);
  const preferred = normalizeUrl(cfg.preferredUrl);
  const allUrls = [...localUrls, ...(remoteUrl ? [remoteUrl] : [])];
  const preferredUrl = preferred && allUrls.includes(preferred) ? preferred : undefined;
  return {
    url: preferredUrl || localUrls[0] || remoteUrl || '',
    token: trimmed(cfg.token),
    remoteUrl: remoteUrl || undefined,
    localUrl: localUrls[0],
    localUrls,
    ...(preferredUrl && { preferredUrl }),
  };
}

interface ServerDraft {
  id: string | null;
  name: string;
  remoteUrl: string;
  localUrls: string[];
  token: string;
  deviceId?: string;
  remoteUrls?: string[];
  cloudflareNamed?: string[];
  preferredUrl?: string;
}

export function serverDraft(profile: ServerProfile | null): ServerDraft {
  return {
    id: profile?.id ?? null,
    name: profile?.name ?? '',
    token: profile?.token ?? '',
    ...getServerUrls(profile ?? {}),
    ...(profile?.preferredUrl && { preferredUrl: normalizeUrl(profile.preferredUrl) }),
    ...(profile?.deviceId && {
      deviceId: profile.deviceId,
      remoteUrls: profile.remoteUrls,
      cloudflareNamed: profile.cloudflareNamed,
    }),
  };
}

const quickTunnel = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/i;
export const isQuickTunnel = (url: string) => quickTunnel.test(url);

// RFC 6598 CGNAT (100.64.0.0/10) is used by Tailscale and self-hosted Headscale
// WireGuard interfaces. Traffic is encrypted inside the tailnet tunnel.
export function isTailscaleIp(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  return nums[0] === 100 && nums[1] >= 64 && nums[1] <= 127;
}

export function isTailnet(url: string): boolean {
  if (/^https:\/\/[a-z0-9.-]+\.ts\.net(?::\d+)?$/i.test(url)) return true;
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && isTailscaleIp(u.hostname);
  } catch {
    return false;
  }
}

// Render the same origins the resolver has available.
export function serverConnections(cfg: Partial<ServerConfig>, currentUrl?: string) {
  const { remoteUrl, localUrls } = getServerUrls(cfg);
  const remotes = cfg.remoteUrls?.length ? cfg.remoteUrls : remoteUrl ? [remoteUrl] : [];
  const current = normalizeUrl(currentUrl);
  const preferred = normalizeUrl(cfg.preferredUrl);
  return [...new Set([...localUrls, ...remotes])].map(address => {
    const url = normalizeUrl(address);
    const provider = localUrls.includes(url) ? 'lan'
      : isTailnet(url) ? 'tailscale'
      : isQuickTunnel(url) ? 'quick'
      : cfg.cloudflareNamed?.includes(url) ? 'named'
      : 'remote';
    return { url, provider, current: url === current, selected: !!preferred && url === preferred } as const;
  });
}

export type ServerConnection = ReturnType<typeof serverConnections>[number];

export function requiresTailscale(cfg: Partial<ServerConfig>): boolean {
  const preferred = normalizeUrl(cfg.preferredUrl);
  if (preferred) return !!cfg.deviceId && isTailnet(preferred);
  const remotes = cfg.remoteUrls ?? [];
  return !!cfg.deviceId && !cfg.localUrls?.length && remotes.length > 0 && remotes.every(isTailnet);
}

// Device routes are origins only. Never probe an intent, a URL containing
// credentials, a loopback service on the phone, or a cleartext public address.
export function deviceOrigin(raw: unknown): string {
  if (typeof raw !== 'string' || !raw || raw.length > 512) return '';
  try {
    const u = new URL(raw);
    if (u.username || u.password || u.search || u.hash || u.pathname !== '/' ||
        /^(localhost|127\..*|\[::1\]|0\.0\.0\.0)$/i.test(u.hostname)) return '';
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && (isLanUrl(raw) || isTailnet(raw)))) return '';
    return u.origin;
  } catch {
    return '';
  }
}

export function deviceConfig(cfg: Partial<ServerConfig>, addresses: unknown[]): ServerConfig {
  const token = trimmed(cfg.token);
  if (!cfg.deviceId || !/^[a-f0-9]{64}$/.test(cfg.deviceId) || !token || addresses.length > 20) {
    throw new Error('Invalid device pairing');
  }
  const urls = [...new Set(addresses.map(deviceOrigin).filter(Boolean))];
  const localUrls = urls.filter(isLanUrl);
  const priority = (url: string) => isTailnet(url) ? 0 : isQuickTunnel(url) ? 2 : 1;
  const remoteUrls = urls.filter(url => !isLanUrl(url)).sort((a, b) => priority(a) - priority(b));
  const named = Array.isArray(cfg.cloudflareNamed) ? remoteUrls.filter(url => cfg.cloudflareNamed?.includes(url)) : [];
  const preferred = deviceOrigin(cfg.preferredUrl);
  const preferredUrl = preferred && urls.includes(preferred) ? preferred : undefined;
  return {
    ...(named.length && { cloudflareNamed: named }),
    ...(preferredUrl && { preferredUrl }),
    deviceId: cfg.deviceId, token,
    url: preferredUrl || localUrls[0] || remoteUrls[0] || '',
    localUrl: localUrls[0], localUrls, remoteUrl: remoteUrls[0], remoteUrls,
  };
}

function parsePairing(data: string) {
  if (!data.startsWith('km2:')) return JSON.parse(data);
  const match = /^km2:([A-Za-z0-9_-]{75}):(.+)$/.exec(data);
  if (!match) throw new Error('Invalid compact QR');
  const bytes = toByteArray(match[1].replace(/-/g, '+').replace(/_/g, '/') + '=');
  const [url, ...endpoints] = match[2].split('|').map(origin =>
    /^~[a-z0-9-]+$/i.test(origin) ? 'https://' + origin.slice(1) + '.trycloudflare.com' : origin);
  return { v: 2, device_id: bytesToHex(bytes.slice(0, 32)), token: bytesToHex(bytes.slice(32)), url, endpoints };
}

export function applyPairingQr(data: string, profiles: ServerProfile[], draft: ServerDraft): ServerDraft & { merged: boolean } {
  const qr = parsePairing(data);
  if (qr.v === 2 || qr.device_id !== undefined) {
    const deviceId = trimmed(qr.device_id);
    const token = trimmed(qr.token);
    const primary = deviceOrigin(qr.url);
    if (qr.v !== 2 || !primary || !token || !/^[0-9a-f]{64}$/.test(deviceId) ||
        (qr.endpoints !== undefined && !Array.isArray(qr.endpoints))) throw new Error('Invalid pairing QR');
    const matches = profiles.filter(p => p.deviceId === deviceId);
    // A legacy installation can migrate even if its old addresses are offline.
    const legacy = profiles.filter(p => !p.deviceId && p.token === token);
    const prior = matches.find(p => p.id === draft.id) ?? matches[0] ?? (legacy.length === 1 ? legacy[0] : undefined);
    const base = prior && prior.id === draft.id ? draft : prior;
    const config = deviceConfig({ deviceId, token, preferredUrl: base?.preferredUrl, cloudflareNamed: qr.cloudflare_named ?? base?.cloudflareNamed }, [primary, qr.local_url, ...(qr.endpoints ?? [])]);
    return {
      id: prior?.id ?? null,
      name: base?.name || (!draft.id && draft.name) || trimmed(qr.name),
      token, deviceId,
      ...(config.preferredUrl && { preferredUrl: config.preferredUrl }),
      cloudflareNamed: config.cloudflareNamed,
      localUrls: config.localUrls!, remoteUrls: config.remoteUrls!, remoteUrl: config.remoteUrl ?? '',
      merged: Boolean(prior),
    };
  }
  // Legacy QR codes cannot downgrade a pinned identity or redirect its token.
  if (draft.deviceId || qr.v !== undefined) throw new Error('Invalid pairing QR');
  profiles = profiles.filter(p => !p.deviceId);
  const url = normalizeUrl(qr.url);
  const remoteUrl = isLanUrl(url) ? '' : url;
  const scanned = uniqueLocalUrls(remoteUrl ? [qr.local_url] : [qr.local_url, url]);
  if (!remoteUrl && !scanned.length) throw new Error('Invalid pairing QR');

  const token = trimmed(qr.token);
  const matches = profiles.filter((profile) => {
    const saved = getServerUrls(profile);
    if (remoteUrl) return saved.remoteUrl === remoteUrl;
    // LAN addresses can be reused by unrelated machines on different networks.
    return !saved.remoteUrl && token && profile.token === token &&
      scanned.some((local) => saved.localUrls.includes(local));
  });
  // Quick Tunnel hostnames change on restart. Only reuse an unambiguous
  // remote-only profile when the QR proves it has the same bridge token.
  if (!matches.length && !draft.id && token && !scanned.length && quickTunnel.test(remoteUrl)) {
    const prior = profiles.filter((profile) => {
      if (profile.token !== token) return false;
      const saved = getServerUrls(profile);
      return !saved.localUrls.length && quickTunnel.test(saved.remoteUrl);
    });
    if (prior.length === 1) matches.push(prior[0]);
  }
  const matching = matches.find((profile) => profile.id === draft.id)
    ?? matches.find((profile) => profile.token === token)
    ?? matches[0];
  const sameDraft = matching
    ? matching.id === draft.id
    : (remoteUrl && remoteUrl === normalizeUrl(draft.remoteUrl)) ||
      (draft.id && token && token === draft.token.trim());
  const base = sameDraft ? draft : matching;
  const previous = base ? getServerUrls(base) : null;
  // Stale LAN addresses would take priority over a new remote-only bridge.
  const remoteOnly = previous?.remoteUrl !== remoteUrl && !scanned.length &&
    (quickTunnel.test(remoteUrl) || isTailnet(remoteUrl));
  const localUrls = remoteOnly ? [] : previous?.localUrls ?? [];
  // A QR without a token must never redirect a saved credential to a new host.
  const addsAddress = scanned.some((local) => !localUrls.includes(local));
  return {
    id: matching?.id ?? draft.id,
    name: base?.name || draft.name || trimmed(qr.name) || trimmed(qr.host),
    remoteUrl: remoteUrl || previous?.remoteUrl || '',
    localUrls: [...new Set([...localUrls, ...scanned])],
    token: token || (!addsAddress && base?.token) || '',
    merged: Boolean(base),
  };
}
