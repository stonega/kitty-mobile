import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_SIBLING_TTL_MS,
  flattenSessionWindows,
  resolveSwipeSwitch,
  shouldRefreshSiblings,
} from '../src/lib/siblingSwitch.ts';

function makeWindow(id, title = `Win ${id}`) {
  return {
    id,
    title,
    cwd: '/repo',
    columns: 120,
    lines: 40,
    pid: 1000 + id,
    cmdline: ['zsh'],
    foreground_processes: [{ cmdline: ['zsh'], cwd: '/repo', pid: 1000 + id }],
    is_active: true,
    is_focused: true,
    is_self: false,
    at_prompt: true,
    in_alternate_screen: false,
    needs_attention: false,
    has_activity_since_last_focus: false,
    last_reported_cmdline: '',
    session_name: '',
  };
}

function makeSelected(socket, id, title = `Win ${id}`) {
  return {
    socket,
    instanceName: socket,
    tabTitle: `Tab ${id}`,
    window: makeWindow(id, title),
  };
}

test('flattenSessionWindows preserves instance, OS-window, tab, and window order across sockets', () => {
  const instances = [
    {
      socket: 'unix:/tmp/kitty-1',
      name: 'Workstation',
      os_windows: [
        {
          id: 1,
          is_active: true,
          is_focused: true,
          tabs: [
            {
              id: 10,
              title: 'Backend',
              is_active: true,
              is_focused: true,
              layout: 'splits',
              windows: [makeWindow(101, 'api'), makeWindow(102, 'db')],
            },
            {
              id: 11,
              title: '',
              is_active: false,
              is_focused: false,
              layout: 'fat',
              windows: [makeWindow(103, 'logs')],
            },
          ],
        },
        {
          id: 2,
          is_active: false,
          is_focused: false,
          tabs: [
            {
              id: 12,
              title: 'Mobile',
              is_active: true,
              is_focused: false,
              layout: 'stack',
              windows: [makeWindow(104, 'expo')],
            },
          ],
        },
      ],
    },
    {
      socket: 'unix:/tmp/kitty-2',
      name: '',
      os_windows: [
        {
          id: 3,
          is_active: true,
          is_focused: false,
          tabs: [
            {
              id: 20,
              title: 'Ops',
              is_active: true,
              is_focused: false,
              layout: 'tall',
              windows: [makeWindow(201, 'htop')],
            },
          ],
        },
      ],
    },
  ];

  const flat = flattenSessionWindows(instances);
  assert.deepEqual(
    flat.map((item) => [item.socket, item.instanceName, item.tabTitle, item.window.id]),
    [
      ['unix:/tmp/kitty-1', 'Workstation', 'Backend', 101],
      ['unix:/tmp/kitty-1', 'Workstation', 'Backend', 102],
      ['unix:/tmp/kitty-1', 'Workstation', 'Tab #11', 103],
      ['unix:/tmp/kitty-1', 'Workstation', 'Mobile', 104],
      ['unix:/tmp/kitty-2', 'unix:/tmp/kitty-2', 'Ops', 201],
    ],
  );
  assert.deepEqual(flattenSessionWindows([]), []);
  assert.deepEqual(flattenSessionWindows(null), []);
});

test('shouldRefreshSiblings bypasses 15s cooldown when list < 2 or newly opened active window is missing', () => {
  const w1 = makeSelected('sock-a', 1);
  const w2 = makeSelected('sock-a', 2);
  const now = 100_000;
  const freshFetch = now - 2_000; // well within default 15s TTL

  // Single-window list must refresh immediately so newly opened 2nd window becomes swipeable.
  assert.equal(shouldRefreshSiblings([w1], { socket: 'sock-a', windowId: 1 }, freshFetch, now), true);
  assert.equal(shouldRefreshSiblings([], { socket: 'sock-a', windowId: 1 }, freshFetch, now), true);

  // Active window missing from list (e.g. just opened tab C via +) must refresh immediately (< 15s).
  assert.equal(
    shouldRefreshSiblings([w1, w2], { socket: 'sock-a', windowId: 3 }, freshFetch, now),
    true,
  );
  assert.equal(
    shouldRefreshSiblings([w1, w2], { socket: 'sock-b', windowId: 1 }, freshFetch, now),
    true,
  );

  // Active window present in >=2 list within TTL -> no refresh needed.
  assert.equal(
    shouldRefreshSiblings([w1, w2], { socket: 'sock-a', windowId: 2 }, freshFetch, now),
    false,
  );

  // Expired TTL (>= 15s) -> refresh needed.
  assert.equal(
    shouldRefreshSiblings(
      [w1, w2],
      { socket: 'sock-a', windowId: 2 },
      now - DEFAULT_SIBLING_TTL_MS,
      now,
    ),
    true,
  );

  // Custom TTL honored.
  assert.equal(
    shouldRefreshSiblings([w1, w2], { socket: 'sock-a', windowId: 2 }, now - 4_000, now, 5_000),
    false,
  );
  assert.equal(
    shouldRefreshSiblings([w1, w2], { socket: 'sock-a', windowId: 2 }, now - 5_000, now, 5_000),
    true,
  );
});

