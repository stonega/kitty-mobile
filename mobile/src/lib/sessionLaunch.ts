import type { BackendCapabilities, KittyInstance, KittyOSWindow, SelectedWindow } from '../types/kitty';
import type { LaunchWindowOptions } from './api';
import { formatInstanceDisplayName, getInstanceCapabilities } from './backendCapabilities.ts';

export type LaunchMode = 'tab' | 'window' | 'hsplit' | 'vsplit';
export type LaunchNoticeKey =
  | 'sessions.noticeTab'
  | 'sessions.noticeWindow'
  | 'sessions.noticeHsplit'
  | 'sessions.noticeVsplit';

export const LAUNCH_MODES: {
  id: LaunchMode;
  label: string;
  type: NonNullable<LaunchWindowOptions['type']>;
  location?: LaunchWindowOptions['location'];
  noticeKey: LaunchNoticeKey;
}[] = [
  { id: 'tab', label: 'Tab', type: 'tab', noticeKey: 'sessions.noticeTab' },
  { id: 'window', label: 'Window', type: 'os-window', noticeKey: 'sessions.noticeWindow' },
  { id: 'hsplit', label: 'Split H', type: 'window', location: 'hsplit', noticeKey: 'sessions.noticeHsplit' },
  { id: 'vsplit', label: 'Split V', type: 'window', location: 'vsplit', noticeKey: 'sessions.noticeVsplit' },
];

export function getAvailableLaunchModes(capabilities?: Partial<BackendCapabilities> | null) {
  const caps = getInstanceCapabilities(capabilities ? { capabilities } : null);
  return LAUNCH_MODES.filter((mode) => {
    if (mode.id === 'tab') return caps.tabs;
    if (mode.id === 'hsplit' || mode.id === 'vsplit') return caps.splits;
    return true;
  });
}

function activeItem<T extends { is_focused: boolean; is_active: boolean }>(items: T[]): T | undefined {
  return items.find((item) => item.is_focused) ?? items.find((item) => item.is_active) ?? items[0];
}

// The desktop may have focus in a different OS window from the one selected on mobile.
export function getLaunchTarget(instance: KittyInstance, selected?: KittyOSWindow) {
  const osWindow = selected ?? activeItem(instance.os_windows);
  const tab = osWindow && activeItem(osWindow.tabs);
  const pane = tab && activeItem(tab.windows);
  return {
    socket: instance.socket,
    name: formatInstanceDisplayName(instance.socket, instance.backend, instance.name),
    backend: instance.backend,
    capabilities: getInstanceCapabilities(instance),
    sourceWindowId: pane?.id,
    sourceWindowPid: pane?.pid,
    cwd: pane?.cwd ?? '',
  };
}

export function findLaunchedWindow(
  instances: KittyInstance[],
  socket: string,
  id: number
): SelectedWindow | null {
  const instance = instances.find((item) => item.socket === socket);
  if (!instance) return null;
  for (const osWindow of instance.os_windows) {
    for (const tab of osWindow.tabs) {
      const window = tab.windows.find((pane) => pane.id === id);
      if (window) {
        return {
          socket,
          instanceName: formatInstanceDisplayName(instance.socket, instance.backend, instance.name),
          tabTitle: tab.title,
          window,
          ...(instance.backend ? { backend: instance.backend } : {}),
          ...(instance.capabilities ? { capabilities: instance.capabilities } : {}),
        };
      }
    }
  }
  return null;
}

export const MAX_LAUNCH_COMMAND_HISTORY = 20;

export function normalizeLaunchCommandHistory(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= MAX_LAUNCH_COMMAND_HISTORY) break;
  }
  return result;
}

export function pushLaunchCommandHistory(history: string[], command: string): string[] {
  const trimmed = command.trim();
  if (!trimmed) return history;
  return [trimmed, ...history.filter((entry) => entry !== trimmed)].slice(
    0,
    MAX_LAUNCH_COMMAND_HISTORY
  );
}

export function removeLaunchCommandHistory(history: string[], command: string): string[] {
  return history.filter((entry) => entry !== command);
}

export function filterLaunchCommandHistory(history: string[], query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return history;
  const prefix: string[] = [];
  const contains: string[] = [];
  for (const item of history) {
    const lower = item.toLowerCase();
    if (lower.startsWith(q)) {
      prefix.push(item);
    } else if (lower.includes(q)) {
      contains.push(item);
    }
  }
  return [...prefix, ...contains];
}
