import assert from 'node:assert/strict';
import test from 'node:test';
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { resolveBestEndpoint, resolveForPairing } from '../src/lib/api.ts';
import { DeviceUnreachableError, refreshPairedProfiles, refreshScannedLan } from '../src/lib/deviceRoutes.ts';
import { applyPairingQr, normalizeServerConfig, requiresTailscale, serverConnections, serverDraft } from '../src/lib/serverProfiles.ts';

const key = new Uint8Array(32).fill(37);
const deviceId = bytesToHex(ed25519.getPublicKey(key));
const token = 'ab'.repeat(24);
const home = 'http://192.168.1.12:8787';
const tail = 'https://box.example.ts.net:9876';
const cloud = 'https://box.example.com';
const fresh = 'https://new.trycloudflare.com';
const qr = (url, extra = {}) => JSON.stringify({ v: 2, device_id: deviceId, name: 'PC', token, url, ...extra });
const paired = { id: 'local-profile', name: 'My own name', token: 'old', deviceId, remoteUrl: cloud, remoteUrls: [cloud], url: cloud };
const scan = (data, profiles = [], draft = serverDraft(null)) => applyPairingQr(data, profiles, draft);

test('server cards show providers in priority order and mark the actual route', () => {
  const draft = scan(qr(tail, { endpoints: [home, fresh, cloud], cloudflare_named: [cloud, 'https://not-paired.example'] }));
  const cfg = normalizeServerConfig(draft);
  assert.deepEqual(cfg.cloudflareNamed, [cloud]);
  assert.deepEqual(serverDraft({ ...cfg, id: 'p', name: 'Box' }).cloudflareNamed, [cloud]);
  const rows = serverConnections(cfg, home + '/');
  assert.deepEqual(rows.map(row => row.provider), ['lan', 'tailscale', 'named', 'quick']);
  assert.deepEqual(rows.map(row => row.current), [true, false, false, false]);
  assert.equal(serverConnections(cfg, cloud)[2].current, true);
  assert.equal(serverConnections(cfg, fresh)[3].current, true);
  assert.equal(serverConnections(cfg).some(row => row.current), false);
  assert.equal(serverConnections({ url: cloud })[0].provider, 'remote');
  assert.equal(serverConnections({ url: home })[0].provider, 'lan');
});

test('named tunnel labels use signed metadata without adding new addresses', async t => {
  const cfg = normalizeServerConfig(scan(qr(tail)));
  t.mock.method(globalThis, 'fetch', async (_, req) =>
    signedResponse(req, [cloud, tail], { cloudflare_named: [cloud, fresh] }));
  const { verified } = await resolveBestEndpoint(cfg);
  assert.deepEqual(verified.config.cloudflareNamed, [cloud]);
  assert.deepEqual(verified.config.remoteUrls, [tail, cloud]);
});

test('Tailscale is required only when no alternative addresses exist', () => {
  assert.equal(requiresTailscale(scan(qr(tail))), true);
  assert.equal(requiresTailscale(scan(qr(tail, { endpoints: [cloud] }))), false);
  assert.equal(requiresTailscale(scan(qr(tail, { local_url: home }))), false);
  assert.equal(requiresTailscale(scan(qr(cloud))), false);
  assert.equal(requiresTailscale(scan(qr(home))), false);
  assert.equal(requiresTailscale(serverDraft(null)), false);
  assert.equal(requiresTailscale({ ...paired, remoteUrls: [tail] }), true);
});

test('new device prefers LAN independently of the primary QR address', () => {
  const next = scan(qr(cloud, { local_url: home, endpoints: [home, cloud, tail, tail] }));
  assert.equal(next.id, null);
  assert.equal(next.merged, false);
  assert.equal(next.deviceId, deviceId);
  assert.equal(next.name, 'PC');
  assert.deepEqual(next.remoteUrls, [tail, cloud]);
  assert.deepEqual(next.localUrls, [home]);
  const saved = normalizeServerConfig(next);
  assert.equal(saved.url, home);
  assert.equal(saved.remoteUrl, tail);
  assert.deepEqual(normalizeServerConfig(serverDraft({ ...saved, id: 'p', name: 'PC' })), saved);
});

test('after all old routes die a QR replaces addresses and token while retaining profile id and name', () => {
  for (const draft of [serverDraft(null), serverDraft(paired)]) {
    const next = scan(qr(fresh), [paired], draft);
    assert.equal(next.id, paired.id);
    assert.equal(next.name, paired.name);
    assert.equal(next.merged, true);
    assert.equal(next.token, token);
    assert.deepEqual(next.remoteUrls, [fresh]);
    assert.deepEqual(next.localUrls, []);
  }
  assert.deepEqual(paired.remoteUrls, [cloud]);
});

