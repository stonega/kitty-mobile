import type { ForegroundProcess, ProgramStatus } from '../types/kitty';

export type SlashAgentId =
  | 'agy'
  | 'codex'
  | 'claude'
  | 'gemini'
  | 'opencode'
  | 'aider'
  | 'generic';

export const SLASH_AGENT_ORDER: readonly SlashAgentId[] = [
  'agy',
  'codex',
  'claude',
  'gemini',
  'opencode',
  'aider',
  'generic',
] as const;

export const SLASH_AGENT_LABELS: Record<SlashAgentId, string> = {
  agy: 'Antigravity',
  codex: 'Codex',
  claude: 'Claude',
  gemini: 'Gemini',
  opencode: 'OpenCode',
  aider: 'Aider',
  generic: 'Generic',
};

export interface TerminalAgentInput {
  programStatus?: readonly ProgramStatus[] | null;
  foregroundProcesses?: readonly ForegroundProcess[] | null;
  cmdline?: readonly string[] | null;
  title?: string | null;
}

const RUNTIME_WRAPPERS = new Set([
  'node',
  'bun',
  'bunx',
  'npx',
  'uv',
  'uvx',
  'env',
  'deno',
  'tsx',
  'ts-node',
  'python',
  'python3',
]);

const PACKAGE_DIR_MARKERS = new Set([
  'node_modules',
  'site-packages',
  'dist-packages',
  'libexec',
  'bin',
  '.npm',
  '.bun',
  '.pnpm',
  '.cache',
]);

const TITLE_FALLBACK_WRAPPERS = new Set([
  'ssh',
  'mosh',
  'mosh-client',
  'tmux',
  'screen',
  'dtach',
  'byobu',
  'zellij',
  'abduco',
  'et',
]);

function extractBasename(raw: string): string {
  const trimmed = raw.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return '';
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] ?? '';
}

function stripKnownExtension(name: string): string {
  return name.replace(/\.(?:exe|cmd|bat|sh|js|mjs|cjs|ts|mts|cts|py)$/i, '');
}

function isRuntimeWrapper(executableBase: string): boolean {
  const normalized = stripKnownExtension(executableBase).toLowerCase();
  return RUNTIME_WRAPPERS.has(normalized) || /^python\d+(?:\.\d+)*$/.test(normalized);
}

function matchAgentName(rawName: string): SlashAgentId | null {
  const normalized = stripKnownExtension(rawName.trim()).toLowerCase();
  if (!normalized) return null;
  if (normalized === 'agy' || normalized === 'antigravity' || normalized === 'antigravity-cli') {
    return 'agy';
  }
  if (normalized === 'codex' || normalized === 'codex-cli') {
    return 'codex';
  }
  if (normalized === 'claude' || normalized === 'claude-code') {
    return 'claude';
  }
  if (normalized === 'gemini' || normalized === 'gemini-cli') {
    return 'gemini';
  }
  if (normalized === 'opencode' || normalized === 'opencode-cli') {
    return 'opencode';
  }
  if (normalized === 'aider' || normalized === 'aider-chat') {
    return 'aider';
  }
  return null;
}

function matchWrappedArg(rawArg: string): SlashAgentId | null {
  const trimmed = rawArg.trim();
  if (!trimmed || trimmed.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(trimmed)) {
    return null;
  }

  // Handle versioned package specifiers like @google/gemini-cli@latest or codex@0.180.0
  const withoutVersion = trimmed.replace(/(?!^)@[^\\/]+$/, '');
  const base = extractBasename(withoutVersion);
  const direct = matchAgentName(base);
  if (direct) return direct;

  // Handle scoped npm packages (@anthropic-ai/claude-code, @google/gemini-cli, @openai/codex)
  // and runtime entrypoints inside package installation paths (e.g. .../node_modules/@anthropic-ai/claude-code/cli.js).
  const segments = withoutVersion.split(/[\\/]/).filter(Boolean);
  const isScopedPkg = withoutVersion.startsWith('@');
  const hasPackageRoot = segments.some((seg) => PACKAGE_DIR_MARKERS.has(seg.toLowerCase()));
  if (isScopedPkg || hasPackageRoot) {
    for (let i = segments.length - 1; i >= 0; i--) {
      const matched = matchAgentName(segments[i]);
      if (matched) return matched;
    }
  }

  return null;
}

function matchCmdline(cmdline: readonly string[] | null | undefined): SlashAgentId | null {
  if (!cmdline || cmdline.length === 0) return null;
  const first = cmdline[0];
  if (typeof first !== 'string' || !first.trim()) return null;

  const firstBase = extractBasename(first);
  const direct = matchAgentName(firstBase);
  if (direct) return direct;

  if (!isRuntimeWrapper(firstBase)) {
    return null;
  }

  // Inspect cmdline[1..2] (skipping flags / env assignments / nested wrappers such as `env node ...`).
  let inspected = 0;
  for (let i = 1; i < cmdline.length && inspected < 2; i++) {
    const arg = cmdline[i];
    if (typeof arg !== 'string') continue;
    const trimmed = arg.trim();
    if (!trimmed || trimmed.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(trimmed)) {
      continue;
    }
    if (isRuntimeWrapper(extractBasename(trimmed))) {
      continue;
    }
    inspected++;
    const matched = matchWrappedArg(trimmed);
    if (matched) return matched;
  }

  return null;
}

