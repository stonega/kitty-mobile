export const SCROLLBACK_MAX_LINES = 5000;
export const SCROLLBACK_WS_TIMEOUT_MS = 1800;
export const SCROLLBACK_EMPTY_PULL_COOLDOWN_MS = 600;

export type ScrollbackTrigger = 'pull' | 'button' | 'refresh';
export type ScrollbackAnchor = 'above-live' | 'bottom' | 'preserve';
export type ScrollbackOutcome = 'enter' | 'empty-alternate' | 'empty-normal';

export function resolveScrollbackAnchor(trigger: ScrollbackTrigger): ScrollbackAnchor {
  if (trigger === 'pull') return 'above-live';
  if (trigger === 'refresh') return 'preserve';
  return 'bottom';
}

export function resolveScrollbackOutcome(input: {
  baseY: number;
  inAlternateScreen: boolean;
}): ScrollbackOutcome {
  if (input.baseY > 0) return 'enter';
  return input.inAlternateScreen ? 'empty-alternate' : 'empty-normal';
}

export function isScrollbackRequestCurrent(
  reqId: number,
  activeReqId: number,
  reqSessionKey: string,
  activeSessionKey: string,
): boolean {
  return reqId > 0 && reqId === activeReqId && reqSessionKey === activeSessionKey;
}
