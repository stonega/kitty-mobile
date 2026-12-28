import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectTerminalAgent,
  isDetectedAiAgent,
  SLASH_AGENT_LABELS,
  SLASH_AGENT_ORDER,
} from '../src/lib/agentDetect.ts';
import {
  cloneDefaultShortcuts,
  composeKeySpec,
  createCustomShortcut,
  DEFAULT_SHORTCUTS,
  formatKeySpecLabel,
  moveShortcutToGroup,
  normalizeShortcuts,
  reorderWithinGroup,
  splitKeySpec,
} from '../src/lib/shortcuts.ts';
import {
  AGENT_SLASH_COMMANDS,
  BUILTIN_SLASH_COMMANDS,
  filterSlashCommands,
  getSlashCommandsForAgent,
  mergeSlashCommands,
  normalizeCustomSlashCommands,
  normalizeSlashCommandInput,
} from '../src/lib/slashCommands.ts';

test('default shortcuts include the numpad special category and survive normalization', () => {
  const numpad = DEFAULT_SHORTCUTS.find((item) => item.type === 'numpad');
  assert.ok(numpad);
  assert.equal(numpad.group, 'primary');
  assert.equal(numpad.enabled, true);

  const esc = DEFAULT_SHORTCUTS.find((item) => item.id === 'builtin-esc');
  const ctrlC = DEFAULT_SHORTCUTS.find((item) => item.id === 'builtin-ctrl-c');
  assert.ok(esc);
  assert.ok(ctrlC);
  assert.equal(esc.accent, 'danger');
  assert.equal(esc.accent, ctrlC.accent);

  assert.deepEqual(normalizeShortcuts(null), cloneDefaultShortcuts());
  assert.deepEqual(normalizeShortcuts([]), cloneDefaultShortcuts());

  const normalized = normalizeShortcuts([
    { id: 'n1', label: 'Num', type: 'numpad', group: 'primary', enabled: true },
    { id: 'k1', label: '', type: 'key', keySpec: 'ctrl+shift+k', group: 'extra', enabled: false },
    { id: 't1', label: 'Status', type: 'text', text: 'git status', submit: true, group: 'primary' },
    { id: 'bad', label: 'Broken', type: 'key', keySpec: '   ', group: 'primary' },
    { id: 'n1', label: 'Duplicate', type: 'numpad', group: 'primary' },
  ]);
  assert.equal(normalized.length, 3);
  assert.equal(normalized[0].type, 'numpad');
  assert.equal(normalized[1].label, 'Ctrl+Shift+K');
  assert.equal(normalized[1].enabled, false);
  assert.equal(normalized[2].submit, true);
});

test('reordering within a group only permutes that group and leaves other groups untouched', () => {
  const items = [
    { id: 'p1', label: 'A', type: 'key', keySpec: 'a', group: 'primary', enabled: true },
    { id: 'p2', label: 'B', type: 'key', keySpec: 'b', group: 'primary', enabled: true },
    { id: 'p3', label: 'C', type: 'key', keySpec: 'c', group: 'primary', enabled: true },
    { id: 'e1', label: 'X', type: 'key', keySpec: 'x', group: 'extra', enabled: true },
    { id: 'e2', label: 'Y', type: 'key', keySpec: 'y', group: 'extra', enabled: true },
  ];

  const movedPrimary = reorderWithinGroup(items, 'primary', 0, 2);
  assert.deepEqual(
    movedPrimary.map((i) => i.id),
    ['p2', 'p3', 'p1', 'e1', 'e2']
  );

  const movedExtra = reorderWithinGroup(movedPrimary, 'extra', 1, 0);
  assert.deepEqual(
    movedExtra.map((i) => i.id),
    ['p2', 'p3', 'p1', 'e2', 'e1']
  );

  const swapped = moveShortcutToGroup(movedExtra, 'p2', 'extra');
  assert.deepEqual(
    swapped.filter((i) => i.group === 'primary').map((i) => i.id),
    ['p3', 'p1']
  );
  assert.deepEqual(
    swapped.filter((i) => i.group === 'extra').map((i) => i.id),
    ['e2', 'e1', 'p2']
  );
});

