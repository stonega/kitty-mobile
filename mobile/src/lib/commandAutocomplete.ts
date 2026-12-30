import type { SlashAgentId } from './agentDetect.ts';
import type { DirEntry } from './preview/client.ts';
import { mergeSlashCommands, type SlashCommandItem } from './slashCommands.ts';

export type AutocompleteKind = 'dir' | 'file' | 'command' | 'subcommand' | 'history' | 'slash';

export interface AutocompleteItem {
  id: string;
  kind: AutocompleteKind;
  label: string;
  nextText: string;
  continues?: boolean;
  fileKind?: string;
}

export interface PathQuery {
  dirPath: string;
  prefix: string;
  dirDisplayPrefix: string;
  dirsOnly: boolean;
  tokenStart: number;
  tokenEnd: number;
  quote: "'" | '"' | null;
  includeHidden: boolean;
}

export interface AutocompleteAnalysis {
  mode: 'none' | 'slash' | 'command' | 'subcommand' | 'path';
  commandName: string;
  tokenStart: number;
  tokenEnd: number;
  tokenRaw: string;
  tokenUnquoted: string;
  pathQuery: PathQuery | null;
}

const MAX_AUTOCOMPLETE_LENGTH = 160;

const DIR_ONLY_COMMANDS = new Set([
  'cd',
  'pushd',
  'rmdir',
  'mkdir',
  'tree',
]);

const PATH_COMMANDS = new Set([
  'ls',
  'll',
  'la',
  'l',
  'eza',
  'exa',
  'cat',
  'bat',
  'less',
  'more',
  'head',
  'tail',
  'vim',
  'nvim',
  'vi',
  'nano',
  'code',
  'cursor',
  'open',
  'xdg-open',
  'rm',
  'cp',
  'mv',
  'touch',
  'stat',
  'file',
  'wc',
  'diff',
  'chmod',
  'chown',
  'ln',
  'du',
  'find',
  'fd',
  'rg',
  'grep',
  'ag',
  'sed',
  'awk',
  'tar',
  'zip',
  'unzip',
  'gzip',
  'gunzip',
  'python',
  'python3',
  'node',
  'bun',
  'deno',
  'sh',
  'bash',
  'zsh',
  'source',
  '.',
  'go',
  'cargo',
  'rustc',
  'gcc',
  'clang',
  'make',
  'scp',
  'rsync',
  'realpath',
  'dirname',
  'basename',
  'readlink',
]);

const GIT_PATH_SUBCOMMANDS = new Set([
  'add',
  'diff',
  'checkout',
  'restore',
  'reset',
  'rm',
  'mv',
  'log',
  'blame',
  'show',
  'status',
  'apply',
]);

const COMMAND_SUBCOMMANDS: Record<string, readonly string[]> = {
  git: [
    'status', 'diff', 'add', 'commit', 'push', 'pull', 'fetch', 'checkout',
    'switch', 'branch', 'log', 'rebase', 'merge', 'reset', 'restore', 'stash',
    'cherry-pick', 'show', 'tag', 'clone', 'init', 'worktree', 'blame', 'clean',
  ],
  npm: ['run', 'test', 'install', 'ci', 'build', 'start', 'exec', 'update', 'outdated', 'audit'],
  pnpm: ['run', 'test', 'install', 'add', 'remove', 'build', 'dev', 'exec', 'dlx'],
  yarn: ['run', 'test', 'install', 'add', 'remove', 'build', 'dev'],
  bun: ['run', 'test', 'install', 'add', 'remove', 'build', 'dev', 'x'],
  docker: ['ps', 'images', 'logs', 'exec', 'run', 'build', 'compose', 'stop', 'start', 'rm', 'rmi', 'inspect', 'stats'],
  kubectl: ['get', 'describe', 'logs', 'exec', 'apply', 'delete', 'edit', 'port-forward', 'rollout', 'ctx', 'ns'],
  cargo: ['run', 'test', 'build', 'check', 'clippy', 'fmt', 'add', 'doc', 'clean'],
  go: ['test', 'run', 'build', 'vet', 'mod', 'fmt', 'get', 'install', 'doc'],
  tmux: ['ls', 'attach', 'new', 'kill-session', 'detach'],
  systemctl: ['status', 'restart', 'start', 'stop', 'reload', 'enable', 'disable', 'list-units'],
  gh: ['pr', 'issue', 'repo', 'run', 'workflow', 'auth', 'status'],
  uv: ['run', 'sync', 'add', 'remove', 'venv', 'pip', 'tool'],
};

