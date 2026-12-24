import type { KittyWindow } from '../types/kitty';

export interface PendingImage {
  previewUri: string;
  dataBase64: string;
  mimeType: string;
  fingerprint: string;
  source: 'clipboard' | 'gallery' | 'capture';
}

export interface PendingFile {
  uri: string;
  name: string;
  mimeType: string;
  size: number;
  cleanupDirUri?: string;
  source: 'file';
}

export type PendingAttachment = PendingImage | PendingFile;
export type PromptFailureReason = 'too_large' | 'unsupported';

export function isPendingFile(attachment: PendingAttachment | null | undefined): attachment is PendingFile {
  return attachment?.source === 'file';
}

export type DeliverPrompt = (
  text: string,
  submit: boolean,
  attachment: PendingAttachment | null
) => Promise<void>;

export interface PromptDraft {
  text: string;
  image: PendingImage | null;
  file: PendingFile | null;
  autoSubmit: boolean;
  sending: symbol | null;
  failed: boolean;
  failedReason?: PromptFailureReason;
}

const EMPTY: PromptDraft = {
  text: '', image: null, file: null, autoSubmit: true, sending: null, failed: false,
};

// LAN and remote URLs can change mid-session. The shell PID distinguishes reused window IDs.
export function draftKey(profileId: string, socket: string, win: Pick<KittyWindow, 'id' | 'pid'>) {
  return JSON.stringify(profileId) + ':' + JSON.stringify([socket, win.id, win.pid]);
}

export function hasDraft(draft?: PromptDraft): boolean {
  return Boolean(draft?.text || draft?.image || draft?.file);
}

export function canAttachCapture(draft: PromptDraft): boolean {
  return !draft.sending && !draft.failed && !draft.file && (!draft.image || draft.image.source === 'capture');
}

function matchesSlashDraft(draftText: string, slashCommand: string): boolean {
  const trimmed = draftText.trim().toLowerCase();
  if (!trimmed.startsWith('/') || trimmed.includes(' ')) return false;
  return slashCommand.toLowerCase().startsWith(trimmed);
}

function readFailureReason(err: unknown): PromptFailureReason | undefined {
  if (!err || typeof err !== 'object' || !('reason' in err)) return undefined;
  const reason = (err as { reason?: unknown }).reason;
  return reason === 'too_large' || reason === 'unsupported' ? reason : undefined;
}

// Drafts (especially attachments and unsubmitted commands) never go to persistent storage.
export class PromptDrafts {
  private entries = new Map<string, PromptDraft>();
  private listeners = new Set<() => void>();
  private floatingImage: PendingImage | null = null;
  private lastClipboardImage: string | null = null;
  private fileCleanup: ((file: PendingFile) => void) | null = null;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  setFileCleanup(cleanup: ((file: PendingFile) => void) | null) {
    this.fileCleanup = cleanup;
  }

  private releaseFile(file: PendingFile | null | undefined) {
    if (!file) return;
    try {
      this.fileCleanup?.(file);
    } catch {
      // Ignore cleanup errors for temporary staged files.
    }
  }

  snapshot = (): ReadonlyMap<string, PromptDraft> => this.entries;

  getFloatingImage = (): PendingImage | null => this.floatingImage;

  get(key: string) {
    return this.entries.get(key) ?? EMPTY;
  }

  getImage(key: string): PendingImage | null {
    return this.get(key).image ?? this.floatingImage;
  }

  getAttachment(key: string): PendingAttachment | null {
    const current = this.get(key);
    return current.file ?? current.image ?? this.floatingImage;
  }

  private notify() {
    this.listeners.forEach((listener) => listener());
  }

  private publish(next: Map<string, PromptDraft>) {
    this.entries = next;
    this.notify();
  }

  update(key: string, changes: Partial<PromptDraft>) {
    const previous = this.get(key);
    const value = { ...previous, ...changes };
    if (changes.file !== undefined && previous.file && previous.file !== value.file) {
      this.releaseFile(previous.file);
    }
    const next = new Map(this.entries);
    if (!hasDraft(value) && value.autoSubmit && !value.sending && !value.failed) {
      next.delete(key);
    } else {
      next.set(key, value);
    }
    this.publish(next);
  }