test('key spec helpers compose, split, format, and create custom shortcuts cleanly', () => {
  assert.equal(composeKeySpec(['alt', 'ctrl'], 'W'), 'ctrl+alt+w');
  assert.deepEqual(splitKeySpec('Ctrl + Shift + Up'), {
    modifiers: ['ctrl', 'shift'],
    baseKey: 'up',
  });
  assert.equal(formatKeySpecLabel('ctrl+alt+page_up'), 'Ctrl+Alt+PgUp');

  const keyShortcut = createCustomShortcut({
    label: '',
    type: 'key',
    keySpec: 'ctrl+w',
    group: 'primary',
    accent: 'danger',
  });
  assert.ok(keyShortcut);
  assert.equal(keyShortcut.label, 'Ctrl+W');
  assert.equal(keyShortcut.accent, 'danger');

  const numpadShortcut = createCustomShortcut({
    label: '',
    type: 'numpad',
    group: 'extra',
  });
  assert.ok(numpadShortcut);
  assert.equal(numpadShortcut.label, '123');
  assert.equal(numpadShortcut.type, 'numpad');

  assert.equal(createCustomShortcut({ label: 'Empty', type: 'key', keySpec: '  ', group: 'primary' }), null);
  assert.equal(createCustomShortcut({ label: 'Empty', type: 'text', text: '', group: 'primary' }), null);
});

test('key spec helpers preserve literal + key and avoid duplicate modifiers', () => {
  assert.deepEqual(splitKeySpec('+'), { modifiers: [], baseKey: '+' });
  assert.deepEqual(splitKeySpec('ctrl++'), { modifiers: ['ctrl'], baseKey: '+' });
  assert.deepEqual(splitKeySpec('Ctrl + Shift + +'), { modifiers: ['ctrl', 'shift'], baseKey: '+' });
  assert.equal(composeKeySpec(['ctrl'], '+'), 'ctrl++');
  assert.equal(composeKeySpec([], '+'), '+');
  assert.equal(formatKeySpecLabel('ctrl++'), 'Ctrl++');
  assert.equal(formatKeySpecLabel('+'), '+');
  assert.equal(formatKeySpecLabel('ctrl'), 'Ctrl');

  assert.equal(composeKeySpec(['ctrl'], 'ctrl+k'), 'ctrl+k');
  assert.equal(composeKeySpec(['alt'], 'ctrl+alt+shift+k'), 'ctrl+alt+shift+k');
  assert.equal(composeKeySpec(['ctrl', 'shift'], 'shift+ctrl++'), 'ctrl+shift++');
  assert.equal(composeKeySpec(['ctrl'], 'ctrl'), '');
});