const COMMON_COMMANDS: readonly string[] = [
  'cd', 'ls', 'll', 'pwd', 'cat', 'less', 'head', 'tail', 'mkdir', 'rm', 'cp', 'mv', 'touch',
  'find', 'fd', 'rg', 'grep', 'git', 'vim', 'nvim', 'code', 'open',
  'npm', 'npx', 'pnpm', 'yarn', 'bun', 'node', 'python3', 'pip', 'uv', 'go', 'cargo', 'make',
  'docker', 'kubectl', 'gh', 'ssh', 'scp', 'rsync', 'curl', 'wget',
  'tar', 'zip', 'unzip', 'chmod', 'chown', 'ln', 'diff', 'wc',
  'ps', 'kill', 'top', 'htop', 'df', 'du', 'tmux', 'systemctl',
  'clear', 'exit', 'which', 'env', 'export', 'echo', 'history',
  'claude', 'codex', 'gemini',
];

const COMMAND_WRAPPERS = new Set(['sudo', 'env', 'time', 'nohup', 'command']);

interface ParsedToken {
  raw: string;
  unquoted: string;
  start: number;
  end: number;
  quote: "'" | '"' | null;
}

function findActiveSegmentStart(input: string): number {
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let segmentStart = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === ';') {
      segmentStart = i + 1;
      continue;
    }
    if (ch === '&' && input[i + 1] === '&') {
      segmentStart = i + 2;
      i++;
      continue;
    }
    if (ch === '|') {
      if (input[i + 1] === '|') {
        segmentStart = i + 2;
        i++;
      } else {
        segmentStart = i + 1;
      }
    }
  }
  return segmentStart;
}

function tokenizeSegment(input: string, segmentStart: number): {
  tokens: ParsedToken[];
  trailingSpace: boolean;
} {
  const tokens: ParsedToken[] = [];
  let i = segmentStart;
  const len = input.length;

  while (i < len && /\s/.test(input[i])) i++;
  if (i >= len) {
    return { tokens, trailingSpace: false };
  }

  let trailingSpace = false;
  while (i < len) {
    const start = i;
    let quote: "'" | '"' | null = null;
    let prefixQuote: "'" | '"' | null = null;
    let escaped = false;
    let unquoted = '';

    if (input[i] === "'" || input[i] === '"') {
      prefixQuote = input[i] as "'" | '"';
    }

    while (i < len) {
      const ch = input[i];
      // Completion keeps the raw path through the last slash. Remember whether
      // that prefix leaves a quote open, even if the user has since closed it.
      if (ch === '/') prefixQuote = quote;
      if (escaped) {
        unquoted += ch;
        escaped = false;
        i++;
        continue;
      }
      if (quote === "'") {
        if (ch === "'") {
          quote = null;
        } else {
          unquoted += ch;
        }
        i++;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        i++;
        continue;
      }
      if (quote === '"') {
        if (ch === '"') {
          quote = null;
        } else {
          unquoted += ch;
        }
        i++;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        i++;
        continue;
      }
      if (/\s/.test(ch)) {
        break;
      }
      unquoted += ch;
      i++;
    }

    tokens.push({
      raw: input.slice(start, i),
      unquoted,
      start,
      end: i,
      quote: prefixQuote,
    });

    let sawSpace = false;
    while (i < len && /\s/.test(input[i])) {
      sawSpace = true;
      i++;
    }
    trailingSpace = sawSpace && i >= len;
  }

  return { tokens, trailingSpace };
}

