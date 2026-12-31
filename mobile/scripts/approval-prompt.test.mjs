import assert from 'node:assert/strict';
import test from 'node:test';
import { detectApprovalPrompt, stripAnsi } from '../src/lib/approvalPrompt.ts';

test('stripAnsi removes CSI, OSC, DCS, and control chars cleanly', () => {
  const raw = '\x1b]0;Window Title\x07\x1b[38;2;255;120;0mDo you want to continue? [Y/n]\x1b[0m\r\n';
  assert.equal(stripAnsi(raw), 'Do you want to continue? [Y/n]');
});

test('detects genuine Y/N, confirmation, Press Enter to continue, and AI CLI menu prompts', () => {
  // apt / package manager Y/N
  const apt = detectApprovalPrompt(
    'After this operation, 12.4 MB of additional disk space will be used.\nDo you want to continue? [Y/n]',
  );
  assert.equal(apt?.kind, 'yn');

  // OpenSSH yes/no/[fingerprint]
  const ssh = detectApprovalPrompt(
    'The authenticity of host example.com cannot be established.\nAre you sure you want to continue connecting (yes/no/[fingerprint])?',
  );
  assert.equal(ssh?.kind, 'yn');

  // Overwrite prompt with (y/n)
  const overwriteYn = detectApprovalPrompt('Overwrite config.json? (y/n):');
  assert.equal(overwriteYn?.kind, 'yn');

  // rm -i confirmation without [y/n]
  const rmConfirm = detectApprovalPrompt("rm: remove regular file 'secret.txt'?");
  assert.equal(rmConfirm?.kind, 'confirm');

  // Explicit confirmation question
  const explicitConfirm = detectApprovalPrompt('Do you want to execute this migration?');
  assert.equal(explicitConfirm?.kind, 'confirm');

  // Explicit Press Enter to continue
  const pressEnter = detectApprovalPrompt('Build paused.\nPress Enter to continue...');
  assert.equal(pressEnter?.kind, 'enter');

  // Claude Code interactive menu with TUI footer below it
  const claudeMenu = detectApprovalPrompt(
    [
      'Bash command',
      '  rm -rf ./dist',
      'Do you want to proceed?',
      '❯ 1. Yes',
      "  2. Yes, and don't ask again for rm commands",
      '  3. No, and tell Claude what to do differently',
      '──────────────────────────────────────────────',
      '↑/↓ to navigate · Enter to select · Esc to cancel',
    ].join('\n'),
    { inAlternateScreen: true },
  );
  assert.equal(claudeMenu?.kind, 'menu');

  // Codex approval menu
  const codexMenu = detectApprovalPrompt(
    [
      'Would you like to run the following command?',
      '› 1. Yes, proceed (y)',
      '  2. No, and tell Codex what to do differently (esc)',
      'Press Enter to confirm · Esc to cancel',
    ].join('\n'),
  );
  assert.equal(codexMenu?.kind, 'menu');

  // Allow once / Allow always / Deny menu
  const allowMenu = detectApprovalPrompt(
    [
      'Permission required for write_file',
      '❯ Allow once',
      '  Allow always',
      '  Deny',
      'ctrl+c to exit · esc to cancel',
    ].join('\n'),
  );
  assert.equal(allowMenu?.kind, 'menu');
});