test('detectTerminalAgent follows programStatus -> foregroundProcesses -> cmdline -> title -> generic waterfall', () => {
  // 1. programStatus takes highest priority, including antigravity -> agy
  assert.equal(
    detectTerminalAgent({
      programStatus: [{ app: 'antigravity', id: '1', kind: null, msg: '', progress: null, state: 'idle', title: '' }],
      foregroundProcesses: [{ cmdline: ['bunx', 'mcp-server'], cwd: '/repo', pid: 2 }],
      title: 'Claude Code',
    }),
    'agy',
  );
  assert.equal(
    detectTerminalAgent({
      programStatus: [{ app: 'claude-code', id: '1', kind: null, msg: '', progress: null, state: 'running', title: '' }],
    }),
    'claude',
  );
  assert.equal(
    detectTerminalAgent({
      programStatus: [{ app: 'gemini-cli', id: '1', kind: null, msg: '', progress: null, state: 'idle', title: '' }],
    }),
    'gemini',
  );

  // 2. Scans ALL foregroundProcesses so MCP bunx/node children do not shadow agy
  assert.equal(
    detectTerminalAgent({
      foregroundProcesses: [
        { cmdline: ['bunx', '@modelcontextprotocol/server-filesystem'], cwd: '/repo', pid: 10 },
        { cmdline: ['node', '/tmp/mcp-helper.js'], cwd: '/repo', pid: 11 },
        { cmdline: ['/usr/local/bin/agy', '--resume'], cwd: '/repo', pid: 12 },
      ],
    }),
    'agy',
  );

  // Wrapper executables (node, npx, bunx, python3, uv, env) inspect cmdline[1..2]
  assert.equal(
    detectTerminalAgent({
      foregroundProcesses: [
        { cmdline: ['node', '/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js'], cwd: '/repo', pid: 20 },
      ],
    }),
    'claude',
  );
  assert.equal(
    detectTerminalAgent({
      foregroundProcesses: [
        { cmdline: ['npx', '-y', '@google/gemini-cli'], cwd: '/repo', pid: 21 },
      ],
    }),
    'gemini',
  );
  assert.equal(
    detectTerminalAgent({
      foregroundProcesses: [
        { cmdline: ['python3', '-m', 'aider', '--model', 'sonnet'], cwd: '/repo', pid: 22 },
      ],
    }),
    'aider',
  );
  assert.equal(
    detectTerminalAgent({
      foregroundProcesses: [
        { cmdline: ['env', 'NODE_ENV=production', 'codex'], cwd: '/repo', pid: 23 },
      ],
    }),
    'codex',
  );

  // 3. Direct window cmdline fallback
  assert.equal(
    detectTerminalAgent({
      cmdline: ['/opt/homebrew/bin/opencode'],
    }),
    'opencode',
  );

  // 4. Title fallback (e.g. inside ssh/tmux)
  assert.equal(
    detectTerminalAgent({
      foregroundProcesses: [{ cmdline: ['ssh', 'devbox'], cwd: '/repo', pid: 30 }],
      title: 'Antigravity CLI · kitty-mobile',
    }),
    'agy',
  );
  assert.equal(
    detectTerminalAgent({
      foregroundProcesses: [{ cmdline: ['tmux', 'attach'], cwd: '/repo', pid: 31 }],
      title: 'Claude Code',
    }),
    'claude',
  );
  assert.equal(
    detectTerminalAgent({
      title: 'Gemini CLI',
    }),
    'gemini',
  );

  // 5. Plain shell -> generic (including path-like titles containing agent names!)
  assert.equal(
    detectTerminalAgent({
      foregroundProcesses: [{ cmdline: ['zsh'], cwd: '/repo', pid: 40 }],
      cmdline: ['/bin/zsh'],
      title: 'stone@dev: ~/repo',
    }),
    'generic',
  );
  assert.equal(
    detectTerminalAgent({
      foregroundProcesses: [{ cmdline: ['zsh'], cwd: '/home/stone/Web/gemini-kitty', pid: 41 }],
      cmdline: ['/bin/zsh'],
      title: '~/Web/gemini-kitty',
    }),
    'generic',
  );
  assert.equal(
    detectTerminalAgent({
      foregroundProcesses: [{ cmdline: ['zsh'], cwd: '/home/stone/projects/claude-hooks', pid: 42 }],
      cmdline: ['/bin/zsh'],
      title: '/home/stone/projects/claude-hooks',
    }),
    'generic',
  );
  assert.equal(
    detectTerminalAgent({
      foregroundProcesses: [{ cmdline: ['ssh', 'devbox'], cwd: '/repo', pid: 43 }],
      title: 'stone@devbox: ~/Web/gemini-kitty',
    }),
    'generic',
  );
  assert.equal(
    detectTerminalAgent({
      title: '~/projects/claude-hooks',
    }),
    'generic',
  );

  assert.equal(isDetectedAiAgent('agy'), true);
  assert.equal(isDetectedAiAgent('codex'), true);
  assert.equal(isDetectedAiAgent('generic'), false);
  assert.equal(SLASH_AGENT_ORDER.length, 7);
  assert.equal(SLASH_AGENT_LABELS.agy, 'Antigravity');
});