test('compact QR recovers the same identity, including from Add Server', () => {
  const compact = 'km2:' + Buffer.from(deviceId + token, 'hex').toString('base64url') + ':' + tail;
  const next = scan(compact, [paired]);
  assert.equal(next.id, paired.id);
  assert.equal(next.token, token);
  assert.equal(next.deviceId, deviceId);
  assert.equal(next.remoteUrl, tail);
  const all = scan(compact + '|' + ['~new', home, cloud].join('|'));
  assert.deepEqual(all.remoteUrls, [tail, cloud, fresh]);
  assert.deepEqual(all.localUrls, [home]);
  assert.throws(() => scan('km2:invalid:' + tail));
});

test('address reuse cannot merge another pinned device or downgrade to a legacy QR', () => {
  const other = { ...paired, deviceId: 'ff'.repeat(32), token };
  assert.equal(scan(qr(cloud), [other], serverDraft(other)).id, null);
  assert.equal(scan(JSON.stringify({ url: cloud, token }), [other]).id, null);
  assert.throws(() => scan(JSON.stringify({ url: cloud, token }), [other], serverDraft(other)));
  assert.throws(() => scan(qr(home, { token: '' }), [paired]));
  assert.throws(() => scan(qr('http://127.0.0.1:8787')));
  assert.throws(() => scan(qr('https://untrusted@box.example.com')));
  const legacy = { id: 'legacy', name: 'Laptop', url: home, token };
  assert.equal(scan(qr(tail), [legacy]).id, 'legacy');
  assert.equal(scan(qr(tail), [legacy, { ...legacy, id: 'other' }]).id, null);
});

function signedResponse(request, endpoints, override = {}, seed = key) {
  const { nonce, origin } = JSON.parse(request.body);
  const payload = JSON.stringify({ nonce, origin, endpoints, ...override });
  const signature = bytesToHex(ed25519.sign(utf8ToBytes(payload), seed));
  return Response.json({ payload, signature });
}

const office = 'http://192.168.27.53:8787';
const wifiProfile = (url, extra = {}) => ({
  ...paired, ...normalizeServerConfig(scan(qr(url, { local_url: home, ...extra }))),
});

test('rescanning the same computer on a different LAN auto-updates its saved routes', async t => {
  const before = wifiProfile(home);
  const scanned = scan(qr(office, { endpoints: [cloud] }), [before]);
  const probes = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    probes.push(url);
    assert.ok(!JSON.stringify(options).includes(token));
    return signedResponse(options, [office, office, cloud], { name: 'new hostname' });
  });
  const { profile, result } = await refreshScannedLan(before, scanned);
  assert.equal(result.url, office);
  assert.deepEqual(probes, [office + '/api/connections']);
  assert.deepEqual(profile.localUrls, [office]);
  assert.equal(profile.localUrl, office);
  assert.equal(profile.url, office);
  assert.equal(profile.name, before.name);
  assert.equal(profile.id, before.id);
  assert.equal((await refreshScannedLan(profile, scanned)).profile, profile);
  assert.equal(before.localUrl, home);
});

test('an older QR can use an allowed tunnel to get the latest signed LAN address', async t => {
  const saved = wifiProfile(cloud);
  const stale = 'http://10.12.0.5:8787';
  const scanned = scan(qr(fresh, { local_url: stale }), [saved]);
  const probes = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    probes.push(url);
    if (url.startsWith(stale)) throw new TypeError('moved');
    return signedResponse(options, [fresh, office]);
  });
  const { profile, result } = await refreshScannedLan(saved, scanned);
  assert.equal(result.url, office);
  assert.equal(result.route, 'lan');
  assert.deepEqual(profile.localUrls, [office]);
  assert.deepEqual(profile.remoteUrls, [fresh]);
  assert.deepEqual(probes, [stale, fresh, office].map(url => url + '/api/connections'));
});

