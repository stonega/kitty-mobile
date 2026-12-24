import assert from 'node:assert/strict';
import test from 'node:test';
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
  BUILTIN_SLASH_COMMANDS,
  filterSlashCommands,
  mergeSlashCommands,
  normalizeCustomSlashCommands,
  normalizeSlashCommandInput,
} from '../src/lib/slashCommands.ts';

test('default shortcuts include the numpad special category and survive normalization', () => {
  const numpad = DEFAULT_SHORTCUTS.find((item) => item.type === 'numpad');
  assert.ok(numpad);
  assert.equal(numpad.group, 'primary');
  assert.equal(numpad.enabled, true);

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

test('slash commands cover full categories, deduplicate custom overrides, and filter accurately', () => {
  assert.ok(BUILTIN_SLASH_COMMANDS.length >= 30);
  const uniqueNames = new Set(BUILTIN_SLASH_COMMANDS.map((c) => c.command.toLowerCase()));
  assert.equal(uniqueNames.size, BUILTIN_SLASH_COMMANDS.length);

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

  const merged = mergeSlashCommands(custom);
  assert.equal(merged[0].command, '/deploy');
  assert.equal(merged[1].command, '/compact');
  assert.equal(merged.filter((item) => item.command === '/compact').length, 1);

  const codeOnly = filterSlashCommands(merged, { category: 'code' });
  assert.ok(codeOnly.some((item) => item.command === '/diff'));
  assert.ok(codeOnly.every((item) => item.category === 'code'));

  const matchingSlash = filterSlashCommands(merged, { query: '/co' });
  assert.ok(matchingSlash.some((item) => item.command === '/compact'));
  assert.ok(matchingSlash.some((item) => item.command === '/context'));
  assert.ok(matchingSlash.some((item) => item.command === '/commit'));

  const byDesc = filterSlashCommands(merged, {
    query: 'preview',
    describe: (item) => item.description || '',
  });
  assert.deepEqual(byDesc.map((i) => i.command), ['/deploy']);
});