test('per-agent slash command catalogs are deduplicated, verified, and support aliases and takesArgs', () => {
  // Every agent catalog has unique commands (case-insensitive)
  for (const agentId of SLASH_AGENT_ORDER) {
    const list = getSlashCommandsForAgent(agentId);
    assert.ok(list.length >= 16, `Expected >=16 commands for ${agentId}`);
    const unique = new Set(list.map((c) => c.command.toLowerCase()));
    assert.equal(unique.size, list.length, `Duplicate commands in ${agentId}`);
  }
  assert.equal(BUILTIN_SLASH_COMMANDS, AGENT_SLASH_COMMANDS.generic);

  // Antigravity (agy) catalog includes /new, /swarm, /swarm board, /teamwork, /grill-me, /goal, /boost, /btw
  const agy = getSlashCommandsForAgent('agy');
  assert.ok(agy.some((c) => c.command === '/new'));
  const agySwarm = agy.find((c) => c.command === '/swarm');
  const agySwarmBoard = agy.find((c) => c.command === '/swarm board');
  assert.ok(agySwarm);
  assert.equal(agySwarm.takesArgs, true);
  assert.ok(agySwarmBoard);
  assert.equal(agySwarmBoard.takesArgs, undefined);
  assert.ok(agy.some((c) => c.command === '/teamwork' && c.takesArgs === true));
  assert.ok(agy.some((c) => c.command === '/goal' && c.takesArgs === true));
  assert.ok(agy.some((c) => c.command === '/grill-me'));
  assert.ok(agy.some((c) => c.command === '/credits'));

  // Other agents expose their real tool-specific commands
  assert.ok(getSlashCommandsForAgent('codex').some((c) => c.command === '/worktree'));
  assert.ok(getSlashCommandsForAgent('codex').some((c) => c.command === '/setup-default-sandbox'));
  assert.ok(getSlashCommandsForAgent('claude').some((c) => c.command === '/code-review'));
  assert.ok(getSlashCommandsForAgent('claude').some((c) => c.command === '/ultrareview'));
  assert.ok(getSlashCommandsForAgent('gemini').some((c) => c.command === '/compress'));
  assert.ok(!getSlashCommandsForAgent('gemini').some((c) => c.command === '/compact'));
  assert.ok(getSlashCommandsForAgent('opencode').some((c) => c.command === '/models'));
  assert.ok(getSlashCommandsForAgent('aider').some((c) => c.command === '/architect'));
  assert.ok(getSlashCommandsForAgent('aider').some((c) => c.command === '/add' && c.takesArgs === true));

  // Normalization & custom override + discovered merging
  assert.equal(normalizeSlashCommandInput('deploy prod'), '/deploy-prod');
  assert.equal(normalizeSlashCommandInput(' /teamwork '), '/teamwork');
  assert.equal(normalizeSlashCommandInput('   '), '');

  const custom = normalizeCustomSlashCommands([
    { command: 'deploy', description: 'Deploy preview' },
    { command: '/compact', description: 'Custom compact note' },
    { command: '/deploy', description: 'Duplicate ignored' },
    { command: '/', description: 'Invalid ignored' },
  ]);
  assert.equal(custom.length, 2);

  // Backwards-compatible 1-arg mergeSlashCommands(custom) uses generic catalog
  const mergedGeneric = mergeSlashCommands(custom);
  assert.equal(mergedGeneric[0].command, '/deploy');
  assert.equal(mergedGeneric[1].command, '/compact');
  assert.equal(mergedGeneric.filter((item) => item.command === '/compact').length, 1);

  // 3-arg mergeSlashCommands(custom, agentId, discovered)
  const mergedAgy = mergeSlashCommands(custom, 'agy', [
    { command: '/deep-review', category: 'code', description: 'Discovered skill' },
    { command: '/compact', category: 'session', description: 'Should not override custom' },
  ]);
  assert.equal(mergedAgy[0].command, '/deploy');
  assert.equal(mergedAgy[1].command, '/compact');
  assert.equal(mergedAgy[1].description, 'Custom compact note');
  assert.ok(mergedAgy.some((item) => item.command === '/deep-review'));
  assert.ok(mergedAgy.some((item) => item.command === '/swarm'));

  // Category & query filtering including alias search
  const codeOnly = filterSlashCommands(mergedGeneric, { category: 'code' });
  assert.ok(codeOnly.some((item) => item.command === '/diff'));
  assert.ok(codeOnly.every((item) => item.category === 'code'));

  // Alias match: searching /quota or /undo on agy finds /usage and /rewind
  const quotaMatches = filterSlashCommands(agy, { query: '/quota' });
  assert.deepEqual(quotaMatches.map((i) => i.command), ['/usage']);

  const undoMatches = filterSlashCommands(agy, { query: '/undo' });
  assert.ok(undoMatches.some((i) => i.command === '/rewind'));

  const reviewAliasClaude = filterSlashCommands(getSlashCommandsForAgent('claude'), {
    query: '/review',
  });
  assert.ok(reviewAliasClaude.some((i) => i.command === '/code-review'));

  const byDesc = filterSlashCommands(mergedGeneric, {
    query: 'preview',
    describe: (item) => item.description || '',
  });
  assert.deepEqual(byDesc.map((i) => i.command), ['/deploy']);
});
