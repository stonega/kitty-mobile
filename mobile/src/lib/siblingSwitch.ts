import type { KittyInstance, SelectedWindow } from '../types/kitty';
import { formatInstanceDisplayName, isNonKittyBackend } from './backendCapabilities.ts';

export const DEFAULT_SIBLING_TTL_MS = 15_000;
export const DEFAULT_SWIPE_MIN_DX = 52;
export const DEFAULT_SWIPE_MIN_VX = 0.45;

export interface ActiveWindowRef {
  socket: string;
  windowId: number;
}

export interface SwipeGestureMetrics {
  dx: number;
  vx: number;
}

export interface SwipeSwitchThresholds {
  minDx?: number;
  minVx?: number;
}

export interface SwipeSwitchResolution {
  nextWindow: SelectedWindow;
  direction: -1 | 1;
}

export function flattenSessionWindows(
  instances: readonly KittyInstance[] | null | undefined,
): SelectedWindow[] {
  const flattened: SelectedWindow[] = [];
  for (const instance of instances || []) {
    for (const osWin of instance.os_windows || []) {
      for (const tab of osWin.tabs || []) {
        for (const win of tab.windows || []) {
          flattened.push({
            socket: instance.socket,
            instanceName: isNonKittyBackend(instance)
              ? formatInstanceDisplayName(instance.socket, instance.backend, instance.name)
              : instance.name || instance.socket,
            tabTitle: tab.title || `Tab #${tab.id}`,
            window: win,
            ...(instance.backend ? { backend: instance.backend } : {}),
            ...(instance.capabilities ? { capabilities: instance.capabilities } : {}),
          });
        }
      }
    }
  }
  return flattened;
}

export function shouldRefreshSiblings(
  list: readonly SelectedWindow[],
  active: ActiveWindowRef,
  lastFetchedAt: number,
  now: number,
  ttlMs = DEFAULT_SIBLING_TTL_MS,
): boolean {
  if (list.length < 2) return true;
  const idx = list.findIndex(
    (item) => item.socket === active.socket && item.window.id === active.windowId,
  );
  if (idx < 0) return true;
  return now - lastFetchedAt >= ttlMs;
}

export function resolveSwipeSwitch(
  list: readonly SelectedWindow[],
  active: ActiveWindowRef,
  gesture: SwipeGestureMetrics,
  thresholds?: SwipeSwitchThresholds,
): SwipeSwitchResolution | null {
  if (list.length < 2) return null;
  const idx = list.findIndex(
    (item) => item.socket === active.socket && item.window.id === active.windowId,
  );
  if (idx < 0) return null;

  const minDx = thresholds?.minDx ?? DEFAULT_SWIPE_MIN_DX;
  const minVx = thresholds?.minVx ?? DEFAULT_SWIPE_MIN_VX;
  const absDx = Math.abs(gesture.dx);
  const absVx = Math.abs(gesture.vx);
  if (absDx < minDx && absVx < minVx) return null;

  // React Native PanResponder resets dx to 0 on grant while preserving vx;
  // when a swipe triggers purely on velocity (|dx| < minDx), follow vx's sign so
  // fast flicks (including tiny opposite-sign dx jitter) resolve in the flick direction.
  const delta = absDx >= minDx ? gesture.dx : (gesture.vx !== 0 ? gesture.vx : gesture.dx);
  if (delta === 0) return null;

  const direction: -1 | 1 = delta < 0 ? 1 : -1;
  const nextIdx = idx + direction;
  if (nextIdx < 0 || nextIdx >= list.length) return null;

  return {
    nextWindow: list[nextIdx],
    direction,
  };
}
