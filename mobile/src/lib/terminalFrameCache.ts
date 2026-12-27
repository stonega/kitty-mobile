import type {
  ForegroundProcess,
  ProgramStatus,
  TerminalGraphics,
  TerminalThemeColors,
} from '../types/kitty';

export interface CachedTerminalFrame {
  ansi: string;
  cols: number;
  rows: number;
  title: string;
  cwd: string;
  status: 'running' | 'idle';
  atPrompt?: boolean;
  inAlternateScreen?: boolean;
  foregroundProcesses?: ForegroundProcess[];
  cmdline?: string[];
  programStatus?: ProgramStatus[];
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
    const atPrompt = patch.atPrompt !== undefined ? patch.atPrompt : prev?.atPrompt;
    if (atPrompt !== undefined) next.atPrompt = atPrompt;
    const inAlternateScreen =
      patch.inAlternateScreen !== undefined ? patch.inAlternateScreen : prev?.inAlternateScreen;
    if (inAlternateScreen !== undefined) next.inAlternateScreen = inAlternateScreen;
    const foregroundProcesses =
      patch.foregroundProcesses !== undefined
        ? patch.foregroundProcesses
        : prev?.foregroundProcesses;
    if (foregroundProcesses !== undefined) next.foregroundProcesses = foregroundProcesses;
    const cmdline = patch.cmdline !== undefined ? patch.cmdline : prev?.cmdline;
    if (cmdline !== undefined) next.cmdline = cmdline;
    const programStatus =
      patch.programStatus !== undefined ? patch.programStatus : prev?.programStatus;
    if (programStatus !== undefined) next.programStatus = programStatus;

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