test('suppresses false positives: bare allow/approve/confirm, diffs, TUI footers, prose, and idle prompts', () => {
  // Bare words in code / diffs / logs / errors must NEVER trigger
  const falsePositiveSamples = [
    'Access-Control-Allow-Origin: *',
    'allow_remote_control yes\nlisten_on unix:/tmp/kitty',
    'ConfirmDialog.tsx:42 — export function ConfirmDialog() {}',
    'PASS TestTailscaleApprovalTimeout (0.12s)\nAll tests passed.',
    '+  const allowJs = true;\n+  // confirm user intent before saving',
    'This change will allow users to approve requests faster.',
    'Please confirm if you want me to refactor the API layer.',
    'git commit --allow-empty -m "chore: init"',
    // TUI status bars & footers
    'Press Enter to send · Esc to cancel',
    'Enter to submit · Shift+Tab to cycle modes · 42% ctx',
    'ctrl+c to exit · esc to interrupt · auto-allow off',
    '↑/↓ navigate · Enter to confirm · Esc to cancel',
    // Conversational AI prose / help docs
    'Do you want to refactor this next?',
    'Options: (y/n)',
    '"Do you want to continue?"',
    '// prompt user with (y/n)',
    'You can press enter to send a message anytime.',
  ];

  for (const sample of falsePositiveSamples) {
    assert.equal(
      detectApprovalPrompt(sample),
      null,
      `Expected no match for false-positive sample: ${JSON.stringify(sample)}`,
    );
  }

  // Hard suppress when Kitty reports atPrompt === true, even if stale [Y/n] is on screen
  const staleAbovePrompt = [
    'Do you want to continue? [Y/n] n',
    'Abort.',
    'stone@dev:~/Gnome/kitty-mobile$',
  ].join('\n');
  assert.equal(detectApprovalPrompt(staleAbovePrompt, { atPrompt: true }), null);

  // Fallback shell-prompt suppression when atPrompt is undefined
  assert.equal(detectApprovalPrompt(staleAbovePrompt), null);
  assert.equal(
    detectApprovalPrompt('Overwrite file? (y/n)\n~/Gnome/kitty-mobile main ❯'),
    null,
  );
  assert.equal(
    detectApprovalPrompt('Press Enter to continue...\n➜  kitty-mobile git:(main)'),
    null,
  );
});

test('produces a stable normalized key across spinner, timer, and surrounding status updates', () => {
  const frame1 = [
    '\x1b[36m⠋ Thinking... 12s · 4,210 tokens\x1b[0m',
    'Do you want to continue? [Y/n]',
    'Press Enter to send · Esc to cancel · 41% context',
  ].join('\n');

  const frame2 = [
    '\x1b[36m⠙ Thinking... 1m 20s · 4,280 tokens\x1b[0m',
    'Do you want to continue? [Y/n]',
    'Press Enter to send · Esc to cancel · 42% context',
  ].join('\n');

  const match1 = detectApprovalPrompt(frame1);
  const match2 = detectApprovalPrompt(frame2);
  assert.ok(match1);
  assert.ok(match2);
  assert.equal(match1.kind, 'yn');
  assert.equal(match1.key, match2.key);

  // Even when a spinner/timer sits on the matched prompt line itself, the key stays identical.
  const lineSpinner1 = detectApprovalPrompt('⠋ Proceed? [Y/n] 12s');
  const lineSpinner2 = detectApprovalPrompt('⠸ Proceed? [Y/n] 1m 20s');
  assert.ok(lineSpinner1);
  assert.ok(lineSpinner2);
  assert.equal(lineSpinner1.key, lineSpinner2.key);

  // Full-screen ANSI stripping does not break when long truecolor output precedes the prompt.
  const longTruecolorPrefix = '\x1b[38;2;120;200;255m' + 'x'.repeat(5000) + '\x1b[0m\n';
  const matchAfterLongPrefix = detectApprovalPrompt(
    longTruecolorPrefix + 'Overwrite existing file? [y/N]',
  );
  assert.equal(matchAfterLongPrefix?.kind, 'yn');
});

test('approval menus distinguish commands and questions while ignoring changing UI', () => {
  const options = ['› 1. Yes, proceed (y)', '  2. No, and tell Codex what to do differently (esc)'];
  const question = 'Would you like to run the following command?';
  const key = (...lines) => {
    const match = detectApprovalPrompt(lines.join('\n'));
    assert.equal(match?.kind, 'menu');
    return match.key;
  };
  const first = key('⠋ Thinking... 12s · 4,210 tokens', question, '$ cat Config', ...options);
  assert.notEqual(first, key(question, '$ cat config', ...options));
  assert.notEqual(key(question, '$ sleep 2s', ...options), key(question, '$ sleep 3s', ...options));
  assert.notEqual(first, key('Allow this command?', '$ cat Config', ...options));
  assert.equal(first, key(
    '⠙ Thinking... 1m 20s · 4,280 tokens', question, '$ cat Config', '────────',
    '  1. Yes, proceed (y)', '› 2. No, and tell Codex what to do differently (esc)',
    'Press Enter to confirm · Esc to cancel',
  ));
  assert.notEqual(
    key('Bash command', 'npm run build', 'Do you want to proceed?', ...options),
    key('Bash command', 'npm test', 'Do you want to proceed?', ...options),
  );
  const allow = ['❯ Allow once', 'Allow always', 'Deny'];
  assert.notEqual(key('Permission required for a.txt', ...allow), key('Permission required for b.txt', ...allow));
});
