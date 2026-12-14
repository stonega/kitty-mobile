import assert from 'node:assert/strict';
import test from 'node:test';
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { resolveBestEndpoint } from '../src/lib/api.ts';
import { applyPairingQr, normalizeServerConfig, serverDraft } from '../src/lib/serverProfiles.ts';

const key = new Uint8Array(32).fill(37);
const deviceId = bytesToHex(ed25519.getPublicKey(key));
const token = 'ab'.repeat(24);
const home = 'http://192.168.1.12:8787';
const tail = 'https://box.example.ts.net:9876';
const cloud = 'https://box.example.com';
const fresh = 'https://new.trycloudflare.com';
const qr = (url, extra = {}) => JSON.stringify({ v: 2, device_id: deviceId, name: 'PC', token, url, ...extra });
const paired = { id: 'local-profile', name: 'My own name', token: 'old', deviceId, remoteUrl: cloud, remoteUrls: [cloud], url: cloud, allowPublic: true };
const scan = (data, profiles = [], draft = serverDraft(null)) => applyPairingQr(data, profiles, draft);

test('new device gets all routes, with private remote preferred and distinct from LAN', () => {
  const next = scan(qr(cloud, { local_url: home, endpoints: [home, cloud, tail, tail] }));
  assert.equal(next.id, null);
  assert.equal(next.merged, false);
  assert.equal(next.deviceId, deviceId);
  assert.equal(next.name, 'PC');
  assert.deepEqual(next.remoteUrls, [tail, cloud]);
  assert.deepEqual(next.localUrls, [home]);
  const saved = normalizeServerConfig(next);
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

test('a signed response learns new routes and removes a dead tunnel without sending a bearer during discovery', async t => {
  const config = normalizeServerConfig(scan(qr(fresh, { local_url: home })));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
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

test('a private scan never silently opts into public fallback, and forged identities and replay are rejected', async t => {
  const config = normalizeServerConfig(scan(qr(home, { endpoints: [tail, cloud] })));
  const probes = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    probes.push(url);
    if (url.startsWith(home)) return signedResponse(options, [home], {}, new Uint8Array(32).fill(42));
    if (url.startsWith(tail)) return signedResponse(options, [tail], { nonce: 'stale' });
    return signedResponse(options, [cloud]);
  });
  await assert.rejects(resolveBestEndpoint(config), /verify/);
  assert.deepEqual(probes, [home + '/api/connections', tail + '/api/connections']);
  const result = await resolveBestEndpoint({ ...config, allowPublic: true });
  assert.equal(result.url, cloud);
});
