import { ed25519 } from '@noble/curves/ed25519.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import type { ServerConfig, ServerProfile } from '../types/kitty';
import { deviceConfig, deviceOrigin, isQuickTunnel, isTailnet } from './serverProfiles.ts';

export interface VerifiedRoutes {
  config: ServerConfig;
  name: string;
}

let sequence = 0;

// Transport failures can be fixed by reconnecting. A rejected challenge
// or an invalid signature must never be presented as just a network issue.
export class DeviceUnreachableError extends Error {}

// The old URL may now belong to another device. Prove possession without
// sending the bearer credential, and verify the device before using the URL.
export async function verifyRoutes(cfg: ServerConfig, origin: string, signal: AbortSignal): Promise<VerifiedRoutes> {
  if (!cfg.deviceId || deviceOrigin(origin) !== origin) throw new Error('Invalid device origin');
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

export async function resolveDevice(cfg: ServerConfig, remoteOnly = false) {
  const localUrls = remoteOnly ? [] : cfg.localUrls ?? (cfg.localUrl ? [cfg.localUrl] : []);
  const remotes = cfg.remoteUrls ?? [];
  const publicUrls = cfg.allowPublic ? remotes.filter(url => !isTailnet(url)) : [];
  let unavailable = 0;
  let attempted = 0;
  // Race only addresses in the same tier. A reachable LAN should never
  // require a request through a VPN or public tunnel.
  async function probe(route: 'lan' | 'remote', urls: string[]) {
    if (!urls.length) return null;
    attempted += urls.length;
    const controller = new AbortController();
    const started = Date.now();
    const timer = setTimeout(() => controller.abort(), route === 'lan' ? 1000 : 3000);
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
      controller.abort();
    }
  }
  const lan = await probe('lan', localUrls);
  if (lan) return lan;
  for (const urls of [
    remotes.filter(isTailnet),
    publicUrls.filter(url => !isQuickTunnel(url)),
    publicUrls.filter(isQuickTunnel),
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
// cannot change the user's name, public access preference or credentials.
function syncedProfile(profile: ServerProfile, { config }: VerifiedRoutes): ServerProfile {
  if (JSON.stringify(config.localUrls) === JSON.stringify(profile.localUrls) &&
      JSON.stringify(config.remoteUrls) === JSON.stringify(profile.remoteUrls) &&
      JSON.stringify(config.cloudflareNamed) === JSON.stringify(profile.cloudflareNamed)) return profile;
  return { ...config, id: profile.id, name: profile.name, allowPublic: profile.allowPublic };
}

export async function refreshPairedProfiles(
  profiles: ServerProfile[],
  activeId: string,
  onActive: (result: DeviceConnection) => void,
): Promise<ServerProfile[]> {
  const next = await Promise.all(profiles.map(async profile => {
    if (!profile.deviceId) return profile;
    const active = profile.id === activeId;
    // Inactive computers can advertise their new LAN over an allowed remote.
    // Don't probe old private addresses on the phone's current Wi-Fi for them.
    if (!active && !profile.remoteUrls?.some(url => isTailnet(url) || profile.allowPublic)) return profile;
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
