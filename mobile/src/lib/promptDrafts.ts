import type { KittyWindow } from '../types/kitty';

export interface PendingImage {
  previewUri: string;
  dataBase64: string;
  mimeType: string;
  fingerprint: string;
  source: 'clipboard' | 'gallery' | 'capture';
}

export type DeliverPrompt = (text: string, submit: boolean, image: PendingImage | null) => Promise<void>;

export interface PromptDraft {
  text: string;
  image: PendingImage | null;
  autoSubmit: boolean;
  sending: symbol | null;
  failed: boolean;
}

const EMPTY: PromptDraft = {
  text: '', image: null, autoSubmit: true, sending: null, failed: false,
};

// LAN and remote URLs can change mid-session. The shell PID distinguishes reused window IDs.
export function draftKey(profileId: string, socket: string, win: Pick<KittyWindow, 'id' | 'pid'>) {
  return JSON.stringify(profileId) + ':' + JSON.stringify([socket, win.id, win.pid]);
}

export function hasDraft(draft?: PromptDraft): boolean {
  return Boolean(draft?.text || draft?.image);
}

export function canAttachCapture(draft: PromptDraft): boolean {
  return !draft.sending && !draft.failed && (!draft.image || draft.image.source === 'capture');
}

// Drafts (especially attachments and unsubmitted commands) never go to persistent storage.
export class PromptDrafts {
  private entries = new Map<string, PromptDraft>();
  private listeners = new Set<() => void>();
  private lastClipboardImage: string | null = null;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  snapshot = (): ReadonlyMap<string, PromptDraft> => this.entries;

  get(key: string) {
    return this.entries.get(key) ?? EMPTY;
  }

  private publish(next: Map<string, PromptDraft>) {
    this.entries = next;
    this.listeners.forEach((listener) => listener());
  }

  update(key: string, changes: Partial<PromptDraft>) {
    const value = { ...this.get(key), ...changes };
    const next = new Map(this.entries);
    if (!hasDraft(value) && value.autoSubmit && !value.sending && !value.failed) {
      next.delete(key);
    } else {
      next.set(key, value);
    }
    this.publish(next);
  }

  attach(key: string, image: PendingImage, automatic = false) {
    const current = this.get(key);
    if (current.sending || (automatic && current.failed)) return;
    if (image.source === 'capture') {
      if (!canAttachCapture(current)) return;
    } else if (automatic && (current.image || image.fingerprint === this.lastClipboardImage)) {
      return;
    }
    // An automatic preview belongs to the first window where it appeared.
    if (image.source === 'clipboard') this.lastClipboardImage = image.fingerprint;
    this.update(key, { image });
  }

  discard(key: string) {
    if (!this.entries.has(key)) return;
    const next = new Map(this.entries);
    next.delete(key);
    this.publish(next);
  }

  clearProfile(profileId: string) {
    const prefix = JSON.stringify(profileId) + ':';
    const next = new Map(this.entries);
    for (const key of next.keys()) {
      if (key.startsWith(prefix)) next.delete(key);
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
    const image = slashCommand ? null : draft.image;
    const submit = slashCommand ? true : draft.autoSubmit;
    if (!image && !text.trim() && !submit) return;

    const request = Symbol();
    this.update(key, { sending: request, failed: false });
    try {
      await deliver(text, submit, image);
    } catch {
      if (this.get(key).sending === request) this.update(key, { sending: null, failed: true });
      return;
    }

    const current = this.get(key);
    if (current.sending !== request) return; // The profile or window was removed.
    this.update(key, {
      sending: null,
      // Preserve edits made during the request and drafts unrelated to a quick command.
      text: current.text === draft.text && (!slashCommand || draft.text.trim() === slashCommand)
        ? '' : current.text,
      image: current.image === image ? null : current.image,
    });
  }
}

export const promptDrafts = new PromptDrafts();
