import assert from 'node:assert/strict';
import test from 'node:test';
import { expoTarget, isService, lanPreview, portNumber, sameOrigin, trustedTransport } from '../src/lib/development.ts';

const web = {
  id: 'a'.repeat(32), port: 5173, path: '/docs/', project: 'docs',
  socket: '/tmp/kitty-dev', windowId: 7, kind: 'web',
};
const bridge = 'https://bridge.example.org';
const lan = 'http://192.168.0.40:8787';
function expo(url, runtime = 'expo', runtimes = ['expo']) {
  const launch = { url, runtime };
  return { ...web, kind: 'expo', port: 8081, runtimes, platforms: { android: launch, ios: launch } };
}

test('only accepts bounded services with relative paths', () => {
  assert.ok(isService(web));
  for (const invalid of [null, { ...web, port: 80 }, { ...web, port: 65536 }, { ...web, id: '../x' },
    { ...web, path: '//example.org' }, { ...web, path: '/x?secret=1' }, { ...web, path: '/\\example.org' }]) {
    assert.equal(isService(invalid), false);
  }
});

test('LAN fallback never constructs a new public bridge port and preview navigation stays on origin', () => {
  assert.equal(lanPreview(bridge, web), null);
  assert.equal(lanPreview(lan, web), 'http://192.168.0.40:5173/docs/');
  assert.ok(sameOrigin('http://127.0.0.1:4000/about', 'http://127.0.0.1:4000/'));
  for (const other of ['http://127.0.0.1:4001/', 'http://127.0.0.1:4000@other.com', 'file:///x', 'javascript:alert(1)']) {
    assert.equal(sameOrigin(other, 'http://127.0.0.1:4000/'), false);
  }
});

test('Expo Go keeps Metro port and CLI query through the Android relay', () => {
  const local = expo('exp://127.0.0.1:8081?__expo_disable_fab=1');
  assert.deepEqual(expoTarget(local, 'android', bridge, true), { tunnel: true, url: 'exp://127.0.0.1:8081?__expo_disable_fab=1' });
  assert.equal(expoTarget(local, 'ios', lan, false), 'unreachable');
  assert.equal(expoTarget(local, 'android', bridge, false), 'unreachable');
  const picker = expo('http://localhost:8081/_expo/loading', '', ['expo', 'custom']);
  assert.deepEqual(expoTarget(picker, 'android', bridge, true), { tunnel: true, url: 'exp://127.0.0.1:8081' });
});

test('public Expo tunnels and LAN addresses require an explicit handoff', () => {
  const remote = 'exps://app.example.org';
  const local = 'exp://192.168.0.40:8081';
  assert.deepEqual(expoTarget(expo(remote), 'ios', bridge, false), { tunnel: false, url: remote });
  assert.deepEqual(expoTarget(expo(local), 'ios', lan, false), { tunnel: false, url: local });
  assert.equal(expoTarget(expo(local), 'ios', bridge, false), 'unreachable');
  for (const url of ['intent://example', 'https://example', 'exp://user:pw@host', 'javascript:alert(1)']) {
    assert.equal(expoTarget(expo(url), 'android', bridge, true), 'unsupported');
  }
});

test('ADB inputs accept only unprivileged integer ports', () => {
  assert.equal(portNumber('1024'), 1024);
  assert.equal(portNumber('65535'), 65535);
  for (const invalid of ['-1', '1023', '0', '1.1', '192.168.0.1:5555', '65536', '2222\n']) {
    assert.equal(portNumber(invalid), null);
  }
});

test('remote connections require HTTPS and custom schemes cannot trigger another app', () => {
  assert.equal(trustedTransport(lan), true);
  assert.equal(trustedTransport(bridge), true);
  for (const url of ['http://bridge.example.org', 'http://10.1.2.3.example.org', 'http://127.0.0.1@host', 'file:///x', 'https://example.org/?token=secret']) {
    assert.equal(trustedTransport(url), false);
  }
  const custom = expo('example://project?url=http://localhost:8081', 'custom', ['custom']);
  assert.equal(expoTarget(custom, 'android', bridge, true), 'unsupported');
});
