export type ApprovalPromptKind = 'yn' | 'confirm' | 'enter' | 'menu';

export interface ApprovalPromptMatch {
  key: string;
  kind: ApprovalPromptKind;
}

export interface DetectApprovalPromptOptions {
  atPrompt?: boolean;
  inAlternateScreen?: boolean;
}

/**
 * Strips ANSI escape sequences (CSI, OSC, DCS/SOS/PM/APC, 2-byte ESC, and stray control chars)
 * so terminal output can be inspected as clean plain text without React Native dependencies.
 */
export function stripAnsi(input: string): string {
  if (!input) return '';
  return input
    // OSC sequences: ESC ] ... (BEL | ST)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    // DCS, SOS, PM, APC sequences: ESC [PX^_] ... (ST | BEL)
    .replace(/\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07)/g, '')
    // CSI sequences: ESC [ <params> <intermediates> <final>
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    // 8-bit CSI sequences
    .replace(/\x9b[0-?]*[ -/]*[@-~]/g, '')
    // Character set designation & 3-byte ESC sequences
    .replace(/\x1b[()*+\-./][0-9A-Za-z]/g, '')
    // Remaining 2-byte ESC sequences
    .replace(/\x1b[@-Z\\-_]/g, '')
    // Normalize line endings
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Strip remaining C0 control characters except \n and \t
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    // Trim trailing whitespace-only lines
    .replace(/\n+$/, '');
}

const DIVIDER_ONLY_RE = /^[\s─━═┄┅┈┉╌╍\-_=·•│┃┆┇┊┋┌┐└┘├┤┬┴┼╭╮╰╯]+$/;

const EXPLICIT_YN_RE =
  /(?:\(|\[)\s*(?:y\s*\/\s*n|n\s*\/\s*y|yes\s*\/\s*no)(?:\s*\/\s*(?:\[[a-z]+\]|[a-z]+))*\s*(?:\)|\])\s*[:?]?\s*$/i;

const EXPLICIT_ENTER_CONTINUE_RE =
  /^(?:[?❯›>▸•]\s*)?(?:press|hit)\s+(?:the\s+)?(?:enter|return)(?:\s+key)?\s+to\s+continue\b[^`"{}[\]]{0,40}$/i;

const CONFIRM_END_VERB_RE =
  /^(?:[?❯›>▸•]\s*)?[^`"{}[\]]{0,120}\b(?:continue|proceed|overwrite|replace|delete|remove|abort|retry|confirm)\s*\?\s*(?:\[[^\]]+\]|\([^)]+\))?\s*$/i;

const CONFIRM_START_VERB_RE =
  /^(?:[?❯›>▸•]\s*)?(?:[a-z0-9._-]+:\s+)?(?:overwrite|replace|delete|remove|abort|retry|continue|proceed)\b[^`"{}[\]?]{1,80}\?\s*$/i;

const DO_YOU_WANT_TO_RE =
  /^(?:[?❯›>▸•]\s*)?[^`"{}[\]]{0,100}\bdo\s+you\s+want\s+to\s+(?:continue|proceed|allow|run|execute|apply|install|overwrite|delete|remove|create|edit|trust|save)\b[^`"{}[\]?]{0,80}\?\s*$/i;

const CODE_OR_PROSE_PREFIX_RE = /^(?:\/\/|\/\*|\*\s|@@\s|\+\+\+\s|---\s|diff\s+--git\b)/;
const HELP_OR_LABEL_PREFIX_RE =
  /^(?:options?|usage|syntax|example|examples|format|note|tip|hint|args?|flags?)\s*:/i;

const MENU_YES_LINE_RE = /^(?:[❯›>▸•]\s*(?:\d+[.)]\s*)?|1[.)]\s*)yes\b/i;
const MENU_SIBLING_OPTION_RE =
  /^(?:[❯›>▸•]\s*(?:\d+[.)]\s*)?|[2-9][.)]\s*)(?:yes\b|no\b|deny\b|reject\b|cancel\b|abort\b|always\b|don'?t\b|do\s+not\b|never\b|tell\b|skip\b)/i;
const MENU_BARE_NO_LINE_RE = /^(?:[❯›>▸•]\s*)?(?:no|deny|reject|cancel)\b(?:\s*[,(]|\s*$)/i;
const MENU_ALLOW_LINE_RE =
  /^(?:[❯›>▸•]\s*)?(?:\d+[.)]\s*)?allow\s+(?:once|always|for\s+this\s+session|all)\b/i;
const MENU_ALLOW_SIBLING_RE =
  /^(?:[❯›>▸•]\s*)?(?:\d+[.)]\s*)?(?:allow\s+(?:once|always|for\s+this\s+session|all)|deny|reject|cancel|no)\b/i;

