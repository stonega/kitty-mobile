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
  assert.equal(inferBackendType({ socket: 'custom:1', backend: 'Ghostty' }), 'ghostty');

  assert.equal(getBackendLabel('kitty'), 'Kitty');
  assert.equal(getBackendLabel('tmux'), 'tmux / Ghostty');
  assert.equal(getBackendLabel({ socket: 'tmux:/tmp/tmux-501/default' }), 'tmux / Ghostty');
  assert.equal(getBackendLabel('ghostty'), 'Ghostty');

  assert.equal(getBackendShortBadge('kitty'), 'KITTY');
  assert.equal(getBackendShortBadge('tmux'), 'TMUX');
  assert.equal(isNonKittyBackend({ socket: '/tmp/kitty-1' }), false);
  assert.equal(isNonKittyBackend({ socket: 'tmux:default' }), true);

  assert.equal(shouldShowBackendBadge([{ socket: '/tmp/kitty-1', backend: 'kitty' }]), false);
  assert.equal(shouldShowBackendBadge([{ socket: 'tmux:/tmp/tmux-501/default', backend: 'tmux' }]), true);
  assert.equal(
    shouldShowBackendBadge([
      { socket: '/tmp/kitty-1', backend: 'kitty' },
      { socket: 'tmux:/tmp/tmux-501/default', backend: 'tmux' },
    ]),
    true,
  );
});

test('formatInstanceDisplayName formats tmux socket keys cleanly while preserving Kitty names', () => {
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
  assert.equal(formatInstanceDisplayName('/tmp/kitty-1234', 'kitty', 'kitty-1234'), 'kitty-1234');
  assert.equal(formatInstanceDisplayName('/tmp/kitty-1234'), 'kitty-1234');
});

test('buildWindowWsUrl URL-encodes tmux socket keys and gates graphics=1 cleanly', () => {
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