test('resolveSwipeSwitch handles drags, post-grant dx===0 fast flicks, boundaries, and missing active window', () => {
  const w1 = makeSelected('sock-a', 1, 'First');
  const w2 = makeSelected('sock-a', 2, 'Second');
  const w3 = makeSelected('sock-a', 3, 'Third');
  const list = [w1, w2, w3];

  // Normal left drag (|dx| >= 52) -> next (direction +1)
  const dragNext = resolveSwipeSwitch(list, { socket: 'sock-a', windowId: 2 }, { dx: -60, vx: -0.1 });
  assert.equal(dragNext?.nextWindow.window.id, 3);
  assert.equal(dragNext?.direction, 1);

  // Normal right drag (|dx| >= 52) -> prev (direction -1)
  const dragPrev = resolveSwipeSwitch(list, { socket: 'sock-a', windowId: 2 }, { dx: 52, vx: 0.1 });
  assert.equal(dragPrev?.nextWindow.window.id, 1);
  assert.equal(dragPrev?.direction, -1);

  // Below both distance and velocity thresholds -> no switch
  assert.equal(
    resolveSwipeSwitch(list, { socket: 'sock-a', windowId: 2 }, { dx: -40, vx: -0.3 }),
    null,
  );

  // Fast left flick where RN PanResponder reset dx === 0 on grant and preserved negative vx:
  // MUST resolve next (idx + 1), NOT prev/null!
  const flickLeftFromFirst = resolveSwipeSwitch(
    list,
    { socket: 'sock-a', windowId: 1 },
    { dx: 0, vx: -0.8 },
  );
  assert.equal(flickLeftFromFirst?.nextWindow.window.id, 2);
  assert.equal(flickLeftFromFirst?.direction, 1);

  const flickLeftThreshold = resolveSwipeSwitch(
    list,
    { socket: 'sock-a', windowId: 2 },
    { dx: 0, vx: -0.45 },
  );
  assert.equal(flickLeftThreshold?.nextWindow.window.id, 3);
  assert.equal(flickLeftThreshold?.direction, 1);

  // Fast right flick where dx === 0 and vx >= 0.45 -> prev (direction -1)
  const flickRight = resolveSwipeSwitch(
    list,
    { socket: 'sock-a', windowId: 3 },
    { dx: 0, vx: 0.65 },
  );
  assert.equal(flickRight?.nextWindow.window.id, 2);
  assert.equal(flickRight?.direction, -1);

  // Velocity-triggered flick with tiny opposite-sign dx jitter must follow vx, not dx
  const flickJitterLeft = resolveSwipeSwitch(
    list,
    { socket: 'sock-a', windowId: 1 },
    { dx: 2, vx: -0.8 },
  );
  assert.equal(flickJitterLeft?.nextWindow.window.id, 2);
  assert.equal(flickJitterLeft?.direction, 1);

  const flickJitterRight = resolveSwipeSwitch(
    list,
    { socket: 'sock-a', windowId: 3 },
    { dx: -3, vx: 0.75 },
  );
  assert.equal(flickJitterRight?.nextWindow.window.id, 2);
  assert.equal(flickJitterRight?.direction, -1);

  // Boundary edges -> null
  assert.equal(
    resolveSwipeSwitch(list, { socket: 'sock-a', windowId: 1 }, { dx: 80, vx: 0.9 }),
    null,
  );
  assert.equal(
    resolveSwipeSwitch(list, { socket: 'sock-a', windowId: 3 }, { dx: -80, vx: -0.9 }),
    null,
  );

  // Active window missing or < 2 windows -> null
  assert.equal(
    resolveSwipeSwitch(list, { socket: 'sock-a', windowId: 99 }, { dx: -80, vx: -0.9 }),
    null,
  );
  assert.equal(
    resolveSwipeSwitch([w1], { socket: 'sock-a', windowId: 1 }, { dx: -80, vx: -0.9 }),
    null,
  );
});
