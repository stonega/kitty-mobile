import type { KittyInstance, KittyOSWindow } from '../types/kitty';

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
