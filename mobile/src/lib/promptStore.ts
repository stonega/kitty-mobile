import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { prefsStore } from './prefsStore';
import { secureCollections } from './secureCollections';
import { cloneDefaultShortcuts, normalizeShortcuts, type ShortcutItem } from './shortcuts';
import {
  normalizeLaunchCommandHistory,
  pushLaunchCommandHistory,
  removeLaunchCommandHistory,
} from './sessionLaunch';
import { normalizeCustomSlashCommands, type SlashCommandItem } from './slashCommands';

export interface PromptTemplate {
  id: string;
  label: string;
  prompt: string;
  builtIn?: boolean;
}

export interface CommandHistoryEntry {
  text: string;
  ts: number;
}

export type TerminalThemeId =
  | 'kitty-sync'
  | 'github-dark'
  | 'github-light'
  | 'catppuccin-mocha'
  | 'catppuccin-latte'
  | 'tokyo-night'
  | 'solarized-dark'
  | 'solarized-light';

export const TERMINAL_THEMES: { id: TerminalThemeId; label: string; background: string }[] = [
  { id: 'kitty-sync', label: 'Kitty Sync', background: '#0d1117' },
  { id: 'github-dark', label: 'GitHub Dark', background: '#0d1117' },
  { id: 'github-light', label: 'GitHub Light', background: '#ffffff' },
  { id: 'catppuccin-mocha', label: 'Catppuccin Mocha', background: '#1e1e2e' },
  { id: 'catppuccin-latte', label: 'Catppuccin Latte', background: '#eff1f5' },
  { id: 'tokyo-night', label: 'Tokyo Night', background: '#1a1b26' },
  { id: 'solarized-dark', label: 'Solarized Dark', background: '#002b36' },
  { id: 'solarized-light', label: 'Solarized Light', background: '#fdf6e3' },
];

const VALID_THEME_IDS = new Set<string>(TERMINAL_THEMES.map((t) => t.id));

export const DEFAULT_PROMPT_TEMPLATES: PromptTemplate[] = [
  {
    id: 'builtin-continue',
    label: 'Continue',
    prompt: 'continue',
    builtIn: true,
  },
  {
    id: 'builtin-run-tests',
    label: 'Run tests & fix',
    prompt: 'run tests and fix failures',
    builtIn: true,
  },
  {
    id: 'builtin-git-status',
    label: 'Git status & diff',
    prompt: 'check git status & diff',
    builtIn: true,
  },
  {
    id: 'builtin-summarize',
    label: 'Summarize changes',
    prompt: 'summarize your changes',
    builtIn: true,
  },
  {
    id: 'builtin-fix-lint',
    label: 'Fix lint & types',
    prompt: 'fix lint and type errors',
    builtIn: true,
  },
];

const KEY_CUSTOM_TEMPLATES = 'kitty_mobile_prompt_templates';
const KEY_COMMAND_HISTORY = 'kitty_mobile_command_history';
const KEY_LAUNCH_COMMAND_HISTORY = 'kitty_mobile_launch_command_history';
const KEY_SHORTCUTS = 'kitty_mobile_shortcuts';
const KEY_CUSTOM_SLASH_COMMANDS = 'kitty_mobile_custom_slash_commands';
const KEY_TERMINAL_THEME = 'kitty_mobile_terminal_theme';
const KEY_TERMINAL_FONT_SIZE = 'kitty_mobile_terminal_font_size';
const KEY_KEEP_AWAKE = 'kitty_mobile_keep_awake';
const KEY_VOICE_FIRST = 'kitty_mobile_voice_first';
const KEY_CAPTURE_SINCE = 'kitty_mobile_capture_since';
const KEY_NOTIFICATIONS_ENABLED = 'kitty_mobile_notifications_enabled';
const MAX_HISTORY_ENTRIES = 40;

export const DEFAULT_TERMINAL_FONT_SIZE = 10;
export const MIN_TERMINAL_FONT_SIZE = 7;
export const MAX_TERMINAL_FONT_SIZE = 18;
export const TERMINAL_FONT_SIZE_PRESETS = [8, 10, 12, 14] as const;

const collections = secureCollections(SecureStore);
const collectionKeys = new Set([
  KEY_CUSTOM_TEMPLATES,
  KEY_COMMAND_HISTORY,
  KEY_LAUNCH_COMMAND_HISTORY,
  KEY_SHORTCUTS,
  KEY_CUSTOM_SLASH_COMMANDS,
]);

async function readLegacyItem(key: string): Promise<string | null> {
  try {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage.getItem(key);
      }
      return null;
    }
    if (collectionKeys.has(key)) return await collections.get(key);
    return await SecureStore.getItemAsync(key);
  } catch {
    return null;
  }
}

async function setItem(key: string, value: string): Promise<void> {
  try {
    await prefsStore.set(key, value);
  } catch {
    console.warn('Could not save preference', key);
  }
}

