import assert from 'node:assert/strict';
import test from 'node:test';
import { buildWindowWsUrl } from '../src/lib/api.ts';
import {
  formatInstanceDisplayName,
  FULL_BACKEND_CAPABILITIES,
  getBackendLabel,
  getBackendShortBadge,
  getInstanceCapabilities,
  inferBackendType,
  isNonKittyBackend,
  shouldShowBackendBadge,
} from '../src/lib/backendCapabilities.ts';
import { getWindowTrackingKey } from '../src/lib/completionMonitor.ts';
import { draftKey } from '../src/lib/promptDrafts.ts';
import {
  findLaunchedWindow,
  getAvailableLaunchModes,
  getLaunchTarget,
} from '../src/lib/sessionLaunch.ts';
import { flattenSessionWindows } from '../src/lib/siblingSwitch.ts';

test('getInstanceCapabilities defaults to full Kitty capabilities when omitted (older bridge compatibility)', () => {
  assert.deepEqual(getInstanceCapabilities(undefined), FULL_BACKEND_CAPABILITIES);
  assert.deepEqual(getInstanceCapabilities(null), FULL_BACKEND_CAPABILITIES);
  assert.deepEqual(
    getInstanceCapabilities({ socket: '/tmp/kitty-1234' }),
    FULL_BACKEND_CAPABILITIES,
  );
  assert.deepEqual(
    getInstanceCapabilities({
      socket: 'tmux:/tmp/tmux-501/default',
      backend: 'tmux',
      capabilities: {
        ansi_capture: true,
        scrollback: true,
        colors: false,
        graphics: false,
        scroll: true,
        tabs: true,
        splits: true,
        window_title: true,
      },
    }),
    {
      ansi_capture: true,
      scrollback: true,
      colors: false,
      graphics: false,
      scroll: true,
      tabs: true,
      splits: true,
      window_title: true,
    },
  );
});

test('backend inference, labels, badges, and multi-backend visibility work cleanly', () => {
  assert.equal(inferBackendType({ socket: '/tmp/kitty-123' }), 'kitty');
  assert.equal(inferBackendType({ socket: 'tmux:/tmp/tmux-501/default' }), 'tmux');
  assert.equal(inferBackendType({ socket: 'ghostty:local' }), 'ghostty');
  assert.equal(inferBackendType({ socket: 'ghostty:work' }), 'ghostty');
  assert.equal(inferBackendType({ socket: 'custom:1', backend: 'Ghostty' }), 'ghostty');

  assert.equal(getBackendLabel('kitty'), 'Kitty');
  assert.equal(getBackendLabel('tmux'), 'tmux');
  assert.equal(getBackendLabel({ socket: 'tmux:/tmp/tmux-501/default' }), 'tmux');
  assert.equal(getBackendLabel('ghostty'), 'Ghostty');
  assert.equal(getBackendLabel({ socket: 'ghostty:local' }), 'Ghostty');

  assert.equal(getBackendShortBadge('kitty'), 'KITTY');
  assert.equal(getBackendShortBadge('tmux'), 'TMUX');
  assert.equal(getBackendShortBadge('ghostty'), 'GHOSTTY');
  assert.equal(getBackendShortBadge({ socket: 'ghostty:local' }), 'GHOSTTY');
  assert.equal(isNonKittyBackend({ socket: '/tmp/kitty-1' }), false);
  assert.equal(isNonKittyBackend({ socket: 'tmux:default' }), true);
  assert.equal(isNonKittyBackend({ socket: 'ghostty:local' }), true);

  assert.equal(shouldShowBackendBadge([{ socket: '/tmp/kitty-1', backend: 'kitty' }]), false);
  assert.equal(shouldShowBackendBadge([{ socket: 'tmux:/tmp/tmux-501/default', backend: 'tmux' }]), true);
  assert.equal(shouldShowBackendBadge([{ socket: 'ghostty:local', backend: 'ghostty' }]), true);
  assert.equal(shouldShowBackendBadge([{ socket: 'ghostty:local' }]), true);
  assert.equal(
    shouldShowBackendBadge([
      { socket: '/tmp/kitty-1', backend: 'kitty' },
      { socket: 'tmux:/tmp/tmux-501/default', backend: 'tmux' },
    ]),
    true,
  );
  assert.equal(
    shouldShowBackendBadge([
      { socket: '/tmp/kitty-1', backend: 'kitty' },
      { socket: 'ghostty:local', backend: 'ghostty' },
    ]),
    true,
  );
});

