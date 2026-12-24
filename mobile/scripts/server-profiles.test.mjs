import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveBestEndpoint } from '../src/lib/api.ts';
import {
  applyPairingQr,
  deviceOrigin,
  isTailnet,
  normalizeServerConfig,
  serverConnections,
  serverDraft,
} from '../src/lib/serverProfiles.ts';

const home = 'http://192.168.1.12:8787';
const office = 'http://10.0.0.3:8787';
const tunnel = 'https://kitty.example.com';
const profile = { id: 'laptop', name: 'Laptop', url: tunnel, localUrl: home, token: 'test' };
const qr = (local_url, url = tunnel, token = 'test') => JSON.stringify({ url, local_url, token });

test('rescan a new Quick Tunnel hostname only into a unique remote-only profile with the same token', () => {
  const old = { ...profile, url: 'https://old.trycloudflare.com', localUrl: undefined };
  const url = 'https://fresh-start.trycloudflare.com';
  const scan = (profiles, token = 'test') => applyPairingQr(qr(undefined, url, token), profiles, serverDraft(null));
  const updated = scan([old]);
  assert.equal(updated.id, old.id);
  assert.equal(updated.name, old.name);
  assert.equal(updated.remoteUrl, url);
  assert.deepEqual(updated.localUrls, []);
  assert.equal(scan([old], '').id, null);
  assert.equal(scan([old], 'another').id, null);
  assert.equal(scan([old, { ...old, id: 'other' }]).id, null);
  assert.equal(scan([{ ...old, localUrl: home }]).id, null);
  assert.equal(scan([{ ...old, url: 'https://old.trycloudflare.com.example.com' }]).id, null);
  const edited = applyPairingQr(qr(undefined, url), [profile], serverDraft(profile));
  assert.deepEqual(edited.localUrls, []);
});

test('a Tailscale Serve QR pairs and reconnects over HTTPS without a LAN address', async (t) => {
  const url = 'https://laptop.example.ts.net:8787';
  const draft = applyPairingQr(qr(undefined, url), [], serverDraft(null));
  const saved = { ...normalizeServerConfig(draft), id: 'tail', name: 'Laptop' };
  assert.equal(saved.remoteUrl, url);
  assert.deepEqual(saved.localUrls, []);
  const scan = applyPairingQr(qr(undefined, url + '/', 'rotated'), [saved], serverDraft(null));
  assert.equal(scan.id, saved.id);
  assert.equal(scan.token, 'rotated');
  const probes = [];
  t.mock.method(globalThis, 'fetch', async (address) => {
    probes.push(address);
    return Response.json({ ok: true });
  });
  const resolved = await resolveBestEndpoint(saved);
  assert.deepEqual(probes, [url + '/api/health']);
  assert.equal(resolved.route, 'remote');
  assert.equal(resolved.url, url);
});

test('switching a profile to Serve drops stale LAN probes and keeps the saved identity', () => {
  const url = 'https://10.example.ts.net:8787';
  const next = applyPairingQr(qr(undefined, url), [profile], serverDraft(profile));
  assert.equal(next.id, profile.id);
  assert.equal(next.name, profile.name);
  assert.equal(next.remoteUrl, url);
  assert.deepEqual(next.localUrls, []);
  assert.deepEqual(serverDraft(profile).localUrls, [home]);
});

test('manual LAN entries are normalized, deduplicated and removable across saves', () => {
  const draft = serverDraft(profile);
  assert.deepEqual(draft.localUrls, [home]);
  draft.localUrls.push(' ', ' 10.0.0.3:8787/ ', office, home + '/');
  const saved = normalizeServerConfig(draft);
  assert.equal(saved.url, home);
  assert.equal(saved.remoteUrl, tunnel);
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

test('v2 profile tokens are trimmed and whitespace-only tokens are rejected', () => {
  const deviceId = 'ab'.repeat(32);
  const config = normalizeServerConfig({
    deviceId,
    token: '  secret-token  ',
    remoteUrls: [tunnel],
  });
  assert.equal(config.token, 'secret-token');
  assert.throws(() => normalizeServerConfig({
    deviceId,
    token: ' \n\t ',
    remoteUrls: [tunnel],
  }), /Invalid device pairing/);
});

test('LAN probes race without credentials and skip the healthy tunnel when a LAN answers', async (t) => {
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

test('all LAN probes share a deadline when no tunnel is configured', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signals = [];
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    if (url === tunnel + '/api/health') return Response.json({ ok: true });
    signals.push(signal);
    return new Promise(() => {});
  });
  const pending = resolveBestEndpoint({ url: home, token: 'test', localUrls: [home, office] });
  assert.equal(signals.length, 2);
  t.mock.timers.tick(650);
  assert.ok(signals.every((signal) => signal.aborted));
  const resolved = await pending;
  assert.equal(resolved.route, 'lan');
  assert.equal(resolved.url, home);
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

test('a healthy tunnel is used only after all previously selected LAN addresses fail', async (t) => {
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
  assert.deepEqual(probes, [home + '/api/health', office + '/api/health', tunnel + '/api/health']);
  assert.equal(resolved.url, tunnel);
  assert.equal(resolved.route, 'remote');
  assert.ok(resolved.latencyMs > 0);
});

test('self-hosted Headscale WireGuard IP (100.64.0.0/10) is recognized as tailnet', () => {
  const headscale = 'http://100.64.0.5:8787';
  assert.equal(isTailnet(headscale), true);
  assert.equal(deviceOrigin(headscale), headscale);
  assert.equal(isTailnet('http://100.63.0.5:8787'), false);
  assert.equal(deviceOrigin('http://100.63.0.5:8787'), '');
  assert.equal(isTailnet('http://100.128.0.1:8787'), false);

  const deviceId = 'cd'.repeat(32);
  const cfg = normalizeServerConfig({
    deviceId,
    token: 'headscale-token',
    localUrls: [home],
    remoteUrls: [tunnel, headscale],
  });
  assert.deepEqual(cfg.remoteUrls, [headscale, tunnel]);
  const conns = serverConnections(cfg);
  assert.equal(conns.find((c) => c.url === headscale)?.provider, 'tailscale');
});
