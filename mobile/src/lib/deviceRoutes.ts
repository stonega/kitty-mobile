import type { ServerConfig, ServerProfile } from '../types/kitty';
import type { LastRouteHint } from './prefsStore.ts';
import { deviceConfig, deviceOrigin, isLanUrl, isQuickTunnel, isTailnet } from './serverProfiles.ts';

export interface VerifiedRoutes {
  config: ServerConfig;
  name: string;
}

export interface ResolveDeviceOptions {
  lastRouteHint?: LastRouteHint | null;
}

interface NobleCrypto {
  ed25519: typeof import('@noble/curves/ed25519.js').ed25519;
  hmac: typeof import('@noble/hashes/hmac.js').hmac;
  sha256: typeof import('@noble/hashes/sha2.js').sha256;
  bytesToHex: typeof import('@noble/hashes/utils.js').bytesToHex;
  hexToBytes: typeof import('@noble/hashes/utils.js').hexToBytes;
  utf8ToBytes: typeof import('@noble/hashes/utils.js').utf8ToBytes;
}

let cachedCrypto: NobleCrypto | null = null;

async function loadCrypto(): Promise<NobleCrypto> {
  if (cachedCrypto) return cachedCrypto;
  if (typeof require === 'function') {
    const { ed25519 } = require('@noble/curves/ed25519.js') as typeof import('@noble/curves/ed25519.js');
    const { hmac } = require('@noble/hashes/hmac.js') as typeof import('@noble/hashes/hmac.js');
    const { sha256 } = require('@noble/hashes/sha2.js') as typeof import('@noble/hashes/sha2.js');
    const { bytesToHex, hexToBytes, utf8ToBytes } = require('@noble/hashes/utils.js') as typeof import('@noble/hashes/utils.js');
    cachedCrypto = { ed25519, hmac, sha256, bytesToHex, hexToBytes, utf8ToBytes };
    return cachedCrypto;
  }
  const [curves, hmacMod, sha2Mod, utilsMod] = await Promise.all([
    import('@noble/curves/ed25519.js'),
    import('@noble/hashes/hmac.js'),
    import('@noble/hashes/sha2.js'),
    import('@noble/hashes/utils.js'),
  ]);
  cachedCrypto = {
    ed25519: curves.ed25519,
    hmac: hmacMod.hmac,
    sha256: sha2Mod.sha256,
    bytesToHex: utilsMod.bytesToHex,
    hexToBytes: utilsMod.hexToBytes,
    utf8ToBytes: utilsMod.utf8ToBytes,
  };
  return cachedCrypto;
}

const LAN_PREFERENCE_WINDOW_MS = 150;

let sequence = 0;

// Transport failures can be fixed by reconnecting. A rejected challenge
// or an invalid signature must never be presented as just a network issue.
export class DeviceUnreachableError extends Error {}

// The old URL may now belong to another device. Prove possession without
// sending the bearer credential, and verify the device before using the URL.
export async function verifyRoutes(cfg: ServerConfig, origin: string, signal: AbortSignal): Promise<VerifiedRoutes> {
  if (!cfg.deviceId || deviceOrigin(origin) !== origin) throw new Error('Invalid device origin');
  const { ed25519, hmac, sha256, bytesToHex, hexToBytes, utf8ToBytes } = await loadCrypto();
  const mac = (value: string) => bytesToHex(hmac(sha256, utf8ToBytes(cfg.token), utf8ToBytes(value)));
  const nonce = mac(`kitty-nonce-v2\n${Date.now()}\n${++sequence}\n${Math.random()}`);
  const proof = mac(`kitty-routes-v2\n${nonce}\n${origin}`);
  let response: Response;
  try {
    response = await fetch(origin + '/api/connections', {
      method: 'POST', signal, redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nonce, origin, proof }),
    });
  } catch {
    throw new DeviceUnreachableError('Cannot reach the bridge.');
  }
  if (!response.ok) throw new Error('Pairing rejected');
  const { payload, signature } = await response.json();
  if (typeof payload !== 'string' || payload.length > 16384 || !/^[0-9a-f]{128}$/.test(signature) ||
      !ed25519.verify(hexToBytes(signature), utf8ToBytes(payload), hexToBytes(cfg.deviceId), { zip215: false })) {
    throw new Error('Device verification failed');
  }
  const data = JSON.parse(payload);
  if (data.nonce !== nonce || data.origin !== origin || !Array.isArray(data.endpoints) ||
      !data.endpoints.includes(origin)) throw new Error('Invalid device response');
  return {
    config: deviceConfig({ ...cfg, cloudflareNamed: data.cloudflare_named }, data.endpoints),
    name: typeof data.name === 'string' ? data.name.trim() : '',
  };
}