function matchProgramStatus(
  programStatus: readonly ProgramStatus[] | null | undefined,
): SlashAgentId | null {
  if (!programStatus || programStatus.length === 0) return null;
  for (const status of programStatus) {
    if (!status || typeof status.app !== 'string') continue;
    const matched = matchAgentName(status.app);
    if (matched) return matched;
  }
  return null;
}

function cmdlineHasTitleFallbackWrapper(cmdline: readonly string[] | null | undefined): boolean {
  if (!cmdline || cmdline.length === 0) return false;
  const first = cmdline[0];
  if (typeof first !== 'string' || !first.trim()) return false;
  const firstBase = stripKnownExtension(extractBasename(first)).toLowerCase();
  if (TITLE_FALLBACK_WRAPPERS.has(firstBase)) return true;

  if (firstBase === 'env' || firstBase === 'sudo') {
    for (let i = 1; i < cmdline.length; i++) {
      const arg = cmdline[i];
      if (typeof arg !== 'string') continue;
      const trimmed = arg.trim();
      if (!trimmed || trimmed.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(trimmed)) {
        continue;
      }
      const nextBase = stripKnownExtension(extractBasename(trimmed)).toLowerCase();
      return TITLE_FALLBACK_WRAPPERS.has(nextBase);
    }
  }

  return false;
}

function canUseTitleFallback(input: TerminalAgentInput): boolean {
  const fg = input.foregroundProcesses?.filter((proc) => proc?.cmdline && proc.cmdline.length > 0) ?? [];
  if (fg.length > 0) {
    return fg.some((proc) => cmdlineHasTitleFallbackWrapper(proc.cmdline));
  }
  const cmd = input.cmdline?.filter((part) => typeof part === 'string' && part.trim().length > 0) ?? [];
  if (cmd.length > 0) {
    return cmdlineHasTitleFallbackWrapper(cmd);
  }
  // No local process info available — allow non-path title fallback.
  return true;
}

function stripPathTokensFromTitle(title: string): string {
  return title
    .split(/\s+/)
    .filter((token) => !token.includes('/') && !token.includes('\\') && !token.startsWith('~'))
    .join(' ')
    .trim();
}

function matchTitle(title: string | null | undefined): SlashAgentId | null {
  if (!title) return null;
  const cleaned = stripPathTokensFromTitle(title);
  if (!cleaned) return null;
  if (/(?<![\w-])(?:antigravity(?:\s+cli|-cli)?|agy)(?![\w-])/i.test(cleaned)) return 'agy';
  if (/(?<![\w-])claude(?:\s+code|-code)?(?![\w-])/i.test(cleaned)) return 'claude';
  if (/(?<![\w-])codex(?:\s+cli|-cli)?(?![\w-])/i.test(cleaned)) return 'codex';
  if (/(?<![\w-])gemini(?:\s+cli|-cli)?(?![\w-])/i.test(cleaned)) return 'gemini';
  if (/(?<![\w-])opencode(?:\s+cli|-cli)?(?![\w-])/i.test(cleaned)) return 'opencode';
  if (/(?<![\w-])aider(?:-chat)?(?![\w-])/i.test(cleaned)) return 'aider';
  return null;
}

export function detectTerminalAgent(input: TerminalAgentInput): SlashAgentId {
  // 1. Kitty program_status[].app (highest confidence)
  const fromStatus = matchProgramStatus(input.programStatus);
  if (fromStatus) return fromStatus;

  // 2. Scan ALL foreground_processes[] so MCP child processes (bunx/node) don't shadow the agent
  if (input.foregroundProcesses && input.foregroundProcesses.length > 0) {
    for (const proc of input.foregroundProcesses) {
      const matched = matchCmdline(proc?.cmdline);
      if (matched) return matched;
    }
  }

  // 3. Window cmdline (when pane launched the CLI directly without an interactive shell)
  const fromCmdline = matchCmdline(input.cmdline);
  if (fromCmdline) return fromCmdline;

  // 4. Window title fallback (only when no local foreground process is known or inside ssh/tmux/etc.)
  if (canUseTitleFallback(input)) {
    const fromTitle = matchTitle(input.title);
    if (fromTitle) return fromTitle;
  }

  // 5. Generic fallback
  return 'generic';
}

export function isDetectedAiAgent(agent: SlashAgentId): boolean {
  return agent !== 'generic';
}
