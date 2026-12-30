import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeCommandInput,
  buildLocalSuggestions,
  buildPathSuggestions,
  escapeShellPath,
  getInlineSlashQuery,
  mergeSuggestions,
} from '../src/lib/commandAutocomplete.ts';
import { BUILTIN_SLASH_COMMANDS, filterSlashCommands, mergeSlashCommands } from '../src/lib/slashCommands.ts';

const SAMPLE_ENTRIES = [
  { name: '.github', path: '/repo/.github', is_dir: true, size: 0, modified: 1 },
  { name: 'docs', path: '/repo/docs', is_dir: true, size: 0, modified: 1 },
  { name: 'mobile', path: '/repo/mobile', is_dir: true, size: 0, modified: 1 },
  { name: 'My Folder', path: '/repo/My Folder', is_dir: true, size: 0, modified: 1 },
  { name: 'server', path: '/repo/server', is_dir: true, size: 0, modified: 1 },
  { name: 'Makefile', path: '/repo/Makefile', is_dir: false, kind: 'code', size: 1200, modified: 1 },
  { name: 'README.md', path: '/repo/README.md', is_dir: false, kind: 'markdown', size: 2400, modified: 1 },
];

test('cd completes directories only, hides dotfiles until dot prefix, and escapes spaces', () => {
  const analysis = analyzeCommandInput('cd ');
  assert.equal(analysis.mode, 'path');
  assert.equal(analysis.pathQuery?.dirsOnly, true);
  assert.equal(analysis.pathQuery?.dirPath, '');
  assert.equal(analysis.pathQuery?.prefix, '');

  const suggestions = buildPathSuggestions('cd ', analysis.pathQuery, SAMPLE_ENTRIES);
  assert.deepEqual(
    suggestions.map((s) => s.label),
    ['docs/', 'mobile/', 'My Folder/', 'server/'],
  );
  assert.equal(suggestions[1].nextText, 'cd mobile/');
  assert.equal(suggestions[2].nextText, 'cd My\\ Folder/');

  const dotAnalysis = analyzeCommandInput('cd .');
  const dotSuggestions = buildPathSuggestions('cd .', dotAnalysis.pathQuery, SAMPLE_ENTRIES);
  assert.deepEqual(
    dotSuggestions.map((s) => s.label),
    ['../', './', '.github/'],
  );
  assert.equal(dotSuggestions[2].nextText, 'cd .github/');
});

test('nested paths, parent paths, home paths, and escaped directory names resolve cleanly', () => {
  const nested = analyzeCommandInput('cd mobile/sr');
  assert.equal(nested.mode, 'path');
  assert.equal(nested.pathQuery?.dirPath, 'mobile');
  assert.equal(nested.pathQuery?.prefix, 'sr');
  assert.equal(nested.pathQuery?.dirDisplayPrefix, 'mobile/');
  const nestedItems = buildPathSuggestions('cd mobile/sr', nested.pathQuery, [
    { name: 'src', path: '/repo/mobile/src', is_dir: true, size: 0, modified: 1 },
    { name: 'scripts', path: '/repo/mobile/scripts', is_dir: true, size: 0, modified: 1 },
  ]);
  assert.deepEqual(nestedItems.map((i) => i.nextText), ['cd mobile/src/']);

  const parent = analyzeCommandInput('cd ../ki');
  assert.equal(parent.pathQuery?.dirPath, '..');
  assert.equal(parent.pathQuery?.prefix, 'ki');
  assert.equal(parent.pathQuery?.dirDisplayPrefix, '../');

  const home = analyzeCommandInput('cd ~/De');
  assert.equal(home.pathQuery?.dirPath, '~');
  assert.equal(home.pathQuery?.prefix, 'De');
  assert.equal(home.pathQuery?.dirDisplayPrefix, '~/');

  const tilde = analyzeCommandInput('cd ~');
  const tildeItems = buildPathSuggestions('cd ~', tilde.pathQuery, []);
  assert.deepEqual(tildeItems.map((i) => i.nextText), ['cd ~/']);

  const escaped = analyzeCommandInput('cd My\\ Folder/su');
  assert.equal(escaped.pathQuery?.dirPath, 'My Folder');
  assert.equal(escaped.pathQuery?.prefix, 'su');
  assert.equal(escaped.pathQuery?.dirDisplayPrefix, 'My\\ Folder/');
  const escapedItems = buildPathSuggestions('cd My\\ Folder/su', escaped.pathQuery, [
    { name: 'sub dir', path: '/repo/My Folder/sub dir', is_dir: true, size: 0, modified: 1 },
  ]);
  assert.equal(escapedItems[0].nextText, 'cd My\\ Folder/sub\\ dir/');
});

