import assert from 'node:assert/strict';
import test from 'node:test';
import { launchWindow } from '../src/lib/api.ts';
import { getLaunchTarget } from '../src/lib/sessionLaunch.ts';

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
