import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveBestEndpoint } from '../src/lib/api.ts';
import {
  applyPairingQr,
  normalizeServerConfig,
  serverDraft,
} from '../src/lib/serverProfiles.ts';

const home = 'http://192.168.1.12:8787';
const office = 'http://10.0.0.3:8787';
const tunnel = 'https://kitty.example.com';
const profile = { id: 'laptop', name: 'Laptop', url: tunnel, localUrl: home, token: 'test' };
const qr = (local_url, url = tunnel, token = 'test') => JSON.stringify({ url, local_url, token });

test('manual LAN entries are normalized, deduplicated and removable across saves', () => {
  const draft = serverDraft(profile);
  assert.deepEqual(draft.localUrls, [home]);
  draft.localUrls.push(' ', ' 10.0.0.3:8787/ ', office, home + '/');
  const saved = normalizeServerConfig(draft);
  assert.equal(saved.url, tunnel);
  assert.equal(saved.localUrl, home);
  assert.deepEqual(saved.localUrls, [home, office]);

  const edited = serverDraft({ ...profile, ...JSON.parse(JSON.stringify(saved)) });
  edited.localUrls.shift();
  edited.remoteUrl = '';
  const localOnly = normalizeServerConfig(edited);
  assert.equal(localOnly.url, office);
  assert.equal(localOnly.remoteUrl, undefined);
  assert.deepEqual(localOnly.localUrls, [office]);
  assert.equal(normalizeServerConfig({ localUrls: ['', '  '] }).url, '');
});

test('a scan from Add merges into the matching tunnel and keeps the saved profile identity', () => {
  const other = { ...profile, id: 'other', url: tunnel + '/other' };
  const first = applyPairingQr(qr(office, ' https://KITTY.example.com:443/ '),
    [other, profile], serverDraft(null));
  assert.equal(first.id, profile.id);
  assert.equal(first.name, profile.name);
  assert.equal(first.merged, true);
  assert.deepEqual(first.localUrls, [home, office]);

  const repeated = applyPairingQr(qr(office + '/'), [profile], first);
  assert.deepEqual(repeated, first);
  assert.deepEqual(serverDraft(profile).localUrls, [home]);
});

test('editing and rescanning keeps unsaved LAN changes and uses a rotated QR token', () => {
  const draft = serverDraft(profile);
  draft.name = 'Work laptop';
  draft.localUrls = [office];
  const scan = applyPairingQr(qr(undefined, tunnel, 'new-token'), [profile], draft);
  assert.deepEqual(scan.localUrls, [office]);
  assert.equal(scan.name, draft.name);
  assert.equal(scan.token, 'new-token');
});

test('a QR without a token cannot send a saved credential to a new LAN address', () => {
  const duplicate = applyPairingQr(qr(home, tunnel, ''), [profile], serverDraft(null));
  assert.equal(duplicate.token, profile.token);
  const added = applyPairingQr(qr(office, tunnel, ''), [profile], serverDraft(null));
  assert.equal(added.token, '');
});

test('a shared private IP alone never matches a different server', () => {
  for (const data of [qr(home, 'https://other.example.com'), qr(home, home, 'different')]) {
    const next = applyPairingQr(data, [profile], serverDraft(null));
    assert.equal(next.id, null);
    assert.equal(next.merged, false);
    assert.deepEqual(next.localUrls, [home]);
  }
  assert.throws(() => applyPairingQr('{}', [profile], serverDraft(null)));
});

test('a LAN-only QR with identical url and local_url contributes a single address', () => {
  const next = applyPairingQr(qr(home, home), [], serverDraft(null));
  assert.equal(next.remoteUrl, '');
  assert.deepEqual(next.localUrls, [home]);
  assert.deepEqual(normalizeServerConfig({ url: home }).localUrls, [home]);
});

test('LAN probes race without credentials, cancel slow probes and skip the tunnel on success', async (t) => {
  const probes = [];
  let slow;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    probes.push(url);
    assert.equal(options.headers, undefined);
    if (url === home + '/api/health') {
      slow = options.signal;
      return new Promise((_, reject) => slow.addEventListener('abort', () => reject(new Error('aborted'))));
    }
    return Response.json({ ok: true });
  });
  const resolved = await resolveBestEndpoint({ ...profile, localUrls: [home, office, home] });
  assert.deepEqual(probes, [home + '/api/health', office + '/api/health']);
  assert.equal(resolved.url, office);
  assert.equal(resolved.route, 'lan');
  assert.ok(resolved.latencyMs > 0);
  assert.equal(slow.aborted, true);
});

test('all LAN probes time out together before falling back to the tunnel', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signals = [];
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    if (url === tunnel + '/api/health') return Response.json({ ok: true });
    signals.push(signal);
    return new Promise(() => {});
  });
  const pending = resolveBestEndpoint({ ...profile, localUrls: [home, office] });
  assert.equal(signals.length, 2);
  t.mock.timers.tick(650);
  assert.ok(signals.every((signal) => signal.aborted));
  const resolved = await pending;
  assert.equal(resolved.route, 'remote');
  assert.equal(resolved.url, tunnel);
});

test('a previously selected LAN can change on reconnect even without a tunnel', async (t) => {
  let available = office;
  t.mock.method(globalThis, 'fetch', async (url) =>
    Response.json({ ok: url === available + '/api/health' }));
  const cfg = normalizeServerConfig({ localUrls: [home, office] });
  const first = await resolveBestEndpoint(cfg);
  assert.equal(first.url, office);
  available = home;
  const next = await resolveBestEndpoint({ ...cfg, url: first.url });
  assert.equal(next.route, 'lan');
  assert.equal(next.url, home);
});

test('only uses the tunnel after every LAN address fails its health check', async (t) => {
  const probes = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    probes.push(url);
    if (url.startsWith(home)) throw new Error('offline');
    if (url.startsWith(office)) return new Response('unrelated web server');
    return Response.json({ ok: true });
  });
  const resolved = await resolveBestEndpoint({
    url: office, token: 'test', localUrls: [home, office], remoteUrl: tunnel,
  });
  assert.deepEqual(probes, [home, office, tunnel].map((url) => url + '/api/health'));
  assert.equal(resolved.url, tunnel);
  assert.equal(resolved.route, 'remote');
  assert.ok(resolved.latencyMs > 0);
});
