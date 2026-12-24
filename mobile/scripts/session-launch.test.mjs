import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchSessions, launchWindow } from '../src/lib/api.ts';
import { findLaunchedWindow, getLaunchTarget, LAUNCH_MODES } from '../src/lib/sessionLaunch.ts';

const selected = {
  tabs: [
    { windows: [{ id: 1, is_active: true, cwd: '/other/tab' }] },
    { is_active: true, windows: [
      { id: 2, cwd: '/other/pane' },
      { id: 3, is_active: true, cwd: '/projects/kitty mobile' },
    ] },
  ],
};
const instance = {
  socket: '/tmp/kitty-test',
  name: 'kitty-test',
  os_windows: [
    selected,
    { is_focused: true, tabs: [{ windows: [{ id: 4, cwd: '/desktop' }] }] },
  ],
};

test('launch dialog sends distinct desktop window, tab, and split requests', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const { type, location } = JSON.parse(init.body);
    requests.push(location ? { type, location } : { type });
    return Response.json({ ok: true, id: 5 });
  });
  const config = { url: 'http://localhost:8787', token: 'test' };
  for (const { type, location } of LAUNCH_MODES) {
    await launchWindow(config, instance.socket, { type, location });
  }
  assert.deepEqual(requests, [
    { type: 'tab' },
    { type: 'os-window' },
    { type: 'window', location: 'hsplit' },
    { type: 'window', location: 'vsplit' },
  ]);
  assert.deepEqual(
    LAUNCH_MODES.map((m) => m.noticeKey),
    ['sessions.noticeTab', 'sessions.noticeWindow', 'sessions.noticeHsplit', 'sessions.noticeVsplit']
  );
});

test('new tab inherits the active pane of the selected OS window across desktop focus changes', async (t) => {
  const target = getLaunchTarget(instance, selected);
  assert.equal(target.sourceWindowId, 3);
  assert.equal(target.cwd, '/projects/kitty mobile');

  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    requests.push(JSON.parse(init.body));
    return Response.json({ ok: true, id: 5 });
  });
  const config = { url: 'http://localhost:8787', token: 'test' };
  for (const cwd of [target.cwd, '/manual']) {
    await launchWindow(config, target.socket, { type: 'tab', sourceWindowId: target.sourceWindowId, cwd });
  }
  assert.deepEqual(requests, [
    { socket: instance.socket, type: 'tab', source_window_id: 3, cwd: '/projects/kitty mobile' },
    { socket: instance.socket, type: 'tab', source_window_id: 3, cwd: '/manual' },
  ]);
});

test('classic layout follows desktop focus and empty windows never borrow another window’s directory', () => {
  const classic = getLaunchTarget(instance);
  assert.equal(classic.cwd, '/desktop');
  assert.equal(classic.sourceWindowId, 4);
  for (const osWindow of [{ tabs: [] }, { tabs: [{ windows: [] }] }]) {
    const empty = getLaunchTarget(instance, osWindow);
    assert.equal(empty.cwd, '');
    assert.equal(empty.sourceWindowId, undefined);
  }
});

test('opening a launched pane uses the exact socket and ID, including its real shell PID', async (t) => {
  const pane = { id: 5, pid: 4321, cwd: '/projects', title: 'shell' };
  const other = { ...instance, socket: '/tmp/other', os_windows: [
    { tabs: [{ title: 'Other', windows: [{ id: 5, pid: 99, is_focused: true }] }] },
  ] };
  const updated = { ...instance, os_windows: [
    ...instance.os_windows,
    { tabs: [{ title: 'Work', windows: [{ id: 6, is_active: true }, pane] }] },
  ] };
  const config = { url: 'http://localhost:8787', token: 'test' };
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, config.url + '/api/sessions?preview=false');
    return Response.json({ instances: [other, updated] });
  });
  const { instances } = await fetchSessions(config, { preview: false });
  assert.deepEqual(findLaunchedWindow(instances, instance.socket, pane.id), {
    socket: instance.socket, instanceName: instance.name, tabTitle: 'Work', window: pane,
  });
});

test('a missing launched pane never falls back to the active pane or a different socket', () => {
  assert.equal(findLaunchedWindow([instance], instance.socket, 5), null);
  assert.equal(findLaunchedWindow([instance], '/tmp/missing', 4), null);
});
