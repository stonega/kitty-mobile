import type { ResolvedEndpoint } from './api.ts';
import type { ServerConfig } from '../types/kitty';
import { deviceOrigin, getServerUrls } from './serverProfiles.ts';

const VERIFIED_ENDPOINT_TTL_MS = 5 * 60_000;

interface CachedEntry {
  endpoint: ResolvedEndpoint;
  expiresAt: number;
}

const cache = new Map<string, CachedEntry>();

function cacheKey(cfg: ServerConfig): string {
  const preferred = cfg.preferredUrl?.trim().replace(/\/+$/, '') || '';
  if (cfg.deviceId) {
    return `device:${cfg.deviceId}:${cfg.token}:${preferred}`;
  }
  const { localUrls, remoteUrl } = getServerUrls(cfg);
  return `manual:${cfg.token}:${preferred}:${localUrls.join(',')}|${remoteUrl}`;
}

function isUrlAllowedForConfig(cfg: ServerConfig, url: string): boolean {
  const normalized = url.trim().replace(/\/+$/, '');
  if (!normalized) return false;
  if (cfg.deviceId) {
    const origin = deviceOrigin(normalized);
    if (!origin) return false;
    const locals = cfg.localUrls ?? (cfg.localUrl ? [cfg.localUrl] : []);
    const remotes = cfg.remoteUrls ?? (cfg.remoteUrl ? [cfg.remoteUrl] : []);
    return locals.includes(origin) || remotes.includes(origin);
  }
  const { localUrls, remoteUrl } = getServerUrls(cfg);
  return localUrls.includes(normalized) || (!!remoteUrl && remoteUrl === normalized);
}

export function getCachedEndpoint(cfg: ServerConfig, now = Date.now()): ResolvedEndpoint | null {
  const key = cacheKey(cfg);
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    cache.delete(key);
    return null;
  }
  if (cfg.deviceId) {
    const verified = entry.endpoint.verified;
    if (
      !verified ||
      verified.config.deviceId !== cfg.deviceId ||
      verified.config.token !== cfg.token
    ) {
      cache.delete(key);
      return null;
    }
  }
  if (!isUrlAllowedForConfig(cfg, entry.endpoint.url)) {
    cache.delete(key);
    return null;
  }
  return entry.endpoint;
}

export function rememberVerifiedEndpoint(
  cfg: ServerConfig,
  endpoint: ResolvedEndpoint,
  now = Date.now(),
): void {
  if (!endpoint.url) return;
  if (cfg.deviceId) {
    if (
      !endpoint.verified ||
      endpoint.verified.config.deviceId !== cfg.deviceId ||
      endpoint.verified.config.token !== cfg.token
    ) {
      return;
    }
  }
  if (!isUrlAllowedForConfig(cfg, endpoint.url)) return;
  cache.set(cacheKey(cfg), {
    endpoint,
    expiresAt: now + VERIFIED_ENDPOINT_TTL_MS,
  });
}

export function invalidateCachedEndpoint(cfg: ServerConfig): void {
  cache.delete(cacheKey(cfg));
}

export function clearEndpointCache(): void {
  cache.clear();
}
