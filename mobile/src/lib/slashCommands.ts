export type SlashCommandCategory = 'session' | 'mode' | 'code' | 'tools' | 'custom';

export interface SlashCommandItem {
  command: string;
  category: SlashCommandCategory;
  descriptionKey?: string;
  description?: string;
  custom?: boolean;
}

export const BUILTIN_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  // Session & context
  { command: '/compact', category: 'session', descriptionKey: 'slash.desc.compact' },
  { command: '/clear', category: 'session', descriptionKey: 'slash.desc.clear' },
  { command: '/new', category: 'session', descriptionKey: 'slash.desc.new' },
  { command: '/resume', category: 'session', descriptionKey: 'slash.desc.resume' },
  { command: '/rewind', category: 'session', descriptionKey: 'slash.desc.rewind' },
  { command: '/context', category: 'session', descriptionKey: 'slash.desc.context' },
  { command: '/cost', category: 'session', descriptionKey: 'slash.desc.cost' },
  { command: '/export', category: 'session', descriptionKey: 'slash.desc.export' },
  { command: '/exit', category: 'session', descriptionKey: 'slash.desc.exit' },

  // Mode & model
  { command: '/plan', category: 'mode', descriptionKey: 'slash.desc.plan' },
  { command: '/model', category: 'mode', descriptionKey: 'slash.desc.model' },
  { command: '/fast', category: 'mode', descriptionKey: 'slash.desc.fast' },
  { command: '/think', category: 'mode', descriptionKey: 'slash.desc.think' },
  { command: '/permissions', category: 'mode', descriptionKey: 'slash.desc.permissions' },
  { command: '/approvals', category: 'mode', descriptionKey: 'slash.desc.approvals' },
  { command: '/sandbox', category: 'mode', descriptionKey: 'slash.desc.sandbox' },

  // Code & git
  { command: '/diff', category: 'code', descriptionKey: 'slash.desc.diff' },
  { command: '/review', category: 'code', descriptionKey: 'slash.desc.review' },
  { command: '/init', category: 'code', descriptionKey: 'slash.desc.init' },
  { command: '/memory', category: 'code', descriptionKey: 'slash.desc.memory' },
  { command: '/add-dir', category: 'code', descriptionKey: 'slash.desc.addDir' },
  { command: '/commit', category: 'code', descriptionKey: 'slash.desc.commit' },
  { command: '/pr', category: 'code', descriptionKey: 'slash.desc.pr' },
  { command: '/test', category: 'code', descriptionKey: 'slash.desc.test' },

  // Tools & config
  { command: '/status', category: 'tools', descriptionKey: 'slash.desc.status' },
  { command: '/help', category: 'tools', descriptionKey: 'slash.desc.help' },
  { command: '/config', category: 'tools', descriptionKey: 'slash.desc.config' },
  { command: '/mcp', category: 'tools', descriptionKey: 'slash.desc.mcp' },
  { command: '/agents', category: 'tools', descriptionKey: 'slash.desc.agents' },
  { command: '/hooks', category: 'tools', descriptionKey: 'slash.desc.hooks' },
  { command: '/skills', category: 'tools', descriptionKey: 'slash.desc.skills' },
  { command: '/vim', category: 'tools', descriptionKey: 'slash.desc.vim' },
  { command: '/doctor', category: 'tools', descriptionKey: 'slash.desc.doctor' },
  { command: '/login', category: 'tools', descriptionKey: 'slash.desc.login' },
  { command: '/logout', category: 'tools', descriptionKey: 'slash.desc.logout' },
  { command: '/bug', category: 'tools', descriptionKey: 'slash.desc.bug' },
] as const;

export function normalizeSlashCommandInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withoutSpaces = trimmed.replace(/\s+/g, '-');
  return withoutSpaces.startsWith('/') ? withoutSpaces : `/${withoutSpaces}`;
}

export function normalizeCustomSlashCommands(raw: unknown): SlashCommandItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: SlashCommandItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Partial<SlashCommandItem>;
    if (typeof item.command !== 'string') continue;
    const cmd = normalizeSlashCommandInput(item.command);
    if (!cmd || cmd === '/' || seen.has(cmd.toLowerCase())) continue;
    seen.add(cmd.toLowerCase());
    result.push({
      command: cmd,
      category: 'custom',
      description: typeof item.description === 'string' ? item.description.trim() : '',
      custom: true,
    });
  }
  return result;
}

export function mergeSlashCommands(custom: SlashCommandItem[]): SlashCommandItem[] {
  const seen = new Set<string>();
  const merged: SlashCommandItem[] = [];
  for (const item of custom) {
    const key = item.command.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  for (const item of BUILTIN_SLASH_COMMANDS) {
    const key = item.command.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged;
}

export function filterSlashCommands(
  items: SlashCommandItem[],
  opts: {
    category?: SlashCommandCategory | 'all';
    query?: string;
    describe?: (item: SlashCommandItem) => string;
  } = {}
): SlashCommandItem[] {
  const category = opts.category ?? 'all';
  const rawQuery = (opts.query ?? '').trim().toLowerCase();
  const normalizedQuery = rawQuery.startsWith('/') ? rawQuery.slice(1) : rawQuery;

  return items.filter((item) => {
    if (category !== 'all' && item.category !== category) return false;
    if (!normalizedQuery) return true;
    if (item.command.toLowerCase().includes(normalizedQuery)) return true;
    const desc = (opts.describe ? opts.describe(item) : item.description ?? '').toLowerCase();
    return desc.includes(normalizedQuery);
  });
}
