export type ShortcutAccent = 'default' | 'primary' | 'danger';
export type ShortcutActionType = 'key' | 'text' | 'numpad';
export type ShortcutGroup = 'primary' | 'extra';

export interface ShortcutItem {
  id: string;
  label: string;
  type: ShortcutActionType;
  keySpec?: string;
  text?: string;
  submit?: boolean;
  accent?: ShortcutAccent;
  group: ShortcutGroup;
  enabled: boolean;
  builtIn?: boolean;
}

export const KEY_MODIFIERS = ['ctrl', 'alt', 'shift', 'super'] as const;
export type KeyModifier = (typeof KEY_MODIFIERS)[number];

export const COMMON_KEYS: { label: string; spec: string }[] = [
  { label: 'Enter', spec: 'enter' },
  { label: 'Esc', spec: 'escape' },
  { label: 'Tab', spec: 'tab' },
  { label: 'Space', spec: 'space' },
  { label: 'Bksp', spec: 'backspace' },
  { label: 'Del', spec: 'delete' },
  { label: '↑', spec: 'up' },
  { label: '↓', spec: 'down' },
  { label: '←', spec: 'left' },
  { label: '→', spec: 'right' },
  { label: 'Home', spec: 'home' },
  { label: 'End', spec: 'end' },
  { label: 'PgUp', spec: 'page_up' },
  { label: 'PgDn', spec: 'page_down' },
];

export const DEFAULT_SHORTCUTS: ShortcutItem[] = [
  { id: 'builtin-enter', label: 'Enter', type: 'key', keySpec: 'enter', accent: 'primary', group: 'primary', enabled: true, builtIn: true },
  { id: 'builtin-esc', label: 'Esc', type: 'key', keySpec: 'escape', accent: 'danger', group: 'primary', enabled: true, builtIn: true },
  { id: 'builtin-ctrl-c', label: 'Ctrl+C', type: 'key', keySpec: 'ctrl+c', accent: 'danger', group: 'primary', enabled: true, builtIn: true },
  { id: 'builtin-numpad', label: '123', type: 'numpad', accent: 'primary', group: 'primary', enabled: true, builtIn: true },
  { id: 'builtin-tab', label: 'Tab', type: 'key', keySpec: 'tab', group: 'primary', enabled: true, builtIn: true },
  { id: 'builtin-ctrl-u', label: 'Ctrl+U', type: 'key', keySpec: 'ctrl+u', group: 'primary', enabled: true, builtIn: true },
  { id: 'builtin-up', label: '↑', type: 'key', keySpec: 'up', group: 'primary', enabled: true, builtIn: true },
  { id: 'builtin-down', label: '↓', type: 'key', keySpec: 'down', group: 'primary', enabled: true, builtIn: true },
  { id: 'builtin-alt-up', label: 'Alt+↑', type: 'key', keySpec: 'alt+up', group: 'primary', enabled: true, builtIn: true },
  { id: 'builtin-alt-down', label: 'Alt+↓', type: 'key', keySpec: 'alt+down', group: 'primary', enabled: true, builtIn: true },
  { id: 'builtin-left', label: '←', type: 'key', keySpec: 'left', group: 'primary', enabled: true, builtIn: true },
  { id: 'builtin-right', label: '→', type: 'key', keySpec: 'right', group: 'primary', enabled: true, builtIn: true },
  { id: 'builtin-ctrl-d', label: 'Ctrl+D', type: 'key', keySpec: 'ctrl+d', group: 'primary', enabled: true, builtIn: true },
  { id: 'builtin-y', label: 'y', type: 'text', text: 'y', submit: false, group: 'primary', enabled: true, builtIn: true },
  { id: 'builtin-n', label: 'n', type: 'text', text: 'n', submit: false, group: 'primary', enabled: true, builtIn: true },
  { id: 'builtin-space', label: 'Space', type: 'key', keySpec: 'space', group: 'primary', enabled: true, builtIn: true },

  { id: 'builtin-shift-tab', label: 'Shift+Tab', type: 'key', keySpec: 'shift+tab', group: 'extra', enabled: true, builtIn: true },
  { id: 'builtin-ctrl-l', label: 'Ctrl+L', type: 'key', keySpec: 'ctrl+l', group: 'extra', enabled: true, builtIn: true },
  { id: 'builtin-ctrl-a', label: 'Ctrl+A', type: 'key', keySpec: 'ctrl+a', group: 'extra', enabled: true, builtIn: true },
  { id: 'builtin-ctrl-e', label: 'Ctrl+E', type: 'key', keySpec: 'ctrl+e', group: 'extra', enabled: true, builtIn: true },
  { id: 'builtin-ctrl-r', label: 'Ctrl+R', type: 'key', keySpec: 'ctrl+r', group: 'extra', enabled: true, builtIn: true },
  { id: 'builtin-ctrl-z', label: 'Ctrl+Z', type: 'key', keySpec: 'ctrl+z', group: 'extra', enabled: true, builtIn: true },
  { id: 'builtin-pgup', label: 'PgUp', type: 'key', keySpec: 'page_up', group: 'extra', enabled: true, builtIn: true },
  { id: 'builtin-pgdn', label: 'PgDn', type: 'key', keySpec: 'page_down', group: 'extra', enabled: true, builtIn: true },
  { id: 'builtin-home', label: 'Home', type: 'key', keySpec: 'home', group: 'extra', enabled: true, builtIn: true },
  { id: 'builtin-end', label: 'End', type: 'key', keySpec: 'end', group: 'extra', enabled: true, builtIn: true },
];