function isEnvAssignment(word: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(word);
}

function splitPathToken(raw: string, unquoted: string, quote: "'" | '"' | null): {
  dirPath: string;
  prefix: string;
  dirDisplayPrefix: string;
  quote: PathQuery['quote'];
} {
  const lastSlash = unquoted.lastIndexOf('/');
  if (lastSlash < 0) {
    return { dirPath: '', prefix: unquoted, dirDisplayPrefix: '', quote };
  }

  const beforeSlash = unquoted.slice(0, lastSlash);
  const prefix = unquoted.slice(lastSlash + 1);

  let dirPath: string;
  if (beforeSlash === '') {
    dirPath = '/';
  } else if (beforeSlash === '~') {
    dirPath = '~';
  } else if (beforeSlash === '.') {
    dirPath = '';
  } else {
    dirPath = beforeSlash;
  }

  // Reconstruct the display prefix before the final basename, preserving user's raw prefix style.
  const rawLastSlash = raw.lastIndexOf('/');
  let dirDisplayPrefix = raw.slice(0, rawLastSlash + 1);
  const first = raw[rawLastSlash + 1];
  if (!quote && (first === '"' || first === "'")) {
    // A quoted basename after an unquoted parent, e.g. src/"My.
    dirDisplayPrefix += first;
    quote = first;
  }

  return { dirPath, prefix, dirDisplayPrefix, quote };
}

function looksLikePathToken(unquoted: string, isFirstToken: boolean): boolean {
  if (!unquoted) return false;
  if (unquoted === '~' || unquoted === '..' || unquoted === '.') return true;
  if (unquoted.startsWith('./') || unquoted.startsWith('../') || unquoted.startsWith('~/')) {
    return true;
  }
  if (unquoted.startsWith('/')) {
    // A single leading slash in the first token (e.g. "/co") is a slash command, not a filesystem path.
    return !isFirstToken || unquoted.indexOf('/', 1) >= 0;
  }
  return unquoted.includes('/');
}

