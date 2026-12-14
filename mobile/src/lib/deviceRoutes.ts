import { ed25519 } from '@noble/curves/ed25519.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import type { ServerConfig } from '../types/kitty';
import { deviceConfig, deviceOrigin, isTailnet } from './serverProfiles.ts';

export interface VerifiedRoutes {
  config: ServerConfig;
  name: string;
}

let sequence = 0;

// The old URL may now belong to another device. Prove possession without
// sending the bearer credential, and verify the device before using the URL.
export async function verifyRoutes(cfg: ServerConfig, origin: string, signal: AbortSignal): Promise<VerifiedRoutes> {
  if (!cfg.deviceId || deviceOrigin(origin) !== origin) throw new Error('Invalid device origin');
  const mac = (value: string) => bytesToHex(hmac(sha256, utf8ToBytes(cfg.token), utf8ToBytes(value)));
  const nonce = mac(`kitty-nonce-v2\n${Date.now()}\n${++sequence}\n${Math.random()}`);
  const proof = mac(`kitty-routes-v2\n${nonce}\n${origin}`);
  const response = await fetch(origin + '/api/connections', {
    method: 'POST', signal, redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nonce, origin, proof }),
  });
  if (!response.ok) throw new Error('Pairing rejected');
  const { payload, signature } = await response.json();
  if (typeof payload !== 'string' || payload.length > 16384 || !/^[0-9a-f]{128}$/.test(signature) ||
      !ed25519.verify(hexToBytes(signature), utf8ToBytes(payload), hexToBytes(cfg.deviceId), { zip215: false })) {
    throw new Error('Device verification failed');
  }
  const data = JSON.parse(payload);
  if (data.nonce !== nonce || data.origin !== origin || !Array.isArray(data.endpoints) ||
      !data.endpoints.includes(origin)) throw new Error('Invalid device response');
  return { config: deviceConfig(cfg, data.endpoints), name: typeof data.name === 'string' ? data.name.trim() : '' };
}

export async function resolveDevice(cfg: ServerConfig) {
  const remotes = cfg.remoteUrls ?? [];
  const groups = [
    cfg.localUrls ?? [],
    remotes.filter(isTailnet),
    cfg.allowPublic ? remotes.filter(url => !isTailnet(url)) : [],
  ];
  for (const [i, urls] of groups.entries()) {
    if (!urls.length) continue;
    const controller = new AbortController();
    const started = Date.now();
    const timer = setTimeout(() => controller.abort(), i === 0 ? 1000 : 3000);
    try {
      return await Promise.any(urls.map(async url => {
        const verified = await verifyRoutes(cfg, url, controller.signal);
        return { url, route: i === 0 ? 'lan' as const : 'remote' as const,
          latencyMs: Math.max(1, Date.now() - started), verified };
      }));
    } catch {
      // No verified route in this group. Never fall back to an unverified bearer request.
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  throw new Error('Cannot verify this device. Scan a new pairing QR to reconnect.');
}
