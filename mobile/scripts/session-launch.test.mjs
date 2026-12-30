import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchSessions, launchWindow } from '../src/lib/api.ts';
import {
  buildDirectoryCrumbs,
  filterDirectories,
  initialBrowsePath,
  shouldFallbackBrowsePath,
} from '../src/lib/directoryPicker.ts';
import {
  filterLaunchCommandHistory,
  findLaunchedWindow,
  getLaunchTarget,
  LAUNCH_MODES,
  MAX_LAUNCH_COMMAND_HISTORY,
  normalizeLaunchCommandHistory,
  pushLaunchCommandHistory,
  removeLaunchCommandHistory,
} from '../src/lib/sessionLaunch.ts';

const selected = {
  tabs: [
    { windows: [{ id: 1, is_active: true, cwd: '/other/tab' }] },
    { is_active: true, windows: [
      { id: 2, pid: 102, cwd: '/other/pane' },
      { id: 3, pid: 103, is_active: true, cwd: '/projects/kitty mobile' },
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
  assert.equal(target.sourceWindowPid, 103);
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

test('directory picker builds home-relative breadcrumbs and filters subfolders cleanly', () => {
  const { cwd } = getLaunchTarget(instance, selected);
  assert.equal(initialBrowsePath(cwd, cwd), '/projects/kitty mobile');
  assert.equal(initialBrowsePath('', cwd), '/projects/kitty mobile');
  assert.equal(initialBrowsePath('/manual', cwd), '/manual');
  assert.equal(initialBrowsePath('~', cwd), '~');
  assert.equal(initialBrowsePath('', ''), '~');
  assert.deepEqual(buildDirectoryCrumbs('/home/stone', '/home/stone'), [
    { label: '~', path: '/home/stone' },
  ]);
  assert.deepEqual(buildDirectoryCrumbs('/home/stone/Gnome/kitty-mobile', '/home/stone'), [
    { label: '~', path: '/home/stone' },
    { label: 'Gnome', path: '/home/stone/Gnome' },
    { label: 'kitty-mobile', path: '/home/stone/Gnome/kitty-mobile' },
  ]);
  assert.deepEqual(buildDirectoryCrumbs('/home/stone2/work', '/home/stone'), [
    { label: 'home', path: '/home' },
    { label: 'stone2', path: '/home/stone2' },
    { label: 'work', path: '/home/stone2/work' },
  ]);
  assert.deepEqual(buildDirectoryCrumbs('/tmp/work/', '/home/stone'), [
    { label: 'tmp', path: '/tmp' },
    { label: 'work', path: '/tmp/work' },
  ]);

  const entries = [
    { name: '.git', path: '/home/stone/.git', is_dir: true, size: 0, modified: 0 },
    { name: 'Gnome', path: '/home/stone/Gnome', is_dir: true, size: 0, modified: 0 },
    { name: 'Projects', path: '/home/stone/Projects', is_dir: true, size: 0, modified: 0 },
    { name: 'README.md', path: '/home/stone/README.md', is_dir: false, kind: 'markdown', size: 12, modified: 0 },
  ];
  assert.deepEqual(
    filterDirectories(entries).map((e) => e.name),
    ['Gnome', 'Projects'],
  );
  assert.deepEqual(
    filterDirectories(entries, { showHidden: true }).map((e) => e.name),
    ['.git', 'Gnome', 'Projects'],
  );
  assert.deepEqual(
    filterDirectories(entries, { query: 'proj' }).map((e) => e.name),
    ['Projects'],
  );

  assert.equal(shouldFallbackBrowsePath('~', new Error('unavailable'), '/work/app'), '/work/app');
  assert.equal(shouldFallbackBrowsePath('~', new Error('disabled'), '/work/app'), null);
  assert.equal(shouldFallbackBrowsePath('/work', new Error('unavailable'), '/work/app'), null);
  assert.equal(shouldFallbackBrowsePath('~', new Error('unavailable'), ''), null);
});

test('launch command history deduplicates, orders MRU, filters, removes, and caps cleanly', () => {
  assert.deepEqual(
    normalizeLaunchCommandHistory([' claude ', '', 'codex', 'claude', 42, 'agy']),
    ['claude', 'codex', 'agy'],
  );

  let history = pushLaunchCommandHistory([], 'claude');
  history = pushLaunchCommandHistory(history, 'codex --full-auto');
  history = pushLaunchCommandHistory(history, '  ');
  history = pushLaunchCommandHistory(history, 'claude');
  assert.deepEqual(history, ['claude', 'codex --full-auto']);

  history = pushLaunchCommandHistory(history, 'run claude-code');
  assert.deepEqual(filterLaunchCommandHistory(history, ''), [
    'run claude-code',
    'claude',
    'codex --full-auto',
  ]);
  assert.deepEqual(filterLaunchCommandHistory(history, 'clau'), [
    'claude',
    'run claude-code',
  ]);

  assert.deepEqual(removeLaunchCommandHistory(history, 'claude'), [
    'run claude-code',
    'codex --full-auto',
  ]);

  let capped = [];
  for (let i = 0; i < MAX_LAUNCH_COMMAND_HISTORY + 5; i++) {
    capped = pushLaunchCommandHistory(capped, `cmd-${i}`);
  }
  assert.equal(capped.length, MAX_LAUNCH_COMMAND_HISTORY);
  assert.equal(capped[0], `cmd-${MAX_LAUNCH_COMMAND_HISTORY + 4}`);
});