export function escapeShellPath(name: string, quote: "'" | '"' | null): string {
  if (quote === "'") {
    return name.replace(/'/g, "'\\''");
  }
  if (quote === '"') {
    return name.replace(/(["\\$`])/g, '\\$1');
  }
  return name.replace(/([\s'"\\$`!&|;<>(){}*?[\]#~])/g, '\\$1');
}

export function analyzeCommandInput(input: string): AutocompleteAnalysis {
  const empty: AutocompleteAnalysis = {
    mode: 'none',
    commandName: '',
    tokenStart: input.length,
    tokenEnd: input.length,
    tokenRaw: '',
    tokenUnquoted: '',
    pathQuery: null,
  };

  if (!input || input.length > MAX_AUTOCOMPLETE_LENGTH || input.includes('\n') || input.includes('\r')) {
    return empty;
  }
  if (!input.trim()) {
    return empty;
  }

  // Slash commands at the very start of the prompt (single word or command + subcommand like "/swarm b").
  const trimmedStart = input.trimStart();
  if (
    trimmedStart.startsWith('/') &&
    trimmedStart.indexOf('/', 1) < 0 &&
    (!/\s/.test(trimmedStart) || /^\/[a-z0-9_-]+\s+[a-z0-9_-]*$/i.test(trimmedStart))
  ) {
    const start = input.length - trimmedStart.length;
    return {
      mode: 'slash',
      commandName: '',
      tokenStart: start,
      tokenEnd: input.length,
      tokenRaw: trimmedStart,
      tokenUnquoted: trimmedStart,
      pathQuery: null,
    };
  }

  const segmentStart = findActiveSegmentStart(input);
  const { tokens, trailingSpace } = tokenizeSegment(input, segmentStart);

  if (tokens.length === 0) {
    return empty;
  }

  const completedTokens = trailingSpace ? tokens : tokens.slice(0, -1);
  const current: ParsedToken = trailingSpace
    ? { raw: '', unquoted: '', start: input.length, end: input.length, quote: null }
    : tokens[tokens.length - 1];

  // Skip leading env assignments and wrappers (sudo, env, ...) to locate the real command.
  let cmdIndex = 0;
  while (
    cmdIndex < completedTokens.length &&
    (isEnvAssignment(completedTokens[cmdIndex].unquoted) ||
      COMMAND_WRAPPERS.has(completedTokens[cmdIndex].unquoted.toLowerCase()))
  ) {
    cmdIndex++;
  }

  if (cmdIndex >= completedTokens.length) {
    // Still typing the command word itself.
    if (looksLikePathToken(current.unquoted, true)) {
      const split = splitPathToken(current.raw, current.unquoted, current.quote);
      return {
        mode: 'path',
        commandName: '',
        tokenStart: current.start,
        tokenEnd: current.end,
        tokenRaw: current.raw,
        tokenUnquoted: current.unquoted,
        pathQuery: {
          ...split,
          dirsOnly: false,
          tokenStart: current.start,
          tokenEnd: current.end,
          includeHidden: split.prefix.startsWith('.'),
        },
      };
    }
    return {
      mode: 'command',
      commandName: '',
      tokenStart: current.start,
      tokenEnd: current.end,
      tokenRaw: current.raw,
      tokenUnquoted: current.unquoted,
      pathQuery: null,
    };
  }

  const commandName = completedTokens[cmdIndex].unquoted.toLowerCase();
  const argTokens = completedTokens.slice(cmdIndex + 1);
  const nonFlagArgs = argTokens.filter((t) => !t.unquoted.startsWith('-'));
  const isFlag = current.unquoted.startsWith('-') && !current.unquoted.includes('/');

  // Subcommand completion (e.g. "git ch", "docker ", "npm r").
  if (!isFlag && nonFlagArgs.length === 0 && COMMAND_SUBCOMMANDS[commandName]) {
    if (!looksLikePathToken(current.unquoted, false)) {
      return {
        mode: 'subcommand',
        commandName,
        tokenStart: current.start,
        tokenEnd: current.end,
        tokenRaw: current.raw,
        tokenUnquoted: current.unquoted,
        pathQuery: null,
      };
    }
  }

  // Determine whether this argument position should complete filesystem paths.
  const isDirOnly = DIR_ONLY_COMMANDS.has(commandName);
  const isGitPath =
    commandName === 'git' &&
    nonFlagArgs.length >= 1 &&
    GIT_PATH_SUBCOMMANDS.has(nonFlagArgs[0].unquoted.toLowerCase());
  const isPathCommand = isDirOnly || PATH_COMMANDS.has(commandName) || isGitPath;
  const explicitPath = looksLikePathToken(current.unquoted, false);

  if ((!isFlag && isPathCommand) || explicitPath) {
    const split = splitPathToken(current.raw, current.unquoted, current.quote);
    return {
      mode: 'path',
      commandName,
      tokenStart: current.start,
      tokenEnd: current.end,
      tokenRaw: current.raw,
      tokenUnquoted: current.unquoted,
      pathQuery: {
        ...split,
        dirsOnly: isDirOnly,
        tokenStart: current.start,
        tokenEnd: current.end,
        includeHidden: split.prefix.startsWith('.'),
      },
    };
  }

  return {
    mode: 'none',
    commandName,
    tokenStart: current.start,
    tokenEnd: current.end,
    tokenRaw: current.raw,
    tokenUnquoted: current.unquoted,
    pathQuery: null,
  };
}

export function getInlineSlashQuery(input: string, commands: readonly SlashCommandItem[]): string {
  if (!input.trimStart().startsWith('/')) return '';
  const analysis = analyzeCommandInput(input);
  if (analysis.mode !== 'slash') return '';

  const query = analysis.tokenRaw.replace(/\s+/g, ' ');
  const lower = query.toLowerCase();
  // An exact selection or the start of arguments restores the full panel.
  if (commands.some((item) => item.command.toLowerCase() === lower)) return '';
  if (lower.includes(' ') && !commands.some((item) =>
    item.command.toLowerCase().startsWith(lower) ||
    item.aliases?.some((alias) => alias.toLowerCase().startsWith(lower))
  )) return '';
  return query;
}

function scoreMatch(candidate: string, prefix: string): number {
  if (!prefix) return 1;
  if (candidate.startsWith(prefix)) return 3;
  const lowerCand = candidate.toLowerCase();
  const lowerPref = prefix.toLowerCase();
  if (lowerCand.startsWith(lowerPref)) return 2;
  if (lowerCand.includes(lowerPref)) return 1;
  return 0;
}

function replaceSlice(input: string, start: number, end: number, replacement: string): string {
  return input.slice(0, start) + replacement + input.slice(end);
}

export function buildPathSuggestions(
  input: string,
  query: PathQuery,
  entries: readonly DirEntry[],
  limit = 16,
): AutocompleteItem[] {
  const results: AutocompleteItem[] = [];
  const prefix = query.prefix;
  const quote = query.quote ?? '';
  const displayPrefix = query.dirDisplayPrefix || quote;
  const complete = (name: string, directory: boolean) =>
    replaceSlice(input, query.tokenStart, query.tokenEnd,
      `${displayPrefix}${name}${directory ? '/' : ''}${quote}`);

  // Quick shortcuts for "..", ".", and "~" before a trailing slash is typed.
  if (!query.dirDisplayPrefix) {
    const shortcut = (name: string) => results.push({
      id: `path:${name}/`,
      kind: 'dir',
      label: `${name}/`,
      nextText: complete(name, true),
      continues: true,
    });
    if (prefix === '~') shortcut('~');
    if (prefix === '..' || prefix === '.') shortcut('..');
    if (prefix === '.') shortcut('.');
  }

  const scored: { entry: DirEntry; score: number }[] = [];
  for (const entry of entries) {
    if (query.dirsOnly && !entry.is_dir) continue;
    if (!query.includeHidden && entry.name.startsWith('.')) continue;
    const score = scoreMatch(entry.name, prefix);
    if (score <= 0) continue;
    scored.push({ entry, score });
  }

  scored.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    if (a.entry.is_dir !== b.entry.is_dir) return a.entry.is_dir ? -1 : 1;
    const la = a.entry.name.toLowerCase();
    const lb = b.entry.name.toLowerCase();
    if (la !== lb) return la < lb ? -1 : 1;
    return a.entry.name < b.entry.name ? -1 : a.entry.name > b.entry.name ? 1 : 0;
  });

  for (const { entry } of scored) {
    if (results.length >= limit) break;
    const escaped = escapeShellPath(entry.name, query.quote);
    const nextText = complete(escaped, entry.is_dir);
    results.push({
      id: `path:${entry.path || entry.name}`,
      kind: entry.is_dir ? 'dir' : 'file',
      label: entry.is_dir ? `${entry.name}/` : entry.name,
      nextText,
      continues: entry.is_dir,
      fileKind: entry.kind,
    });
  }

  return results;
}

export function buildLocalSuggestions(
  input: string,
  analysis: AutocompleteAnalysis,
  opts: {
    history: readonly string[];
    slashCommands?: readonly SlashCommandItem[];
    customSlashCommands?: readonly SlashCommandItem[];
    agentId?: SlashAgentId;
    limit?: number;
  },
): AutocompleteItem[] {
  const limit = opts.limit ?? 12;
  const results: AutocompleteItem[] = [];
  const seen = new Set<string>();
  const add = (item: AutocompleteItem) => {
    if (results.length >= limit || seen.has(item.nextText) || item.nextText === input) return;
    seen.add(item.nextText);
    results.push(item);
  };

  if (analysis.mode === 'slash') {
    const slashCommands =
      opts.slashCommands ??
      mergeSlashCommands(opts.customSlashCommands ?? [], opts.agentId);
    const q = analysis.tokenUnquoted.toLowerCase();
    for (const item of slashCommands) {
      if (results.length >= limit) break;
      if (item.command.toLowerCase().startsWith(q)) {
        const replacement = item.takesArgs ? `${item.command} ` : item.command;
        add({
          id: `slash:${item.command}`,
          kind: 'slash',
          label: item.command,
          nextText: replaceSlice(input, analysis.tokenStart, analysis.tokenEnd, replacement),
          ...(item.takesArgs ? { continues: true } : {}),
        });
      }
    }
    for (const item of slashCommands) {
      if (results.length >= limit) break;
      if (!item.aliases) continue;
      for (const alias of item.aliases) {
        if (results.length >= limit) break;
        if (alias.toLowerCase().startsWith(q)) {
          const replacement = item.takesArgs ? `${alias} ` : alias;
          add({
            id: `slash:alias:${alias}`,
            kind: 'slash',
            label: alias,
            nextText: replaceSlice(input, analysis.tokenStart, analysis.tokenEnd, replacement),
            ...(item.takesArgs ? { continues: true } : {}),
          });
        }
      }
    }
    return results;
  }

  const trimmed = input.trimStart();
  const leadingSpaces = input.slice(0, input.length - trimmed.length);
  const lowerTrimmed = trimmed.toLowerCase();

  const matchingHistory = (): AutocompleteItem[] => {
    if (!trimmed) return [];
    const out: AutocompleteItem[] = [];
    for (const entry of opts.history) {
      if (out.length >= 4) break;
      const clean = entry.trim();
      if (!clean || clean.includes('\n')) continue;
      if (clean.toLowerCase() === lowerTrimmed) continue;
      if (clean.toLowerCase().startsWith(lowerTrimmed)) {
        out.push({
          id: `history:${clean}`,
          kind: 'history',
          label: clean,
          nextText: leadingSpaces + clean,
        });
      }
    }
    return out;
  };

  if (analysis.mode === 'subcommand') {
    const subcommands = COMMAND_SUBCOMMANDS[analysis.commandName] ?? [];
    const prefix = analysis.tokenUnquoted.toLowerCase();
    for (const sub of subcommands) {
      if (!prefix || sub.startsWith(prefix)) {
        add({
          id: `sub:${analysis.commandName}:${sub}`,
          kind: 'subcommand',
          label: sub,
          nextText: replaceSlice(input, analysis.tokenStart, analysis.tokenEnd, `${sub} `),
          continues: true,
        });
      }
    }
    for (const h of matchingHistory()) add(h);
    return results;
  }

  if (analysis.mode === 'command') {
    const prefix = analysis.tokenUnquoted.toLowerCase();
    for (const h of matchingHistory()) add(h);
    if (prefix.length >= 1) {
      for (const cmd of COMMON_COMMANDS) {
        if (cmd.startsWith(prefix)) {
          add({
            id: `cmd:${cmd}`,
            kind: 'command',
            label: cmd,
            nextText: replaceSlice(input, analysis.tokenStart, analysis.tokenEnd, `${cmd} `),
            continues: true,
          });
        }
      }
    }
    return results;
  }

  // For 'path' or 'none', only offer exact-prefix command history matches.
  if (trimmed.length >= 2) {
    for (const h of matchingHistory()) add(h);
  }
  return results;
}

export function mergeSuggestions(
  pathItems: readonly AutocompleteItem[],
  localItems: readonly AutocompleteItem[],
  limit = 16,
): AutocompleteItem[] {
  const results: AutocompleteItem[] = [];
  const seen = new Set<string>();
  const push = (item: AutocompleteItem) => {
    if (results.length >= limit || seen.has(item.nextText)) return;
    seen.add(item.nextText);
    results.push(item);
  };

  for (const item of pathItems) push(item);
  for (const item of localItems) push(item);
  return results;
}
