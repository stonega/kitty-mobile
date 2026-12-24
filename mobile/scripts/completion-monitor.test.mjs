import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectCompletedWindows,
  getWindowTrackingKey,
  isWindowRunning,
} from '../src/lib/completionMonitor.ts';

function makeInstances(windows) {
  return [
    {
      socket: '/tmp/kitty-1',
      name: 'main',
      os_windows: [
        {
          id: 1,
          is_focused: true,
          is_active: true,
          tabs: [
            {
              id: 10,
              title: 'Dev',
              is_focused: true,
              is_active: true,
              windows,
            },
          ],
        },
      ],
    },
  ];
}

test('first snapshot establishes baseline without emitting completion alerts', () => {
  const initial = makeInstances([
    { id: 1, title: 'Agent A', status: 'running' },
    { id: 2, title: 'Shell B', status: 'idle' },
  ]);

  const { nextRunning, completed } = detectCompletedWindows(null, initial, null);
  assert.equal(completed.length, 0);
  assert.equal(nextRunning.get(getWindowTrackingKey('/tmp/kitty-1', 1)), true);
  assert.equal(nextRunning.get(getWindowTrackingKey('/tmp/kitty-1', 2)), false);
});

test('detects background window completion while viewing another terminal', () => {
  const step1 = detectCompletedWindows(
    null,
    makeInstances([
      { id: 1, title: 'Agent A', status: 'running' },
      { id: 2, title: 'Agent B', status: 'idle' },
    ]),
    getWindowTrackingKey('/tmp/kitty-1', 2)
  );

  const step2 = detectCompletedWindows(
    step1.nextRunning,
    makeInstances([
      { id: 1, title: 'Agent A', status: 'idle' },
      { id: 2, title: 'Agent B', status: 'idle' },
    ]),
    getWindowTrackingKey('/tmp/kitty-1', 2)
  );

  assert.equal(step2.completed.length, 1);
  assert.equal(step2.completed[0].title, 'Agent A');
  assert.equal(step2.completed[0].selected.window.id, 1);
  assert.equal(step2.completed[0].selected.socket, '/tmp/kitty-1');
});

test('skips global alert for the currently viewed terminal but keeps tracking its running state', () => {
  const activeKey = getWindowTrackingKey('/tmp/kitty-1', 1);

  const step1 = detectCompletedWindows(
    null,
    makeInstances([{ id: 1, title: 'Agent A', program_status: [{ app: 'codex', state: 'thinking' }] }]),
    activeKey
  );
  assert.equal(step1.nextRunning.get(activeKey), true);

  // Completes while user is still viewing window 1 -> no duplicate global banner
  const step2 = detectCompletedWindows(
    step1.nextRunning,
    makeInstances([{ id: 1, title: 'Agent A', status: 'idle' }]),
    activeKey
  );
  assert.equal(step2.completed.length, 0);
  assert.equal(step2.nextRunning.get(activeKey), false);

  // Starts running again while viewing window 1, then user navigates away before it finishes
  const step3 = detectCompletedWindows(
    step2.nextRunning,
    makeInstances([{ id: 1, title: 'Agent A', status: 'running' }]),
    activeKey
  );
  const step4 = detectCompletedWindows(
    step3.nextRunning,
    makeInstances([{ id: 1, title: 'Agent A', status: 'idle' }]),
    null
  );
  assert.equal(step4.completed.length, 1);
  assert.equal(step4.completed[0].key, activeKey);
});

test('recognizes running states from both status and program_status', () => {
  assert.equal(isWindowRunning({ id: 1, status: 'running' }), true);
  assert.equal(isWindowRunning({ id: 1, program_status: [{ state: 'busy' }] }), true);
  assert.equal(isWindowRunning({ id: 1, program_status: [{ state: 'Working' }] }), true);
  assert.equal(isWindowRunning({ id: 1, program_status: [{ state: 'thinking' }] }), true);
  assert.equal(
    isWindowRunning({
      id: 1,
      status: 'idle',
      program_status: [{ app: 'shell', state: 'idle' }, { app: 'codex', state: 'thinking' }],
    }),
    true
  );
  assert.equal(
    isWindowRunning({ id: 1, status: 'idle', at_prompt: false, program_status: [{ state: 'idle' }] }),
    false
  );
});