test('unrelated keys, rotated tokens and forged replies cannot auto-update a saved LAN', async t => {
  const saved = wifiProfile(home);
  const scanned = scan(qr(office), [saved]);
  const probe = t.mock.method(globalThis, 'fetch', async (_, options) =>
    signedResponse(options, [office], {}, new Uint8Array(32).fill(99)));
  assert.equal(await refreshScannedLan(saved, { ...scanned, token: 'rotated' }), null);
  assert.equal(await refreshScannedLan(saved, { ...scanned, deviceId: 'cc'.repeat(32) }), null);
  assert.equal(await refreshScannedLan(saved, scan(qr(tail), [saved])), null);
  assert.equal(probe.mock.callCount(), 0);
  await assert.rejects(refreshScannedLan(saved, scanned), /verify/);
  assert.deepEqual(saved.localUrls, [home]);
});

test('signed Tailscale and Cloudflare snapshots replace a stale LAN without a scan', async t => {
  let available;
  const probes = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const { origin } = JSON.parse(options.body);
    probes.push(origin);
    if (origin !== available) throw new TypeError('network unavailable');
    return signedResponse(options, [origin, office]);
  });
  for (available of [tail, cloud, fresh]) {
    const saved = wifiProfile(available);
    let resolved;
    const updated = await refreshPairedProfiles([saved], saved.id, value => { resolved = value; });
    assert.equal(resolved.url, available);
    assert.equal(updated[0].localUrl, office);
    assert.deepEqual(updated[0].localUrls, [office]);
    assert.equal(updated[0].name, saved.name);
    assert.equal(await refreshPairedProfiles(updated, saved.id, () => {}), updated);
  }
  assert.deepEqual(probes, [tail, cloud, fresh].flatMap(url => [home, url, office, office, url]));
});

test('remote sync leaves manual profiles, LAN-only profiles, failed probes and the active selection alone', async t => {
  const manual = { id: 'manual', url: home, token, name: 'Manual' };
  const saved = wifiProfile(tail, { endpoints: [cloud] });
  const lanOnly = { ...wifiProfile(home), id: 'lan-only' };
  const profiles = [manual, saved, lanOnly];
  const probes = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    probes.push(url);
    return signedResponse(options, [tail, cloud, office], { cloudflare_named: [cloud] });
  });
  const next = await refreshPairedProfiles(profiles, manual.id, assert.fail);
  assert.deepEqual(probes, [tail + '/api/connections']);
  assert.equal(next[0], manual);
  assert.equal(next[1].localUrl, office);
  assert.deepEqual(next[1].cloudflareNamed, [cloud]);
  assert.equal(next[2], lanOnly);
  globalThis.fetch.mock.mockImplementation(async (url, options) => {
    probes.push(url);
    return signedResponse(options, [tail, home], { nonce: 'stale' });
  });
  assert.equal(await refreshPairedProfiles(next, manual.id, assert.fail), next);
  assert.deepEqual(probes, [tail + '/api/connections', tail + '/api/connections', cloud + '/api/connections']);
});

test('a signed response learns new routes and removes a dead tunnel without sending a bearer during discovery', async t => {
  const config = normalizeServerConfig(scan(qr(fresh, { local_url: home })));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.startsWith(fresh)) throw new Error('expired tunnel');
    assert.equal(url, home + '/api/connections');
    assert.ok(!JSON.stringify(options).includes(token));
    return signedResponse(options, [tail, home, cloud]);
  });
  const result = await resolveBestEndpoint(config);
  assert.equal(result.route, 'lan');
  assert.deepEqual(result.verified.config.remoteUrls, [tail, cloud]);
  assert.deepEqual(result.verified.config.localUrls, [home]);
  assert.equal(result.verified.config.deviceId, deviceId);
});

test('forged identities and replay are rejected before falling back to a verified public route', async t => {
  const config = normalizeServerConfig(scan(qr(home, { endpoints: [tail, cloud] })));
  const probes = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    probes.push(url);
    if (url.startsWith(home)) return signedResponse(options, [home], {}, new Uint8Array(32).fill(42));
    if (url.startsWith(tail)) return signedResponse(options, [tail], { nonce: 'stale' });
    return signedResponse(options, [cloud]);
  });
  const result = await resolveBestEndpoint(config);
  assert.equal(result.url, cloud);
  assert.deepEqual(probes, [home + '/api/connections', tail + '/api/connections', cloud + '/api/connections']);
});

