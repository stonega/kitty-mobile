import type { KittyInstance, KittyOSWindow, SelectedWindow } from '../types/kitty';
import type { LaunchWindowOptions } from './api';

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
    name: instance.name,
    sourceWindowId: pane?.id,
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
      if (window) return { socket, instanceName: instance.name, tabTitle: tab.title, window };
    }
  }
  return null;
}