async function getItem(key: string): Promise<string | null> {
  try {
    return await prefsStore.getOrMigrate(key, () => readLegacyItem(key));
  } catch {
    return null;
  }
}

async function deleteItem(key: string): Promise<void> {
  try {
    await prefsStore.delete(key);
  } catch {
    console.warn('Could not remove preference', key);
  }
}

export async function loadCustomTemplates(): Promise<PromptTemplate[]> {
  const raw = await getItem(KEY_CUSTOM_TEMPLATES);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is PromptTemplate =>
        item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.label === 'string' &&
        typeof item.prompt === 'string'
    );
  } catch {
    return [];
  }
}

export async function saveCustomTemplates(templates: PromptTemplate[]): Promise<void> {
  const clean = templates
    .filter((t) => !t.builtIn)
    .map((t) => ({ id: t.id, label: t.label, prompt: t.prompt }));
  await setItem(KEY_CUSTOM_TEMPLATES, JSON.stringify(clean));
}

export async function addCustomTemplate(
  label: string,
  prompt: string
): Promise<PromptTemplate[]> {
  const trimmedPrompt = prompt.trim();
  if (!trimmedPrompt) {
    return loadCustomTemplates();
  }
  const trimmedLabel =
    label.trim() ||
    (trimmedPrompt.length > 28 ? `${trimmedPrompt.slice(0, 28)}…` : trimmedPrompt);

  const existing = await loadCustomTemplates();
  const next: PromptTemplate[] = [
    {
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      label: trimmedLabel,
      prompt: trimmedPrompt,
    },
    ...existing,
  ];
  await saveCustomTemplates(next);
  return next;
}

export async function deleteCustomTemplate(id: string): Promise<PromptTemplate[]> {
  const existing = await loadCustomTemplates();
  const next = existing.filter((t) => t.id !== id);
  await saveCustomTemplates(next);
  return next;
}