export async function resolveDevice(
  cfg: ServerConfig,
  remoteOnly = false,
  options?: ResolveDeviceOptions,
) {
  const localUrls = remoteOnly ? [] : cfg.localUrls ?? (cfg.localUrl ? [cfg.localUrl] : []);
  const remotes = cfg.remoteUrls ?? [];
  const publicUrls = remotes.filter(url => !isTailnet(url));
  const preferred = !remoteOnly ? deviceOrigin(cfg.preferredUrl) : '';
  const pinnedUrl = preferred && (localUrls.includes(preferred) || remotes.includes(preferred)) ? preferred : '';
  let unavailable = 0;
  let attempted = 0;
  // Race only addresses in the same tier. A reachable LAN should never
  // require a request through a VPN or public tunnel.
  async function probe(route: 'lan' | 'remote', urls: string[], externalSignal?: AbortSignal) {
    if (!urls.length) return null;
    attempted += urls.length;
    const controller = new AbortController();
    const started = Date.now();
    const timer = setTimeout(() => controller.abort(), route === 'lan' ? 1000 : 3000);
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        clearTimeout(timer);
        controller.abort();
        return null;
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
      return await Promise.any(urls.map(async url => {
        const verified = await verifyRoutes(cfg, url, controller.signal).catch(error => {
          if (error instanceof DeviceUnreachableError) unavailable++;
          throw error;
        });
        return { url, route,
          latencyMs: Math.max(1, Date.now() - started), verified };
      }));
    } catch {
      // No verified route in this group. Never fall back to an unverified bearer request.
      return null;
    } finally {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
      controller.abort();
    }
  }
  if (pinnedUrl) {
    const pinned = await probe(isLanUrl(pinnedUrl) ? 'lan' : 'remote', [pinnedUrl]);
    if (pinned) return pinned;
    if (attempted > 0 && unavailable === attempted) {
      throw new DeviceUnreachableError('Cannot reach the bridge.');
    }
    throw new Error('Cannot verify this device. Scan a new pairing QR to reconnect.');
  }

  // On cold start when the last known good route was remote (e.g. Tailscale or
  // Cloudflare while off home Wi-Fi), probe LAN and that last-known-good remote
  // in parallel, giving LAN a short preference window so LAN still wins on home
  // Wi-Fi without blocking 1000ms on cellular. Always require full Ed25519 verification.
  const hintOrigin =
    !remoteOnly && options?.lastRouteHint?.routeKind === 'remote'
      ? deviceOrigin(options.lastRouteHint.origin)
      : '';
  const validHintRemote = hintOrigin && remotes.includes(hintOrigin) ? hintOrigin : '';
  const probedRemoteUrls = new Set<string>();

  if (validHintRemote && localUrls.length > 0) {
    probedRemoteUrls.add(validHintRemote);
    const startedAt = Date.now();
    const lanCancel = new AbortController();
    const remoteCancel = new AbortController();
    const lanPromise = probe('lan', localUrls, lanCancel.signal);
    const remotePromise = probe('remote', [validHintRemote], remoteCancel.signal);

    const winner = await Promise.race([
      lanPromise.then(result => ({ kind: 'lan' as const, result })),
      remotePromise.then(result => ({ kind: 'remote' as const, result })),
    ]);

    if (winner.kind === 'lan') {
      if (winner.result) {
        remoteCancel.abort();
        return winner.result;
      }
      const remoteResult = await remotePromise;
      if (remoteResult) {
        const discovered = remoteResult.verified.config.localUrls?.filter(url => !localUrls.includes(url));
        return (await probe('lan', discovered ?? [])) ?? remoteResult;
      }
    } else if (winner.result) {
      const remainingLanWindow = Math.max(0, LAN_PREFERENCE_WINDOW_MS - (Date.now() - startedAt));
      let lanWithinWindow: Awaited<typeof lanPromise> = null;
      if (remainingLanWindow > 0) {
        lanWithinWindow = await new Promise<Awaited<typeof lanPromise>>(resolve => {
          let settled = false;
          const timer = setTimeout(() => {
            if (!settled) {
              settled = true;
              resolve(null);
            }
          }, remainingLanWindow);
          void lanPromise.then(result => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(result);
            }
          });
        });
      }
      if (lanWithinWindow) {
        return lanWithinWindow;
      }
      lanCancel.abort();
      const discovered = winner.result.verified.config.localUrls?.filter(url => !localUrls.includes(url));
      return (await probe('lan', discovered ?? [])) ?? winner.result;
    } else {
      const lanResult = await lanPromise;
      if (lanResult) return lanResult;
    }
  } else {
    const lan = await probe('lan', localUrls);
    if (lan) return lan;
  }

  for (const urls of [
    remotes.filter(url => isTailnet(url) && !probedRemoteUrls.has(url)),
    publicUrls.filter(url => !isQuickTunnel(url) && !probedRemoteUrls.has(url)),
    publicUrls.filter(url => isQuickTunnel(url) && !probedRemoteUrls.has(url)),
  ]) {
    const remote = await probe('remote', urls);
    if (!remote) continue;
    if (remoteOnly) return remote;
    // A computer that changed Wi-Fi can advertise a new LAN over the
    // remote. Verify it once before committing to a remote connection.
    const discovered = remote.verified.config.localUrls?.filter(url => !localUrls.includes(url));
    return (await probe('lan', discovered ?? [])) ?? remote;
  }
  if (attempted > 0 && unavailable === attempted) {
    throw new DeviceUnreachableError('Cannot reach the bridge.');
  }
  throw new Error('Cannot verify this device. Scan a new pairing QR to reconnect.');
}

