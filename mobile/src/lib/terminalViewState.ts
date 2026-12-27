export const MAX_WATCHDOG_REMOUNTS = 2;
export const MAX_ERROR_REMOUNTS = 2;

export interface TerminalViewState {
  readyGen: number;
  webviewKey: number;
  lastBootId: string | null;
  watchdogRemounts: number;
  errorRemounts: number;
}

export function createInitialTerminalViewState(): TerminalViewState {
  return {
    readyGen: 0,
    webviewKey: 0,
    lastBootId: null,
    watchdogRemounts: 0,
    errorRemounts: 0,
  };
}

/**
 * Process a `{ type: 'ready', bootId }` message from the xterm WebView.
 *
 * - If `bootId` matches `state.lastBootId` (and the WebView is already ready),
 *   returns `state` unchanged so duplicate startup / `load` / `onLoadEnd` pings
 *   do not double-render.
 * - If `bootId` is new (or missing/null fallback), updates `lastBootId`,
 *   increments `readyGen`, and resets `watchdogRemounts` and `errorRemounts`.
 */
export function handleReadyMessage(
  state: TerminalViewState,
  bootId?: string | null,
): TerminalViewState {
  const normalizedBootId =
    typeof bootId === 'string' && bootId.length > 0 ? bootId : null;

  if (
    normalizedBootId !== null &&
    state.readyGen > 0 &&
    normalizedBootId === state.lastBootId
  ) {
    return state;
  }

  return {
    readyGen: state.readyGen + 1,
    webviewKey: state.webviewKey,
    lastBootId: normalizedBootId,
    watchdogRemounts: 0,
    errorRemounts: 0,
  };
}

/**
 * Recover from a dead WebView renderer/content process (`onRenderProcessGone`,
 * `onContentProcessDidTerminate`) by resetting readiness and bumping
 * `webviewKey` to force a clean WebView remount.
 */
export function handleProcessTerminated(
  state: TerminalViewState,
): TerminalViewState {
  return {
    readyGen: 0,
    webviewKey: state.webviewKey + 1,
    lastBootId: null,
    watchdogRemounts: 0,
    errorRemounts: 0,
  };
}

/**
 * Recover from a WebView `onError` event by remounting, bounded by
 * `maxRemounts` consecutive errors (reset once `handleReadyMessage` succeeds)
 * so repeated load errors on mount cannot trigger an infinite remount loop.
 */
export function handleLoadError(
  state: TerminalViewState,
  maxRemounts: number = MAX_ERROR_REMOUNTS,
): TerminalViewState {
  if (state.errorRemounts >= maxRemounts) {
    if (state.readyGen === 0 && state.lastBootId === null) {
      return state;
    }
    return {
      ...state,
      readyGen: 0,
      lastBootId: null,
    };
  }
  return {
    readyGen: 0,
    webviewKey: state.webviewKey + 1,
    lastBootId: null,
    watchdogRemounts: state.watchdogRemounts,
    errorRemounts: state.errorRemounts + 1,
  };
}

/**
 * Escalate a persistent unready WebView (`readyGen === 0`) to a clean remount,
 * bounded by `maxRemounts` so a broken WebView never infinite-loops.
 */
export function handleWatchdogEscalate(
  state: TerminalViewState,
  maxRemounts: number = MAX_WATCHDOG_REMOUNTS,
): TerminalViewState {
  if (state.readyGen > 0) {
    return state;
  }
  if (state.watchdogRemounts >= maxRemounts) {
    return state;
  }
  return {
    readyGen: 0,
    webviewKey: state.webviewKey + 1,
    lastBootId: null,
    watchdogRemounts: state.watchdogRemounts + 1,
    errorRemounts: state.errorRemounts,
  };
}