const TUI_FOOTER_HINT_RE =
  /\b(?:(?:press\s+)?enter\s+to\s+(?:send|submit|confirm|select|choose|accept|newline|edit)|esc(?:ape)?\s+to\s+(?:cancel|interrupt|abort|close|dismiss|exit|stop|reject|deny)|shift\+tab\s+to\s+(?:cycle|switch|toggle)|ctrl\+[a-z]\s+(?:to\s+)?(?:cancel|exit|interrupt|clear|help|toggle)|for\s+shortcuts|for\s+commands)\b/i;

const TUI_STATUS_BAR_KEYWORDS_RE =
  /\b(?:ctrl\+[a-z]|alt\+[a-z]|shift\+tab|esc(?:ape)?|enter|tab|tokens?|ctx|context|cost|model|mode|sandbox|auto-?accept|auto-?allow|bypass\s+permissions|effort|thinking|navigate|select|cancel|interrupt|shortcuts|commands|plan\s+mode)\b/i;

const TUI_STANDALONE_STATUS_RE =
  /^(?:\?\s+for\s+shortcuts|type\s+\/\s+for\s+commands|bypass\s+permissions\b|auto-?accept\s+edits\b|\d+(?:\.\d+)?%\s*(?:ctx|context)\b|\d+(?:\.\d+)?[km]?\s+tokens?\b|↑\/?↓\s*(?:to\s+)?(?:navigate|select|move))/i;

const SHELL_PROMPT_USER_HOST_RE =
  /^(?:\([^)]+\)\s*)?(?:[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+(?::[^\s]*)?|\[[^\]\n]+@[^\]\n]+\]|(?:ba|z|da|a|k|tc|c)?sh(?:-[\d.]+)?)(?:\s+[^\n?]{0,80})?\s*[$#%❯➜λ](?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/;

const SHELL_PROMPT_PATH_RE =
  /^(?:\([^)]+\)\s*)?(?:~|\/)[^\n?]{0,100}\s*[$#%❯➜λ](?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/;

const SHELL_PROMPT_OMZ_RE =
  /^➜\s+[~\w./-]+(?:\s+git:\([^)]+\)(?:\s*[✗*+?]+)?)?$/;