test('an unreachable Tailscale address is distinct from a rejected device proof', async t => {
  const config = normalizeServerConfig(scan(qr(tail)));
  const probe = t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Network request failed'); });
  await assert.rejects(resolveBestEndpoint(config), DeviceUnreachableError);
  assert.equal(await resolveForPairing(config, true), null);
  await assert.rejects(resolveForPairing(config, false), DeviceUnreachableError);
  await assert.rejects(resolveForPairing(normalizeServerConfig(scan(qr(cloud))), true), DeviceUnreachableError);
  probe.mock.mockImplementation(async () => new Response('', { status: 401 }));
  await assert.rejects(resolveForPairing(config, true), /Cannot verify/);
  await assert.rejects(resolveBestEndpoint(config), /Cannot verify/);
  probe.mock.mockImplementation(async (_, request) => signedResponse(request, [tail], {}, new Uint8Array(32).fill(2)));
  await assert.rejects(resolveForPairing(config, true), /Cannot verify/);
  await assert.rejects(resolveBestEndpoint(config), /Cannot verify/);
});

test('pairing and reconnect try LAN, Tailscale, named and quick one tier at a time', async t => {
  const order = [home, tail, cloud, fresh];
  const cfg = normalizeServerConfig(scan(qr(cloud, { endpoints: [home, fresh, tail] })));
  const probes = [];
  let available;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const origin = JSON.parse(options.body).origin;
    probes.push(origin);
    if (origin !== available) throw new TypeError('network unavailable');
    return signedResponse(options, order);
  });
  for (available of order) {
    const result = await resolveForPairing(cfg, true);
    assert.equal(result.url, available);
    assert.equal(result.route, available === home ? 'lan' : 'remote');
    assert.deepEqual(probes.splice(0), order.slice(0, order.indexOf(available) + 1));
  }
  available = home;
  const result = await resolveBestEndpoint(cfg);
  assert.equal(result.url, home);
  assert.deepEqual(probes, [home]);
});

test('a paired computer returns to LAN after Wi-Fi comes back, even with every remote healthy', async t => {
  const saved = wifiProfile(cloud, { endpoints: [tail, fresh] });
  let wifi = false;
  const probes = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const { origin } = JSON.parse(options.body);
    probes.push(origin);
    if (!wifi && origin === home) throw new TypeError('offline');
    return signedResponse(options, [tail, cloud, fresh, home]);
  });
  const remote = await resolveBestEndpoint(saved);
  assert.equal(remote.url, tail);
  assert.deepEqual(probes.splice(0), [home, tail]);
  wifi = true;
  let current;
  await refreshPairedProfiles([{ ...saved, url: remote.url }], saved.id, result => { current = result; });
  assert.equal(current.route, 'lan');
  assert.equal(current.url, home);
  assert.deepEqual(probes, [home]);
});

test('unreachable routes still allow a signed alternative and never send a bearer', async t => {
  const config = normalizeServerConfig(scan(qr(cloud, { endpoints: [tail] })));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(!JSON.stringify(options).includes(token));
    if (url.startsWith(tail)) throw new TypeError('Network request failed');
    return signedResponse(options, [cloud]);
  });
  assert.equal((await resolveBestEndpoint(config)).url, cloud);
});

test('Select mode pins the chosen route without falling back, and Auto mode restores priority order', async t => {
  const base = normalizeServerConfig(scan(qr(cloud, { local_url: home, endpoints: [tail, fresh] })));
  const pinnedCloud = normalizeServerConfig({ ...base, preferredUrl: cloud });
  assert.equal(pinnedCloud.preferredUrl, cloud);
  assert.equal(pinnedCloud.url, cloud);
  assert.equal(requiresTailscale(pinnedCloud), false);
  assert.equal(requiresTailscale(normalizeServerConfig({ ...base, preferredUrl: tail })), true);
  assert.deepEqual(
    serverConnections(pinnedCloud, cloud).map(r => [r.url, r.selected, r.current]),
    [[home, false, false], [tail, false, false], [cloud, true, true], [fresh, false, false]],
  );
  // Unknown preferredUrl is dropped back to Auto mode.
  assert.equal(normalizeServerConfig({ ...base, preferredUrl: 'https://gone.example.com' }).preferredUrl, undefined);

  const probes = [];
  let cloudOnline = true;
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const { origin } = JSON.parse(options.body);
    probes.push(origin);
    if (origin === cloud && !cloudOnline) throw new TypeError('offline');
    return signedResponse(options, [home, tail, cloud, fresh]);
  });

  // Pinned to Cloudflare: skips healthy LAN and Tailscale.
  const selected = await resolveBestEndpoint(pinnedCloud);
  assert.equal(selected.url, cloud);
  assert.equal(selected.route, 'remote');
  assert.deepEqual(probes.splice(0), [cloud]);

  // If pinned route is offline, does not silently fall back to LAN or Tailscale.
  cloudOnline = false;
  await assert.rejects(resolveBestEndpoint(pinnedCloud), DeviceUnreachableError);
  assert.deepEqual(probes.splice(0), [cloud]);

  // Switching back to Auto (preferredUrl cleared) uses LAN first.
  const auto = normalizeServerConfig({ ...pinnedCloud, preferredUrl: undefined });
  assert.equal(auto.preferredUrl, undefined);
  const resolved = await resolveBestEndpoint(auto);
  assert.equal(resolved.url, home);
  assert.equal(resolved.route, 'lan');
  assert.deepEqual(probes.splice(0), [home]);
});