export function cloneDefaultShortcuts(): ShortcutItem[] {
  return DEFAULT_SHORTCUTS.map((item) => ({ ...item }));
}

export function normalizeShortcuts(raw: unknown): ShortcutItem[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return cloneDefaultShortcuts();
  }
  const seen = new Set<string>();
  const valid: ShortcutItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Partial<ShortcutItem>;
    if (typeof item.id !== 'string' || !item.id.trim() || seen.has(item.id)) continue;
    const type: ShortcutActionType =
      item.type === 'numpad' || item.type === 'text' || item.type === 'key'
        ? item.type
        : item.keySpec
          ? 'key'
          : 'text';
    const keySpec = typeof item.keySpec === 'string' ? item.keySpec.trim() : undefined;
    const text = typeof item.text === 'string' ? item.text : undefined;
    if (type === 'key' && !keySpec) continue;
    if (type === 'text' && !text) continue;
    const label = typeof item.label === 'string' && item.label.trim()
      ? item.label.trim()
      : type === 'numpad'
        ? '123'
        : type === 'key'
          ? formatKeySpecLabel(keySpec || '')
          : (text || '').slice(0, 16);
    const group: ShortcutGroup = item.group === 'extra' ? 'extra' : 'primary';
    const accent: ShortcutAccent | undefined =
      item.accent === 'primary' || item.accent === 'danger' ? item.accent : undefined;

    seen.add(item.id);
    valid.push({
      id: item.id,
      label,
      type,
      ...(type === 'key' ? { keySpec } : {}),
      ...(type === 'text' ? { text, submit: Boolean(item.submit) } : {}),
      ...(accent ? { accent } : {}),
      group,
      enabled: item.enabled !== false,
      ...(item.builtIn ? { builtIn: true } : {}),
    });
  }
  return valid.length > 0 ? valid : cloneDefaultShortcuts();
}

export function formatKeySpecLabel(spec: string): string {
  const { modifiers, baseKey } = splitKeySpec(spec);
  const parts = [...modifiers, ...(baseKey ? [baseKey] : [])];
  if (parts.length === 0) return '';
  const pretty: Record<string, string> = {
    ctrl: 'Ctrl',
    alt: 'Alt',
    shift: 'Shift',
    super: 'Super',
    enter: 'Enter',
    escape: 'Esc',
    tab: 'Tab',
    space: 'Space',
    backspace: 'Bksp',
    delete: 'Del',
    up: '↑',
    down: '↓',
    left: '←',
    right: '→',
    page_up: 'PgUp',
    page_down: 'PgDn',
    home: 'Home',
    end: 'End',
  };
  return parts
    .map((part) => {
      const lower = part.toLowerCase();
      if (pretty[lower]) return pretty[lower];
      return part.length === 1 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1);
    })
    .join('+');
}

