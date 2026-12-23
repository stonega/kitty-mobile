import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearEndpointCache,
  getCachedEndpoint,
  invalidateCachedEndpoint,
  rememberVerifiedEndpoint,
} from '../src/lib/endpointCache.ts';
import { TerminalFrameCache } from '../src/lib/terminalFrameCache.ts';

test('endpointCache reuses verified routes, rejects unverified/mismatched device routes, and honors TTL & invalidation', () => {
  clearEndpointCache();
  const cfg = {
    url: 'https://demo.trycloudflare.com',
    token: 'tok-1',
    deviceId: 'a'.repeat(64),
    localUrls: ['http://192.168.1.10:8787'],
    remoteUrls: ['https://demo.trycloudflare.com'],
  };

  // Unverified endpoint must never be cached for a pinned device.
  rememberVerifiedEndpoint(cfg, {
    url: 'https://demo.trycloudflare.com',
    route: 'remote',
  }, 1000);
  assert.equal(getCachedEndpoint(cfg, 1000), null);

  // Cryptographically verified endpoint is cached and returned immediately.
  const verified = {
    url: 'https://demo.trycloudflare.com',
    route: 'remote',
    latencyMs: 120,
    verified: { config: cfg, name: 'macbook' },
  };
  rememberVerifiedEndpoint(cfg, verified, 1000);
  assert.equal(getCachedEndpoint(cfg, 2000)?.url, 'https://demo.trycloudflare.com');

  // Rotating token or removing the URL invalidates reuse.
  assert.equal(getCachedEndpoint({ ...cfg, token: 'tok-2' }, 2000), null);
  assert.equal(
    getCachedEndpoint({ ...cfg, remoteUrls: ['https://other.trycloudflare.com'] }, 2000),
    null,
  );

  // Expires after TTL.
  assert.equal(getCachedEndpoint(cfg, 1000 + 6 * 60_000), null);

  // Explicit invalidation clears entry immediately.
  rememberVerifiedEndpoint(cfg, verified, 1000);
  invalidateCachedEndpoint(cfg);
  assert.equal(getCachedEndpoint(cfg, 1500), null);
});

test('TerminalFrameCache hydrates cached frames, maintains LRU bound, and deletes closed windows', () => {
  const frames = new TerminalFrameCache();
  frames.set('"p1":["/tmp/k",1,10]', {
    ansi: 'hello world',
    cols: 100,
    rows: 30,
    title: 'vim',
    cwd: '/repo',
    status: 'running',
  });
  frames.set('"p1":["/tmp/k",1,10]', {
    status: 'idle',
  });
  const hit = frames.get('"p1":["/tmp/k",1,10]');
  assert.equal(hit?.ansi, 'hello world');
  assert.equal(hit?.status, 'idle');
  assert.equal(hit?.cols, 100);

  // Fill past LRU cap (24) and verify oldest gets evicted while recently accessed stays.
  for (let i = 0; i < 30; i++) {
    frames.set(`"p1":["/tmp/k",${i + 2},${i + 20}]`, { ansi: `frame-${i}` });
  }
  assert.equal(frames.get('"p1":["/tmp/k",1,10]'), undefined);
  assert.equal(frames.get('"p1":["/tmp/k",31,49]')?.ansi, 'frame-29');

  frames.delete('"p1":["/tmp/k",31,49]');
  assert.equal(frames.get('"p1":["/tmp/k",31,49]'), undefined);
});