const SHELL_PROMPT_SHORT_RE =
  /^(?:(?:[a-zA-Z0-9._-]{1,32}\s*)?[$#❯λ]|[a-zA-Z][a-zA-Z0-9._-]{0,31}\s*%)$/;

function isIdleShellPromptLine(line: string): boolean {
  if (!line || line.includes('?') || EXPLICIT_YN_RE.test(line)) return false;
  return (
    SHELL_PROMPT_USER_HOST_RE.test(line) ||
    SHELL_PROMPT_PATH_RE.test(line) ||
    SHELL_PROMPT_OMZ_RE.test(line) ||
    SHELL_PROMPT_SHORT_RE.test(line)
  );
}

function isTuiFooterLine(line: string): boolean {
  if (!line) return true;
  if (DIVIDER_ONLY_RE.test(line)) return true;
  // Never discard a genuine interactive prompt line as a footer.
  if (EXPLICIT_YN_RE.test(line) || EXPLICIT_ENTER_CONTINUE_RE.test(line)) {
    return false;
  }
  if (TUI_FOOTER_HINT_RE.test(line)) return true;
  if (TUI_STANDALONE_STATUS_RE.test(line)) return true;
  if (/[·│|•]/.test(line) && TUI_STATUS_BAR_KEYWORDS_RE.test(line)) {
    return true;
  }
  return false;
}

function looksLikeCodeOrQuotedText(line: string): boolean {
  if (CODE_OR_PROSE_PREFIX_RE.test(line)) return true;
  if (HELP_OR_LABEL_PREFIX_RE.test(line)) return true;
  if (line.includes('`') || line.includes('\\/')) return true;
  if (/^["'].*["'][,;]?$/.test(line)) return true;
  if (/["']\s*(?:\(|\[)\s*(?:y\s*\/\s*n|n\s*\/\s*y|yes\s*\/\s*no)/i.test(line)) return true;
  return false;
}

const BRAILLE_SPINNER_RE = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏◐◓◑◒⣾⣽⣻⢿⡿⣟⣯⣷]+/g;

function stripLineEdgeTelemetry(line: string): string {
  return line
    .replace(BRAILLE_SPINNER_RE, ' ')
    .replace(/(?:\s+(?:\d+h\s*\d+m(?:\s*\d+s)?|\d+m\s*\d+s|\d+(?:\.\d+)?s|\d{1,2}:\d{2}(?::\d{2})?))+$/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizePromptKey(kind: ApprovalPromptKind, matchedLines: readonly string[]): string {
  const normalized = matchedLines
    .map((line) =>
      line
        // Braille / Unicode spinners
        .replace(BRAILLE_SPINNER_RE, ' ')
        // Standalone ASCII spinner characters (avoid touching y/n or kebab-case)
        .replace(/(?:^|\s)[|/\\-](?=\s|$)/g, ' ')
        // Elapsed timers and clocks (e.g. 12s, 1m 20s, 1h 02m, 14:32:05)
        .replace(/\b\d+h\s*\d+m(?:\s*\d+s)?\b/gi, ' ')
        .replace(/\b\d+m\s*\d+s\b/gi, ' ')
        .replace(/\b\d+(?:\.\d+)?s\b/gi, ' ')
        .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase(),
    )
    .filter((line) => line.length > 0)
    .join('\n');

  return `${kind}:${normalized}`;
}

function detectApprovalMenu(lines: readonly string[]): string | null {
  const windowLines = lines.slice(-6);
  if (windowLines.length < 2) return null;

  function menuKey(matched: Set<number>): string {
    const indices = [...matched].sort((a, b) => a - b);
    const first = lines.length - windowLines.length + indices[0];
    // Codex puts the command below the question, Claude often puts it above.
    // Preserve case in paths and flags, and keep the moving cursor out of the key.
    const context = lines.slice(Math.max(0, first - 4), first)
      .filter((line) => line.startsWith('$ ') || !isTuiFooterLine(line))
      // Durations on command lines (e.g. sleep 5s) can be real arguments.
      .map((line) => line.includes('?') || line.match(BRAILLE_SPINNER_RE)
        ? stripLineEdgeTelemetry(line) : line)
      .filter(Boolean)
      .slice(-3);
    const options = indices.map((i) => windowLines[i].replace(/^[❯›>▸•]\s*/, ''));
    return [normalizePromptKey('menu', options), ...context].join('\n');
  }

  // 1. Explicit Yes + sibling No/Deny/2. option menu (Claude Code / Codex / Gemini / Antigravity)
  let yesIdx = -1;
  let yesHasCursor = false;
  for (let i = windowLines.length - 1; i >= 0; i--) {
    const line = windowLines[i];
    if (MENU_YES_LINE_RE.test(line)) {
      yesIdx = i;
      yesHasCursor = /^[❯›>▸•]/.test(line);
      break;
    }
  }
  if (yesIdx >= 0) {
    const matchedIndices = new Set<number>([yesIdx]);
    for (let i = 0; i < windowLines.length; i++) {
      if (i === yesIdx) continue;
      const line = windowLines[i];
      if (
        MENU_SIBLING_OPTION_RE.test(line) ||
        (yesHasCursor && i > yesIdx && MENU_BARE_NO_LINE_RE.test(line))
      ) {
        matchedIndices.add(i);
      }
    }
    if (matchedIndices.size >= 2) return menuKey(matchedIndices);
  }

  // 2. Explicit Allow once / Allow always / Deny menu
  let allowIdx = -1;
  for (let i = windowLines.length - 1; i >= 0; i--) {
    if (MENU_ALLOW_LINE_RE.test(windowLines[i])) {
      allowIdx = i;
      break;
    }
  }
  if (allowIdx >= 0) {
    const matchedIndices = new Set<number>([allowIdx]);
    for (let i = 0; i < windowLines.length; i++) {
      if (i === allowIdx) continue;
      if (MENU_ALLOW_SIBLING_RE.test(windowLines[i])) {
        matchedIndices.add(i);
      }
    }
    if (matchedIndices.size >= 2) return menuKey(matchedIndices);
  }

  return null;
}

export function detectApprovalPrompt(
  ansi: string,
  opts?: DetectApprovalPromptOptions,
): ApprovalPromptMatch | null {
  if (!ansi) return null;
  if (opts?.atPrompt === true) return null;

  const cleaned = stripAnsi(ansi);
  if (!cleaned) return null;

  const nonEmptyLines = cleaned
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (nonEmptyLines.length === 0) return null;

  // Fallback suppression when shell integration doesn't report atPrompt:
  // if the bottom-most line looks like an idle shell prompt, suppress stale output above it.
  if (
    opts?.inAlternateScreen !== true &&
    isIdleShellPromptLine(nonEmptyLines[nonEmptyLines.length - 1])
  ) {
    return null;
  }

  // Strip known TUI status/hint/divider footer lines from the bottom first.
  const lines = nonEmptyLines.slice();
  let strippedFooters = 0;
  while (lines.length > 0 && strippedFooters < 6 && isTuiFooterLine(lines[lines.length - 1])) {
    lines.pop();
    strippedFooters++;
  }
  if (lines.length === 0) return null;

  // Re-check idle shell prompt if only decorative dividers sat beneath it.
  if (opts?.inAlternateScreen !== true && isIdleShellPromptLine(lines[lines.length - 1])) {
    return null;
  }

  // Rule (d): Interactive AI CLI approval menus (checked before single-line confirm
  // so menus with a "Do you want to run ...?" header classify as 'menu').
  const menuKey = detectApprovalMenu(lines);
  if (menuKey) return { kind: 'menu', key: menuKey };

  // Inspect only the bottom 1-3 non-footer candidate lines for single-line prompts.
  const candidates = lines.slice(-3);

  // Rule (a): Explicit Y/N prompt at end of line.
  for (let i = candidates.length - 1; i >= 0; i--) {
    const line = candidates[i];
    if (looksLikeCodeOrQuotedText(line)) continue;
    const probe = stripLineEdgeTelemetry(line);
    if (EXPLICIT_YN_RE.test(probe)) {
      return {
        kind: 'yn',
        key: normalizePromptKey('yn', [line]),
      };
    }
  }

  // Rule (c): Explicit "Press Enter to continue" / "Hit Enter to continue".
  for (let i = candidates.length - 1; i >= 0; i--) {
    const line = candidates[i];
    if (looksLikeCodeOrQuotedText(line)) continue;
    const probe = stripLineEdgeTelemetry(line);
    if (EXPLICIT_ENTER_CONTINUE_RE.test(probe)) {
      return {
        kind: 'enter',
        key: normalizePromptKey('enter', [line]),
      };
    }
  }

  // Rule (b): Explicit confirmation question at end of line.
  for (let i = candidates.length - 1; i >= 0; i--) {
    const line = candidates[i];
    if (looksLikeCodeOrQuotedText(line)) continue;
    const probe = stripLineEdgeTelemetry(line);
    if (
      CONFIRM_END_VERB_RE.test(probe) ||
      CONFIRM_START_VERB_RE.test(probe) ||
      DO_YOU_WANT_TO_RE.test(probe)
    ) {
      return {
        kind: 'confirm',
        key: normalizePromptKey('confirm', [line]),
      };
    }
  }

  return null;
}