test('file commands include files and dirs, skip flags, and handle compound shell chains', () => {
  const lsAnalysis = analyzeCommandInput('ls -la m');
  assert.equal(lsAnalysis.mode, 'path');
  assert.equal(lsAnalysis.pathQuery?.dirsOnly, false);
  const lsItems = buildPathSuggestions('ls -la m', lsAnalysis.pathQuery, SAMPLE_ENTRIES);
  assert.deepEqual(lsItems.map((i) => i.label), ['mobile/', 'My Folder/', 'Makefile', 'README.md']);
  assert.equal(lsItems[0].nextText, 'ls -la mobile/');
  assert.equal(lsItems[2].nextText, 'ls -la Makefile');

  const flagOnly = analyzeCommandInput('ls -l');
  assert.equal(flagOnly.mode, 'none');

  const chained = analyzeCommandInput('git status && cd mo');
  assert.equal(chained.mode, 'path');
  assert.equal(chained.pathQuery?.dirsOnly, true);
  const chainedItems = buildPathSuggestions('git status && cd mo', chained.pathQuery, SAMPLE_ENTRIES);
  assert.deepEqual(chainedItems.map((i) => i.nextText), ['git status && cd mobile/']);
});

test('command, subcommand, git path, slash, and history completions stay relevant and non-intrusive', () => {
  const cmdAnalysis = analyzeCommandInput('cd');
  assert.equal(cmdAnalysis.mode, 'command');
  const cmdItems = buildLocalSuggestions('cd', cmdAnalysis, {
    history: ['cd mobile && npm test', 'git status'],
    slashCommands: BUILTIN_SLASH_COMMANDS,
  });
  assert.equal(cmdItems[0].kind, 'history');
  assert.equal(cmdItems[0].nextText, 'cd mobile && npm test');
  assert.equal(cmdItems[1].kind, 'command');
  assert.equal(cmdItems[1].nextText, 'cd ');

  const gitSub = analyzeCommandInput('git ch');
  assert.equal(gitSub.mode, 'subcommand');
  const gitSubItems = buildLocalSuggestions('git ch', gitSub, {
    history: [],
    slashCommands: BUILTIN_SLASH_COMMANDS,
  });
  assert.deepEqual(gitSubItems.map((i) => i.nextText), ['git checkout ', 'git cherry-pick ']);

  const gitAdd = analyzeCommandInput('git add R');
  assert.equal(gitAdd.mode, 'path');
  assert.equal(gitAdd.pathQuery?.dirsOnly, false);

  const slash = analyzeCommandInput('/co');
  assert.equal(slash.mode, 'slash');
  const slashItems = buildLocalSuggestions('/co', slash, {
    history: [],
    slashCommands: BUILTIN_SLASH_COMMANDS,
  });
  assert.ok(slashItems.some((i) => i.nextText === '/compact'));

  // Ordinary prompts or multiline text should produce no noisy completions.
  for (const prose of ['帮我重构一下这个模块', 'fix the login bug', 'cd mobile\nls']) {
    const a = analyzeCommandInput(prose);
    assert.equal(a.pathQuery, null);
    assert.deepEqual(
      buildLocalSuggestions(prose, a, { history: ['git status'], slashCommands: BUILTIN_SLASH_COMMANDS }),
      [],
    );
  }

  // mergeSuggestions prioritizes path entries over history and deduplicates.
  const merged = mergeSuggestions(
    [{ id: 'path:m', kind: 'dir', label: 'mobile/', nextText: 'cd mobile/' }],
    [
      { id: 'history:dup', kind: 'history', label: 'cd mobile/', nextText: 'cd mobile/' },
      { id: 'history:full', kind: 'history', label: 'cd mobile && npm test', nextText: 'cd mobile && npm test' },
    ],
  );
  assert.deepEqual(merged.map((i) => i.nextText), ['cd mobile/', 'cd mobile && npm test']);
  assert.equal(escapeShellPath('a b', null), 'a\\ b');
  assert.equal(escapeShellPath('a"b', '"'), 'a\\"b');
});

