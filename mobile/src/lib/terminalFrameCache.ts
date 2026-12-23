import type { TerminalGraphics, TerminalThemeColors } from '../types/kitty';

export interface CachedTerminalFrame {
  ansi: string;
  cols: number;
  rows: number;
  title: string;
  cwd: string;
  status: 'running' | 'idle';
  colors: TerminalThemeColors | null;
  graphics: TerminalGraphics | null;
  updatedAt: number;
}

const MAX_CACHED_FRAMES = 24;

export class TerminalFrameCache {
  private entries = new Map<string, CachedTerminalFrame>();

  get(sessionKey: string): CachedTerminalFrame | undefined {
    const entry = this.entries.get(sessionKey);
    if (!entry) return undefined;
    // Refresh LRU order.
    this.entries.delete(sessionKey);
    this.entries.set(sessionKey, entry);
    return entry;
  }

  set(sessionKey: string, patch: Partial<CachedTerminalFrame>): void {
    const prev = this.entries.get(sessionKey);
    const next: CachedTerminalFrame = {
      ansi: patch.ansi ?? prev?.ansi ?? '',
      cols: patch.cols ?? prev?.cols ?? 120,
      rows: patch.rows ?? prev?.rows ?? 40,
      title: patch.title ?? prev?.title ?? '',
      cwd: patch.cwd ?? prev?.cwd ?? '',
      status: patch.status ?? prev?.status ?? 'idle',
      colors: patch.colors !== undefined ? patch.colors : (prev?.colors ?? null),
      graphics: patch.graphics !== undefined ? patch.graphics : (prev?.graphics ?? null),
      updatedAt: patch.updatedAt ?? Date.now(),
    };
    this.entries.delete(sessionKey);
    this.entries.set(sessionKey, next);
    if (this.entries.size > MAX_CACHED_FRAMES) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }

  delete(sessionKey: string): void {
    this.entries.delete(sessionKey);
  }

  clearProfile(profileId: string): void {
    const prefix = JSON.stringify(profileId) + ':';
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(prefix)) this.entries.delete(key);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}

export const terminalFrameCache = new TerminalFrameCache();