test('formatInstanceDisplayName formats tmux and ghostty socket keys cleanly while preserving Kitty names', () => {
  assert.equal(
    formatInstanceDisplayName('tmux:/tmp/tmux-501/default', 'tmux'),
    'tmux · default',
  );
  assert.equal(
    formatInstanceDisplayName('tmux:/private/tmp/tmux-501/dev-work', 'tmux', 'tmux:/private/tmp/tmux-501/dev-work'),
    'tmux · dev-work',
  );
  assert.equal(formatInstanceDisplayName('tmux:default', 'tmux'), 'tmux · default');
  assert.equal(formatInstanceDisplayName('tmux:/tmp/tmux-501/default', 'tmux', 'work'), 'tmux · work');
  assert.equal(formatInstanceDisplayName('tmux:', 'tmux'), 'tmux');

  assert.equal(formatInstanceDisplayName('ghostty:local', 'ghostty'), 'Ghostty');
  assert.equal(formatInstanceDisplayName('ghostty:local'), 'Ghostty');
  assert.equal(formatInstanceDisplayName('ghostty:local', 'ghostty', 'ghostty:local'), 'Ghostty');
  assert.equal(formatInstanceDisplayName('ghostty:local', 'ghostty', 'Ghostty'), 'Ghostty');
  assert.equal(formatInstanceDisplayName('ghostty:local', 'ghostty', 'local'), 'Ghostty');
  assert.equal(formatInstanceDisplayName('ghostty:work', 'ghostty'), 'Ghostty · work');
  assert.equal(formatInstanceDisplayName('ghostty:work', 'ghostty', 'ghostty:work'), 'Ghostty · work');
  assert.equal(formatInstanceDisplayName('ghostty:local', 'ghostty', 'work'), 'Ghostty · work');
  assert.equal(formatInstanceDisplayName('ghostty:local', 'ghostty', 'Ghostty · work'), 'Ghostty · work');
  assert.equal(formatInstanceDisplayName('ghostty:', 'ghostty'), 'Ghostty');
  assert.equal(formatInstanceDisplayName('ghostty:/tmp/ghostty/dev', 'ghostty'), 'Ghostty · dev');

  assert.equal(formatInstanceDisplayName('/tmp/kitty-1234', 'kitty', 'kitty-1234'), 'kitty-1234');
  assert.equal(formatInstanceDisplayName('/tmp/kitty-1234'), 'kitty-1234');
});

test('buildWindowWsUrl URL-encodes tmux and ghostty socket keys and gates graphics=1 cleanly', () => {
  const cfg = { url: 'https://bridge.example.com', token: 'secret' };
  const tmuxSocket = 'tmux:/tmp/tmux-501/default';

  const withoutGraphics = buildWindowWsUrl(cfg, tmuxSocket, 2, { graphics: false });
  const parsedNoGfx = new URL(withoutGraphics);
  assert.equal(parsedNoGfx.protocol, 'wss:');
  assert.equal(parsedNoGfx.pathname, '/ws/window');
  assert.equal(parsedNoGfx.searchParams.get('socket'), tmuxSocket);
  assert.equal(parsedNoGfx.searchParams.get('id'), '2');
  assert.equal(parsedNoGfx.searchParams.get('token'), 'secret');
  assert.equal(parsedNoGfx.searchParams.get('graphics'), null);

  const ghosttySocket = 'ghostty:local';
  const ghosttyUrl = buildWindowWsUrl(cfg, ghosttySocket, 5, { graphics: false });
  assert.ok(ghosttyUrl.includes('socket=ghostty%3Alocal'));
  const parsedGhostty = new URL(ghosttyUrl);
  assert.equal(parsedGhostty.protocol, 'wss:');
  assert.equal(parsedGhostty.pathname, '/ws/window');
  assert.equal(parsedGhostty.searchParams.get('socket'), ghosttySocket);
  assert.equal(parsedGhostty.searchParams.get('id'), '5');
  assert.equal(parsedGhostty.searchParams.get('token'), 'secret');
  assert.equal(parsedGhostty.searchParams.get('graphics'), null);

  const defaultUrl = buildWindowWsUrl(cfg, '/tmp/kitty-1', 1);
  const parsedDefault = new URL(defaultUrl);
  assert.equal(parsedDefault.searchParams.get('graphics'), '1');
  assert.equal(parsedDefault.searchParams.get('socket'), '/tmp/kitty-1');
});

test('getAvailableLaunchModes filters tabs and splits according to backend capabilities', () => {
  assert.deepEqual(
    getAvailableLaunchModes(undefined).map((m) => m.id),
    ['tab', 'window', 'hsplit', 'vsplit'],
  );
  assert.deepEqual(
    getAvailableLaunchModes({ tabs: false, splits: true }).map((m) => m.id),
    ['window', 'hsplit', 'vsplit'],
  );
  assert.deepEqual(
    getAvailableLaunchModes({ tabs: true, splits: false }).map((m) => m.id),
    ['tab', 'window'],
  );
  assert.deepEqual(
    getAvailableLaunchModes({ tabs: false, splits: false }).map((m) => m.id),
    ['window'],
  );
});