export function composeKeySpec(modifiers: KeyModifier[], baseKey: string): string {
  const parsed = splitKeySpec(baseKey);
  if (!parsed.baseKey) return '';
  const combined = new Set<KeyModifier>([...modifiers, ...parsed.modifiers]);
  const ordered = KEY_MODIFIERS.filter((m) => combined.has(m));
  return [...ordered, parsed.baseKey].join('+');
}

export function splitKeySpec(spec: string): { modifiers: KeyModifier[]; baseKey: string } {
  const trimmed = spec.trim();
  if (!trimmed) {
    return { modifiers: [], baseKey: '' };
  }
  if (trimmed === '+') {
    return { modifiers: [], baseKey: '+' };
  }
  // Preserve a literal '+' key at the end (e.g. "ctrl++", "ctrl + +", "++").
  const hasTrailingPlus = /\+\s*\+$/.test(trimmed);
  const body = hasTrailingPlus ? trimmed.replace(/\s*\+\s*\+$/, '') : trimmed;
  const parts = body
    .split('+')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const modifiers: KeyModifier[] = [];
  const rest: string[] = [];
  for (const part of parts) {
    if ((KEY_MODIFIERS as readonly string[]).includes(part)) {
      const mod = part as KeyModifier;
      if (!modifiers.includes(mod)) modifiers.push(mod);
    } else {
      rest.push(part);
    }
  }
  if (hasTrailingPlus) {
    rest.push('+');
  }
  return { modifiers, baseKey: rest.join('+') };
}

export function reorderWithinGroup(
  items: ShortcutItem[],
  group: ShortcutGroup,
  fromIndex: number,
  toIndex: number
): ShortcutItem[] {
  const groupIndices: number[] = [];
  for (let i = 0; i < items.length; i++) {
    if (items[i].group === group) groupIndices.push(i);
  }
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= groupIndices.length ||
    toIndex >= groupIndices.length ||
    fromIndex === toIndex
  ) {
    return items;
  }

  const groupItems = groupIndices.map((idx) => items[idx]);
  const [moved] = groupItems.splice(fromIndex, 1);
  groupItems.splice(toIndex, 0, moved);

  const next = [...items];
  for (let i = 0; i < groupIndices.length; i++) {
    next[groupIndices[i]] = groupItems[i];
  }
  return next;
}

export function moveShortcutToGroup(
  items: ShortcutItem[],
  id: string,
  targetGroup: ShortcutGroup
): ShortcutItem[] {
  const idx = items.findIndex((item) => item.id === id);
  if (idx === -1 || items[idx].group === targetGroup) return items;
  const updated: ShortcutItem = { ...items[idx], group: targetGroup };
  const without = items.filter((item) => item.id !== id);
  // Place at the end of the target group.
  let insertAt = without.length;
  for (let i = without.length - 1; i >= 0; i--) {
    if (without[i].group === targetGroup) {
      insertAt = i + 1;
      break;
    }
  }
  without.splice(insertAt, 0, updated);
  return without;
}

export function createCustomShortcut(input: {
  label: string;
  type: ShortcutActionType;
  keySpec?: string;
  text?: string;
  submit?: boolean;
  accent?: ShortcutAccent;
  group: ShortcutGroup;
}): ShortcutItem | null {
  const keySpec = input.keySpec?.trim();
  const text = input.text ?? '';
  if (input.type === 'key' && !keySpec) return null;
  if (input.type === 'text' && !text) return null;

  const fallbackLabel =
    input.type === 'numpad'
      ? '123'
      : input.type === 'key'
        ? formatKeySpecLabel(keySpec || '')
        : text.trim().slice(0, 16) || text.slice(0, 16);
  const label = input.label.trim() || fallbackLabel;
  if (!label) return null;

  return {
    id: `custom-shortcut-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    label,
    type: input.type,
    ...(input.type === 'key' ? { keySpec } : {}),
    ...(input.type === 'text' ? { text, submit: Boolean(input.submit) } : {}),
    ...(input.accent && input.accent !== 'default' ? { accent: input.accent } : {}),
    group: input.group,
    enabled: true,
    builtIn: false,
  };
}
