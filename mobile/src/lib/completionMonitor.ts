import type { KittyInstance, KittyWindow, SelectedWindow } from '../types/kitty';

export interface CompletionAlert {
  key: string;
  title: string;
  selected: SelectedWindow;
}

export function getWindowTrackingKey(socket: string, windowId: number): string {
  return `${socket}::${windowId}`;
}

export function isWindowRunning(win: KittyWindow): boolean {
  const state = (win.program_status?.[0]?.state || '').toLowerCase();
  return (
    win.status === 'running' ||
    state === 'running' ||
    state === 'busy' ||
    state === 'working' ||
    state === 'thinking'
  );
}

export function detectCompletedWindows(
  prevRunning: Map<string, boolean> | null,
  instances: KittyInstance[],
  activeWindowKey: string | null = null
): {
  nextRunning: Map<string, boolean>;
  completed: CompletionAlert[];
} {
  const nextRunning = new Map<string, boolean>();
  const completed: CompletionAlert[] = [];

  for (const inst of instances) {
    for (const osw of inst.os_windows) {
      for (const tab of osw.tabs) {
        for (const win of tab.windows) {
          const key = getWindowTrackingKey(inst.socket, win.id);
          const running = isWindowRunning(win);
          nextRunning.set(key, running);

          if (
            prevRunning !== null &&
            prevRunning.get(key) === true &&
            !running &&
            key !== activeWindowKey
          ) {
            completed.push({
              key,
              title: win.title || tab.title || `Window #${win.id}`,
              selected: {
                socket: inst.socket,
                instanceName: inst.name,
                tabTitle: tab.title,
                window: win,
              },
            });
          }
        }
      }
    }
  }

  return { nextRunning, completed };
}
