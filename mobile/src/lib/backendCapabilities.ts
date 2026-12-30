import type { BackendCapabilities } from '../types/kitty';

export const FULL_BACKEND_CAPABILITIES: Readonly<BackendCapabilities> = {
  ansi_capture: true,
  scrollback: true,
  colors: true,
  graphics: true,
  scroll: true,
  tabs: true,
  splits: true,
  window_title: true,
};

export interface BackendLike {
  socket?: string;
  name?: string;
  backend?: 'kitty' | 'tmux' | 'ghostty' | string;
  capabilities?: Partial<BackendCapabilities> | null;
}

/**
 * Returns normalized capabilities for a terminal instance or selected window.
 * When omitted (e.g. older kitty-bridge servers), defaults to full Kitty
 * capabilities so existing behavior remains 100% backward compatible.
 */
export function getInstanceCapabilities(
  instance?: BackendLike | null,
): BackendCapabilities {
  const caps = instance?.capabilities;
  if (!caps || typeof caps !== 'object') {
    return { ...FULL_BACKEND_CAPABILITIES };
  }
  return {
    ansi_capture:
      typeof caps.ansi_capture === 'boolean'
        ? caps.ansi_capture
        : FULL_BACKEND_CAPABILITIES.ansi_capture,
    scrollback:
      typeof caps.scrollback === 'boolean'
        ? caps.scrollback
        : FULL_BACKEND_CAPABILITIES.scrollback,
    colors:
      typeof caps.colors === 'boolean'
        ? caps.colors
        : FULL_BACKEND_CAPABILITIES.colors,
    graphics:
      typeof caps.graphics === 'boolean'
        ? caps.graphics
        : FULL_BACKEND_CAPABILITIES.graphics,
    scroll:
      typeof caps.scroll === 'boolean'
        ? caps.scroll
        : FULL_BACKEND_CAPABILITIES.scroll,
    tabs:
      typeof caps.tabs === 'boolean'
        ? caps.tabs
        : FULL_BACKEND_CAPABILITIES.tabs,
    splits:
      typeof caps.splits === 'boolean'
        ? caps.splits
        : FULL_BACKEND_CAPABILITIES.splits,
    window_title:
      typeof caps.window_title === 'boolean'
        ? caps.window_title
        : FULL_BACKEND_CAPABILITIES.window_title,
  };
}

export function inferBackendType(
  input?: BackendLike | string | null,
): string {
  if (typeof input === 'string') {
    const trimmed = input.trim().toLowerCase();
    return trimmed || 'kitty';
  }
  const explicit = input?.backend?.trim().toLowerCase();
  if (explicit) return explicit;
  const socket = input?.socket?.trim() || '';
  if (socket.startsWith('tmux:')) return 'tmux';
  if (socket.startsWith('ghostty:')) return 'ghostty';
  return 'kitty';
}

export function isNonKittyBackend(
  input?: BackendLike | string | null,
): boolean {
  return inferBackendType(input) !== 'kitty';
}

export function getBackendLabel(
  input?: BackendLike | string | null,
): string {
  const kind = inferBackendType(input);
  switch (kind) {
    case 'kitty':
      return 'Kitty';
    case 'tmux':
      return 'tmux';
    case 'ghostty':
      return 'Ghostty';
    default:
      return kind.charAt(0).toUpperCase() + kind.slice(1);
  }
}

export function getBackendShortBadge(
  input?: BackendLike | string | null,
): string {
  const kind = inferBackendType(input);
  switch (kind) {
    case 'kitty':
      return 'KITTY';
    case 'tmux':
      return 'TMUX';
    case 'ghostty':
      return 'GHOSTTY';
    default:
      return kind.toUpperCase();
  }
}

export function shouldShowBackendBadge(
  instances: readonly BackendLike[] | null | undefined,
): boolean {
  if (!instances || instances.length === 0) return false;
  const kinds = new Set<string>();
  for (const inst of instances) {
    const kind = inferBackendType(inst);
    if (kind !== 'kitty') return true;
    kinds.add(kind);
  }
  return kinds.size > 1;
}

function extractSocketLeaf(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return '';
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/**
 * Formats an opaque bridge socket key (such as `/tmp/kitty-1234`,
 * `ghostty:local`, or `tmux:/tmp/tmux-501/default`) into a clean display label.
 */
export function formatInstanceDisplayName(
  socket: string,
  backend?: string,
  rawName?: string,
): string {
  const kind = inferBackendType({ socket, backend });
  const trimmedName = rawName?.trim() || '';

  if (kind === 'ghostty') {
    if (
      trimmedName &&
      !trimmedName.toLowerCase().startsWith('ghostty:') &&
      !trimmedName.includes('/') &&
      !trimmedName.includes('\\')
    ) {
      if (/^ghostty\b/i.test(trimmedName)) {
        return trimmedName;
      }
      if (trimmedName.toLowerCase() === 'local') {
        return 'Ghostty';
      }
      return `Ghostty · ${trimmedName}`;
    }
    const source =
      trimmedName &&
      (trimmedName.toLowerCase().startsWith('ghostty:') || trimmedName.includes('/'))
        ? trimmedName
        : socket;
    const withoutPrefix = source.replace(/^ghostty:/i, '').trim();
    const leaf = extractSocketLeaf(withoutPrefix);
    if (!leaf || leaf.toLowerCase() === 'local') {
      return 'Ghostty';
    }
    return `Ghostty · ${leaf}`;
  }

  if (kind === 'tmux') {
    if (
      trimmedName &&
      !trimmedName.startsWith('tmux:') &&
      !trimmedName.includes('/') &&
      !trimmedName.includes('\\')
    ) {
      if (/^tmux\b/i.test(trimmedName)) {
        return trimmedName;
      }
      return `tmux · ${trimmedName}`;
    }
    const source =
      trimmedName && (trimmedName.startsWith('tmux:') || trimmedName.includes('/'))
        ? trimmedName
        : socket;
    const withoutPrefix = source.replace(/^tmux:/i, '').trim();
    const leaf = extractSocketLeaf(withoutPrefix);
    return leaf ? `tmux · ${leaf}` : 'tmux';
  }

  if (trimmedName) {
    return trimmedName;
  }
  const leaf = extractSocketLeaf(socket);
  if (leaf) return leaf;
  return getBackendLabel(kind);
}