export async function loadCommandHistory(): Promise<CommandHistoryEntry[]> {
  const raw = await getItem(KEY_COMMAND_HISTORY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is CommandHistoryEntry =>
          item &&
          typeof item === 'object' &&
          typeof item.text === 'string' &&
          item.text.trim().length > 0 &&
          typeof item.ts === 'number'
      )
      .slice(0, MAX_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

export async function recordCommandHistory(text: string): Promise<CommandHistoryEntry[]> {
  const trimmed = text.trim();
  if (!trimmed) {
    return loadCommandHistory();
  }
  const existing = await loadCommandHistory();
  const deduped = existing.filter((entry) => entry.text !== trimmed);
  const next: CommandHistoryEntry[] = [
    { text: trimmed, ts: Date.now() },
    ...deduped,
  ].slice(0, MAX_HISTORY_ENTRIES);
  await setItem(KEY_COMMAND_HISTORY, JSON.stringify(next));
  return next;
}

export async function clearCommandHistory(): Promise<void> {
  await deleteItem(KEY_COMMAND_HISTORY);
}

export async function loadLaunchCommandHistory(): Promise<string[]> {
  const raw = await getItem(KEY_LAUNCH_COMMAND_HISTORY);
  if (!raw) return [];
  try {
    return normalizeLaunchCommandHistory(JSON.parse(raw));
  } catch {
    return [];
  }
}

export async function recordLaunchCommandHistory(command: string): Promise<string[]> {
  const trimmed = command.trim();
  const existing = await loadLaunchCommandHistory();
  if (!trimmed) return existing;
  const next = pushLaunchCommandHistory(existing, trimmed);
  await setItem(KEY_LAUNCH_COMMAND_HISTORY, JSON.stringify(next));
  return next;
}

export async function removeLaunchCommandHistoryItem(command: string): Promise<string[]> {
  const existing = await loadLaunchCommandHistory();
  const next = removeLaunchCommandHistory(existing, command);
  if (next.length === 0) {
    await deleteItem(KEY_LAUNCH_COMMAND_HISTORY);
  } else {
    await setItem(KEY_LAUNCH_COMMAND_HISTORY, JSON.stringify(next));
  }
  return next;
}

function parseTerminalTheme(raw: string | null): TerminalThemeId {
  if (raw && VALID_THEME_IDS.has(raw)) {
    return raw as TerminalThemeId;
  }
  return 'kitty-sync';
}

export function getTerminalThemeSync(): TerminalThemeId {
  return parseTerminalTheme(prefsStore.getSync(KEY_TERMINAL_THEME));
}

export async function loadTerminalTheme(): Promise<TerminalThemeId> {
  return parseTerminalTheme(await getItem(KEY_TERMINAL_THEME));
}

export async function saveTerminalTheme(theme: TerminalThemeId): Promise<void> {
  await setItem(KEY_TERMINAL_THEME, theme);
}

function parseTerminalFontSize(raw: string | null): number {
  if (!raw) return DEFAULT_TERMINAL_FONT_SIZE;
  const parsed = Number.parseInt(raw, 10);
  if (
    Number.isFinite(parsed) &&
    parsed >= MIN_TERMINAL_FONT_SIZE &&
    parsed <= MAX_TERMINAL_FONT_SIZE
  ) {
    return parsed;
  }
  return DEFAULT_TERMINAL_FONT_SIZE;
}

export function getTerminalFontSizeSync(): number {
  return parseTerminalFontSize(prefsStore.getSync(KEY_TERMINAL_FONT_SIZE));
}

export async function loadTerminalFontSize(): Promise<number> {
  return parseTerminalFontSize(await getItem(KEY_TERMINAL_FONT_SIZE));
}

export async function saveTerminalFontSize(size: number): Promise<void> {
  const clamped = Math.max(
    MIN_TERMINAL_FONT_SIZE,
    Math.min(MAX_TERMINAL_FONT_SIZE, Math.round(size))
  );
  await setItem(KEY_TERMINAL_FONT_SIZE, String(clamped));
}

export function getKeepAwakeSync(): boolean {
  const raw = prefsStore.getSync(KEY_KEEP_AWAKE);
  return raw === '1' || raw === 'true';
}

export async function loadKeepAwake(): Promise<boolean> {
  const raw = await getItem(KEY_KEEP_AWAKE);
  return raw === '1' || raw === 'true';
}

export async function saveKeepAwake(enabled: boolean): Promise<void> {
  await setItem(KEY_KEEP_AWAKE, enabled ? '1' : '0');
}

export function getVoiceFirstSync(): boolean {
  return prefsStore.getSync(KEY_VOICE_FIRST) === '1';
}

export async function loadVoiceFirst(): Promise<boolean> {
  return (await getItem(KEY_VOICE_FIRST)) === '1';
}

export async function saveVoiceFirst(enabled: boolean): Promise<void> {
  await setItem(KEY_VOICE_FIRST, enabled ? '1' : '0');
}

// Zero disables automatic attachments. Only the cutoff time survives a restart.
let captureSince: number | undefined;

export async function loadCaptureSince(): Promise<number> {
  if (captureSince === undefined) {
    const saved = Number(await getItem(KEY_CAPTURE_SINCE));
    captureSince ??= Number.isSafeInteger(saved) && saved > 0 ? saved : 0;
  }
  return captureSince;
}

export async function saveCaptureSince(time: number): Promise<void> {
  captureSince = time;
  await setItem(KEY_CAPTURE_SINCE, String(time));
}

export function getNotificationsEnabledSync(): boolean {
  const raw = prefsStore.getSync(KEY_NOTIFICATIONS_ENABLED);
  if (raw === null) return true;
  return raw === '1' || raw === 'true';
}

export async function loadNotificationsEnabled(): Promise<boolean> {
  const raw = await getItem(KEY_NOTIFICATIONS_ENABLED);
  if (raw === null) return true;
  return raw === '1' || raw === 'true';
}

export async function saveNotificationsEnabled(enabled: boolean): Promise<void> {
  await setItem(KEY_NOTIFICATIONS_ENABLED, enabled ? '1' : '0');
}

function parseShortcuts(raw: string | null): ShortcutItem[] {
  if (!raw) return cloneDefaultShortcuts();
  try {
    return normalizeShortcuts(JSON.parse(raw));
  } catch {
    return cloneDefaultShortcuts();
  }
}

export function getShortcutsSync(): ShortcutItem[] {
  return parseShortcuts(prefsStore.getSync(KEY_SHORTCUTS));
}

export async function loadShortcuts(): Promise<ShortcutItem[]> {
  return parseShortcuts(await getItem(KEY_SHORTCUTS));
}

export async function saveShortcuts(items: ShortcutItem[]): Promise<void> {
  await setItem(KEY_SHORTCUTS, JSON.stringify(items));
}

export async function resetShortcuts(): Promise<ShortcutItem[]> {
  await deleteItem(KEY_SHORTCUTS);
  return cloneDefaultShortcuts();
}

export async function loadCustomSlashCommands(): Promise<SlashCommandItem[]> {
  const raw = await getItem(KEY_CUSTOM_SLASH_COMMANDS);
  if (!raw) return [];
  try {
    return normalizeCustomSlashCommands(JSON.parse(raw));
  } catch {
    return [];
  }
}

export async function saveCustomSlashCommands(items: SlashCommandItem[]): Promise<void> {
  const clean = normalizeCustomSlashCommands(items).map((item) => ({
    command: item.command,
    description: item.description ?? '',
  }));
  await setItem(KEY_CUSTOM_SLASH_COMMANDS, JSON.stringify(clean));
}