  attach(key: string, attachment: PendingAttachment, automatic = false) {
    const current = this.get(key);
    if (isPendingFile(attachment)) {
      if (current.sending) {
        this.releaseFile(attachment);
        return;
      }
      this.update(key, { file: attachment, image: null, failed: false, failedReason: undefined });
      return;
    }

    if (current.sending || (automatic && current.failed)) return;
    if (attachment.source === 'capture') {
      if (!canAttachCapture(current)) return;
    } else if (
      automatic &&
      (current.file || current.image || this.floatingImage || attachment.fingerprint === this.lastClipboardImage)
    ) {
      return;
    }
    if (attachment.source === 'clipboard') this.lastClipboardImage = attachment.fingerprint;
    if (automatic) {
      // Automatic clipboard/screenshot previews stay available across terminal switches.
      this.floatingImage = attachment;
      this.notify();
      return;
    }
    this.update(key, { image: attachment, file: null, failed: false, failedReason: undefined });
  }

  dismissAttachment(key: string) {
    const current = this.get(key);
    if (current.sending) return;
    if (current.file) {
      this.update(key, { file: null, failed: false, failedReason: undefined });
      return;
    }
    if (current.image) {
      if (this.floatingImage === current.image) {
        this.floatingImage = null;
      }
      this.update(key, { image: null, failed: false, failedReason: undefined });
      return;
    }
    if (this.floatingImage) {
      this.floatingImage = null;
      this.notify();
    }
  }

  dismissImage(key: string) {
    this.dismissAttachment(key);
  }

  discard(key: string) {
    const current = this.entries.get(key);
    if (!current) return;
    this.releaseFile(current.file);
    const next = new Map(this.entries);
    next.delete(key);
    this.publish(next);
  }

  clearProfile(profileId: string) {
    const prefix = JSON.stringify(profileId) + ':';
    const next = new Map(this.entries);
    for (const [key, entry] of next.entries()) {
      if (key.startsWith(prefix)) {
        this.releaseFile(entry.file);
        next.delete(key);
      }
    }
    if (next.size !== this.entries.size) this.publish(next);
  }

  async send(
    key: string,
    draft: PromptDraft,
    deliver: DeliverPrompt,
    slashCommand?: string
  ) {
    // A double tap can arrive before React has painted the busy state.
    if (draft.sending || this.get(key) !== draft) return;
    const text = slashCommand ?? draft.text;
    const attachment: PendingAttachment | null = slashCommand
      ? null
      : (draft.file ?? draft.image ?? this.floatingImage);
    const submit = slashCommand ? true : draft.autoSubmit;
    if (!attachment && !text.trim() && !submit) return;

    const request = Symbol();
    const pinnedImage = !draft.file && !draft.image && attachment && !isPendingFile(attachment)
      ? { image: attachment }
      : {};
    this.update(key, { sending: request, failed: false, failedReason: undefined, ...pinnedImage });
    try {
      await deliver(text, submit, attachment);
    } catch (err) {
      if (this.get(key).sending === request) {
        this.update(key, { sending: null, failed: true, failedReason: readFailureReason(err) });
      }
      return;
    }

    const current = this.get(key);
    if (current.sending !== request) {
      // The profile or window was removed while sending.
      if (isPendingFile(attachment)) this.releaseFile(attachment);
      return;
    }
    if (attachment && !isPendingFile(attachment) && this.floatingImage === attachment) {
      this.floatingImage = null;
    }
    this.update(key, {
      sending: null,
      failedReason: undefined,
      // Preserve edits made during the request and drafts unrelated to a quick command.
      text: current.text === draft.text && (!slashCommand || matchesSlashDraft(draft.text, slashCommand))
        ? '' : current.text,
      image: !isPendingFile(attachment) && current.image === attachment ? null : current.image,
      file: isPendingFile(attachment) && current.file === attachment ? null : current.file,
    });
  }
}

export const promptDrafts = new PromptDrafts();