type DeviceConnection = Awaited<ReturnType<typeof resolveDevice>>;

// Replace the advertised set, including withdrawn LAN addresses. The device
// cannot change the user's name or credentials.
export function syncedProfile(profile: ServerProfile, { config }: VerifiedRoutes): ServerProfile {
  if (JSON.stringify(config.localUrls) === JSON.stringify(profile.localUrls) &&
      JSON.stringify(config.remoteUrls) === JSON.stringify(profile.remoteUrls) &&
      JSON.stringify(config.cloudflareNamed) === JSON.stringify(profile.cloudflareNamed) &&
      config.preferredUrl === profile.preferredUrl) return profile;
  return { ...config, id: profile.id, name: profile.name };
}

export async function refreshPairedProfiles(
  profiles: ServerProfile[],
  activeId: string,
  onActive: (result: DeviceConnection) => void,
  options?: { skipActive?: boolean },
): Promise<ServerProfile[]> {
  const next = await Promise.all(profiles.map(async profile => {
    if (!profile.deviceId) return profile;
    const active = profile.id === activeId;
    if (active && options?.skipActive) return profile;
    // Inactive computers can advertise their new LAN over a remote route.
    // Don't probe old private addresses on the phone's current Wi-Fi for them.
    if (!active && !profile.remoteUrls?.length) return profile;
    const result = await resolveDevice(profile, !active).catch(() => null);
    if (!result) return profile;
    if (active) onActive(result);
    return syncedProfile(profile, result.verified);
  }));
  return next.some((profile, i) => profile !== profiles[i]) ? next : profiles;
}

export function refreshScannedLan(
  profile: ServerProfile | undefined,
  scan: Pick<ServerProfile, 'deviceId' | 'token' | 'localUrls' | 'remoteUrls'>,
) {
  if (!profile?.deviceId || profile.deviceId !== scan.deviceId || profile.token !== scan.token ||
      !scan.localUrls?.length) return null;
  // The QR supplies hints, including any rotated Quick Tunnel. Probe with
  // the saved permissions and credentials. Only persist signed addresses.
  return resolveDevice({ ...profile, localUrls: scan.localUrls, remoteUrls: scan.remoteUrls })
    .then(result => ({ profile: syncedProfile(profile, result.verified), result }));
}