test('tmux sessions flow safely through flattenSessionWindows, findLaunchedWindow, getLaunchTarget, draftKey, and tracking keys', () => {
  const tmuxCaps = {
    ansi_capture: true,
    scrollback: true,
    colors: false,
    graphics: false,
    scroll: true,
    tabs: true,
    splits: true,
    window_title: true,
  };
  const pane = {
    id: 1,
    pid: 9001,
    title: 'zsh',
    cwd: '/Users/dev/project',
    columns: 120,
    lines: 40,
    cmdline: ['zsh'],
    foreground_processes: [],
    is_active: true,
    is_focused: true,
    is_self: false,
    at_prompt: false,
    in_alternate_screen: false,
    needs_attention: false,
    has_activity_since_last_focus: false,
    last_reported_cmdline: '',
    session_name: 'main',
  };
  const tmuxInst = {
    socket: 'tmux:/tmp/tmux-501/default',
    name: 'tmux:/tmp/tmux-501/default',
    backend: 'tmux',
    capabilities: tmuxCaps,
    os_windows: [
      {
        id: 1,
        is_active: true,
        is_focused: true,
        tabs: [
          {
            id: 1,
            title: 'dev',
            is_active: true,
            is_focused: true,
            layout: 'main-vertical',
            windows: [pane],
          },
        ],
      },
    ],
  };

  const flattened = flattenSessionWindows([tmuxInst]);
  assert.equal(flattened.length, 1);
  assert.equal(flattened[0].socket, 'tmux:/tmp/tmux-501/default');
  assert.equal(flattened[0].instanceName, 'tmux · default');
  assert.equal(flattened[0].backend, 'tmux');
  assert.deepEqual(flattened[0].capabilities, tmuxCaps);

  const launched = findLaunchedWindow([tmuxInst], 'tmux:/tmp/tmux-501/default', 1);
  assert.ok(launched);
  assert.equal(launched.instanceName, 'tmux · default');
  assert.equal(launched.backend, 'tmux');
  assert.deepEqual(launched.capabilities, tmuxCaps);

  const target = getLaunchTarget(tmuxInst);
  assert.equal(target.socket, 'tmux:/tmp/tmux-501/default');
  assert.equal(target.name, 'tmux · default');
  assert.deepEqual(target.capabilities, tmuxCaps);

  assert.equal(
    getWindowTrackingKey(tmuxInst.socket, pane.id),
    'tmux:/tmp/tmux-501/default::1',
  );
  assert.equal(
    draftKey('prof-1', tmuxInst.socket, pane),
    '"prof-1":["tmux:/tmp/tmux-501/default",1,9001]',
  );
});

test('ghostty sessions flow safely through flattenSessionWindows, findLaunchedWindow, getLaunchTarget, draftKey, and tracking keys', () => {
  const ghosttyCaps = {
    ansi_capture: true,
    scrollback: true,
    colors: false,
    graphics: false,
    scroll: true,
    tabs: true,
    splits: true,
    window_title: true,
  };
  const pane = {
    id: 7,
    pid: 4242,
    title: 'zsh',
    cwd: '/Users/dev/ghostty-app',
    columns: 120,
    lines: 40,
    cmdline: ['zsh'],
    foreground_processes: [],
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
  const ghosttyInst = {
    socket: 'ghostty:local',
    name: 'ghostty:local',
    backend: 'ghostty',
    capabilities: ghosttyCaps,
    os_windows: [
      {
        id: 1,
        is_active: true,
        is_focused: true,
        tabs: [
          {
            id: 1,
            title: 'main',
            is_active: true,
            is_focused: true,
            layout: 'splits',
            windows: [pane],
          },
        ],
      },
    ],
  };

  const flattened = flattenSessionWindows([ghosttyInst]);
  assert.equal(flattened.length, 1);
  assert.equal(flattened[0].socket, 'ghostty:local');
  assert.equal(flattened[0].instanceName, 'Ghostty');
  assert.equal(flattened[0].backend, 'ghostty');
  assert.deepEqual(flattened[0].capabilities, ghosttyCaps);

  const launched = findLaunchedWindow([ghosttyInst], 'ghostty:local', 7);
  assert.ok(launched);
  assert.equal(launched.instanceName, 'Ghostty');
  assert.equal(launched.backend, 'ghostty');
  assert.deepEqual(launched.capabilities, ghosttyCaps);

  const target = getLaunchTarget(ghosttyInst);
  assert.equal(target.socket, 'ghostty:local');
  assert.equal(target.name, 'Ghostty');
  assert.deepEqual(target.capabilities, ghosttyCaps);

  assert.equal(
    getWindowTrackingKey(ghosttyInst.socket, pane.id),
    'ghostty:local::7',
  );
  assert.equal(
    draftKey('prof-1', ghosttyInst.socket, pane),
    '"prof-1":["ghostty:local",7,4242]',
  );
});
