import type { ServerConfig, ServerProfile } from '../types/kitty';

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
  const { remoteUrl, localUrls } = getServerUrls(cfg);
  return {
    url: remoteUrl || localUrls[0] || '',
    token: trimmed(cfg.token),
    remoteUrl: remoteUrl || undefined,
    localUrl: localUrls[0],
    localUrls,
  };
}

interface ServerDraft {
  id: string | null;
  name: string;
  remoteUrl: string;
  localUrls: string[];
  token: string;
}

export function serverDraft(profile: ServerProfile | null): ServerDraft {
  return {
    id: profile?.id ?? null,
    name: profile?.name ?? '',
    token: profile?.token ?? '',
    ...getServerUrls(profile ?? {}),
  };
}

export function applyPairingQr(data: string, profiles: ServerProfile[], draft: ServerDraft) {
  const qr = JSON.parse(data);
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
  const matching = matches.find((profile) => profile.id === draft.id)
    ?? matches.find((profile) => profile.token === token)
    ?? matches[0];
  const sameDraft = matching
    ? matching.id === draft.id
    : (remoteUrl && remoteUrl === normalizeUrl(draft.remoteUrl)) ||
      (draft.id && token && token === draft.token.trim());
  const base = sameDraft ? draft : matching;
  const previous = base ? getServerUrls(base) : null;
  const localUrls = previous?.localUrls ?? [];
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