test('Select mode also works for legacy manual profiles', async t => {
  const legacy = normalizeServerConfig({ token, localUrls: [home], remoteUrl: cloud, preferredUrl: cloud });
  assert.equal(legacy.preferredUrl, cloud);
  const probes = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    probes.push(url);
    return Response.json({ ok: true });
  });
  const resolved = await resolveBestEndpoint(legacy);
  assert.equal(resolved.url, cloud);
  assert.equal(resolved.route, 'remote');
  assert.deepEqual(probes, [cloud + '/api/health']);
});

test('cold-start remote route hint probes LAN and hinted remote in parallel with LAN preference window and Ed25519 verification', async t => {
  const cfg = normalizeServerConfig(scan(qr(cloud, { local_url: home, endpoints: [tail, fresh] })));

  // Case 1: LAN hangs (simulating cellular off home Wi-Fi), hinted Tailscale succeeds fast.
  const started = Date.now();
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { origin } = JSON.parse(options.body);
    seen.push(origin);
    assert.ok(!JSON.stringify(options).includes(token));
    if (origin === home) {
      await new Promise((_, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    }
    return signedResponse(options, [home, tail, cloud, fresh]);
  });
  const cellularResult = await resolveBestEndpoint(cfg, {
    lastRouteHint: { routeKind: 'remote', origin: tail, updatedAt: Date.now() },
  });
  const elapsed = Date.now() - started;
  assert.equal(cellularResult.url, tail);
  assert.equal(cellularResult.route, 'remote');
  assert.deepEqual(seen.sort(), [home, tail].sort());
  // Finished well under the 1000ms LAN timeout (LAN preference window is 150ms).
  assert.ok(elapsed < 600, `Expected parallel probe to finish quickly, took ${elapsed}ms`);

  // Case 2: Both LAN and hinted remote respond within the 150ms preference window -> LAN wins.
  globalThis.fetch.mock.mockImplementation(async (_url, options) => {
    const { origin } = JSON.parse(options.body);
    if (origin === home) {
      await new Promise((r) => setTimeout(r, 30));
    }
    return signedResponse(options, [home, tail, cloud, fresh]);
  });
  const wifiResult = await resolveBestEndpoint(cfg, {
    lastRouteHint: { routeKind: 'remote', origin: tail, updatedAt: Date.now() },
  });
  assert.equal(wifiResult.url, home);
  assert.equal(wifiResult.route, 'lan');

  // Case 3: Forged Ed25519 signature on hinted remote is rejected and falls back to verified next tier.
  globalThis.fetch.mock.mockImplementation(async (_url, options) => {
    const { origin } = JSON.parse(options.body);
    if (origin === home) throw new TypeError('offline');
    if (origin === tail) return signedResponse(options, [tail], {}, new Uint8Array(32).fill(99));
    return signedResponse(options, [cloud]);
  });
  const verifiedFallback = await resolveBestEndpoint(cfg, {
    lastRouteHint: { routeKind: 'remote', origin: tail, updatedAt: Date.now() },
  });
  assert.equal(verifiedFallback.url, cloud);
  assert.equal(verifiedFallback.route, 'remote');
});

test('refreshPairedProfiles respects skipActive so recently-resolved active profiles are not double-probed', async t => {
  const active = wifiProfile(tail, { endpoints: [cloud] });
  const inactive = { ...wifiProfile(cloud), id: 'inactive-box', name: 'Inactive' };
  const probes = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    probes.push(url);
    return signedResponse(options, [cloud, office]);
  });
  let activeCalled = false;
  const updated = await refreshPairedProfiles(
    [active, inactive],
    active.id,
    () => { activeCalled = true; },
    { skipActive: true }
  );
  assert.equal(activeCalled, false);
  assert.deepEqual(probes, [cloud + '/api/connections']);
  assert.equal(updated[0], active);
  assert.equal(updated[1].localUrl, office);
});