test('slash panel keeps multi-word prefixes for inline and sheet search until arguments begin', () => {
  const commands = mergeSlashCommands([], 'agy');
  for (const input of ['/swarm b', '  /SWARM  B']) {
    const query = getInlineSlashQuery(input, commands);
    assert.equal(query.toLowerCase(), '/swarm b');
    assert.deepEqual(filterSlashCommands(commands, { query }).map((item) => item.command), ['/swarm board']);
  }
  assert.equal(getInlineSlashQuery('/sw', commands), '/sw');
  assert.equal(getInlineSlashQuery('/swarm b', BUILTIN_SLASH_COMMANDS), '');
  for (const input of ['/swarm', '/swarm board', '/swarm hello', '/swarm board extra', '/model gpt', 'cd /tmp']) {
    assert.equal(getInlineSlashQuery(input, commands), '', input);
  }
});

test('agent-aware slash autocomplete suggests agent-specific commands, subcommands, and aliases', () => {
  // Antigravity (agy): /sw suggests /swarm (takesArgs -> trailing space), /swarm board, and /switch alias
  const agySw = analyzeCommandInput('/sw');
  assert.equal(agySw.mode, 'slash');
  const agySwItems = buildLocalSuggestions('/sw', agySw, {
    history: [],
    agentId: 'agy',
  });
  const swarmItem = agySwItems.find((i) => i.label === '/swarm');
  const swarmBoardItem = agySwItems.find((i) => i.label === '/swarm board');
  const switchAlias = agySwItems.find((i) => i.label === '/switch');
  assert.ok(swarmItem, 'expected /swarm in agy autocomplete');
  assert.equal(swarmItem.nextText, '/swarm ');
  assert.equal(swarmItem.continues, true);
  assert.ok(swarmBoardItem, 'expected /swarm board in agy autocomplete');
  assert.equal(swarmBoardItem.nextText, '/swarm board');
  assert.ok(switchAlias, 'expected /switch alias for /resume in agy autocomplete');

  // Typing "/swarm b" completes "/swarm board"
  const agySub = analyzeCommandInput('/swarm b');
  assert.equal(agySub.mode, 'slash');
  const agySubItems = buildLocalSuggestions('/swarm b', agySub, {
    history: [],
    agentId: 'agy',
  });
  assert.deepEqual(
    agySubItems.map((i) => i.nextText),
    ['/swarm board'],
  );

  // Codex: suggests Codex-specific commands and does not leak agy /swarm
  const codexSw = buildLocalSuggestions('/sw', agySw, {
    history: [],
    agentId: 'codex',
  });
  assert.equal(codexSw.some((i) => i.label === '/swarm'), false);

  const codexRec = analyzeCommandInput('/rec');
  assert.equal(codexRec.mode, 'slash');
  const codexRecItems = buildLocalSuggestions('/rec', codexRec, {
    history: [],
    agentId: 'codex',
  });
  assert.ok(codexRecItems.some((i) => i.nextText === '/recap'));

  const codexAppr = analyzeCommandInput('/appr');
  const codexApprItems = buildLocalSuggestions('/appr', codexAppr, {
    history: [],
    agentId: 'codex',
  });
  assert.ok(codexApprItems.some((i) => i.label === '/approve'));
  assert.ok(codexApprItems.some((i) => i.label === '/approvals'));

  // Custom slash commands are preserved alongside agent commands
  const withCustom = buildLocalSuggestions('/dep', analyzeCommandInput('/dep'), {
    history: [],
    agentId: 'agy',
    customSlashCommands: [{ command: '/deploy', category: 'custom', custom: true }],
  });
  assert.deepEqual(withCustom.map((i) => i.nextText), ['/deploy']);
});

test('quoted directory completions close the token and still allow nested completions', () => {
  const complete = (input, entries = SAMPLE_ENTRIES) =>
    buildPathSuggestions(input, analyzeCommandInput(input).pathQuery, entries)[0];
  for (const quote of ["'", '"']) {
    const dir = complete(`cd ${quote}My`);
    assert.equal(dir.nextText, `cd ${quote}My Folder/${quote}`);
    assert.equal(dir.continues, true);
    assert.equal(analyzeCommandInput(dir.nextText).pathQuery.dirPath, 'My Folder');
    assert.equal(complete(dir.nextText + 'mo').nextText, `cd ${quote}My Folder/mobile/${quote}`);
    assert.equal(complete(`pushd ${quote}..`).nextText, `pushd ${quote}../${quote}`);
    assert.equal(complete(`ls ${quote}My Folder/READ`).nextText, `ls ${quote}My Folder/README.md${quote}`);
  }
  assert.equal(complete('cd src/"My').nextText, 'cd src/"My Folder/"');
  assert.equal(complete('cd "src"/My').nextText, 'cd "src"/My\\ Folder/');
});
