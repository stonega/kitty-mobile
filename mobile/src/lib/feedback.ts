export type FeedbackTone = 'success' | 'info' | 'warning' | 'danger';
export type FeedbackToastPosition = 'top' | 'bottom';
export type FeedbackActionTone = 'default' | 'primary' | 'danger';

export interface FeedbackToast {
  id: number;
  tone: FeedbackTone;
  code: string;
  title: string;
  detail?: string;
  durationMs: number;
  position: FeedbackToastPosition;
  haptic: boolean;
}

export interface ShowToastOptions {
  tone?: FeedbackTone;
  code?: string;
  title: string;
  detail?: string;
  durationMs?: number;
  position?: FeedbackToastPosition;
  haptic?: boolean;
}

export interface FeedbackDialogAction {
  label: string;
  tone?: FeedbackActionTone;
  onPress?: () => void;
}

export interface FeedbackDialog {
  kind: 'dialog';
  id: number;
  title: string;
  message?: string;
  actions: FeedbackDialogAction[];
  cancelable: boolean;
  onDismiss?: () => void;
}

export interface ShowDialogOptions {
  title: string;
  message?: string;
  actions: FeedbackDialogAction[];
  cancelable?: boolean;
  onDismiss?: () => void;
}

export interface ConfirmDialogOptions {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmTone?: 'primary' | 'danger';
  cancelable?: boolean;
}

export interface FeedbackSheetAction {
  label: string;
  icon?: string;
  tone?: FeedbackActionTone;
  onPress?: () => void;
}

export interface FeedbackActionSheet {
  kind: 'sheet';
  id: number;
  title: string;
  subtitle?: string;
  actions: FeedbackSheetAction[];
  cancelLabel?: string;
  onDismiss?: () => void;
}

export interface ShowActionSheetOptions {
  title: string;
  subtitle?: string;
  actions: FeedbackSheetAction[];
  cancelLabel?: string;
  onDismiss?: () => void;
}

export type FeedbackModal = FeedbackDialog | FeedbackActionSheet;

export interface FeedbackState {
  toast: FeedbackToast | null;
  modal: FeedbackModal | null;
  hostStack: readonly string[];
}

type FeedbackListener = () => void;

const DEFAULT_CODES: Record<FeedbackTone, string> = {
  success: 'OK',
  info: 'INFO',
  warning: 'WARN',
  danger: 'ERR',
};

let nextId = 1;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<FeedbackListener>();

let state: FeedbackState = {
  toast: null,
  modal: null,
  hostStack: [],
};

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function clearToastTimer() {
  if (toastTimer !== null) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
}

export function getFeedbackState(): FeedbackState {
  return state;
}

export function subscribeFeedback(listener: FeedbackListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function registerFeedbackHost(id: string): void {
  const filtered = state.hostStack.filter((item) => item !== id);
  state = {
    ...state,
    hostStack: [...filtered, id],
  };
  emit();
}

export function unregisterFeedbackHost(id: string): void {
  if (!state.hostStack.includes(id)) return;
  state = {
    ...state,
    hostStack: state.hostStack.filter((item) => item !== id),
  };
  emit();
}

export function showToast(options: ShowToastOptions): number {
  const tone: FeedbackTone = options.tone ?? 'info';
  const durationMs =
    options.durationMs ?? (tone === 'danger' || tone === 'warning' ? 4000 : 2200);
  const toast: FeedbackToast = {
    id: nextId++,
    tone,
    code: options.code ?? DEFAULT_CODES[tone],
    title: options.title,
    detail: options.detail,
    durationMs,
    position: options.position ?? 'top',
    haptic: options.haptic ?? true,
  };

  clearToastTimer();
  state = {
    ...state,
    toast,
  };
  emit();

  if (durationMs > 0) {
    const toastId = toast.id;
    toastTimer = setTimeout(() => {
      dismissToast(toastId);
    }, durationMs);
  }

  return toast.id;
}

export function dismissToast(id?: number): void {
  if (!state.toast) return;
  if (id !== undefined && state.toast.id !== id) return;
  clearToastTimer();
  state = {
    ...state,
    toast: null,
  };
  emit();
}

export function closeFeedbackModal(id?: number, invokeOnDismiss = false): boolean {
  const current = state.modal;
  if (!current) return false;
  if (id !== undefined && current.id !== id) return false;
  state = {
    ...state,
    modal: null,
  };
  emit();
  if (invokeOnDismiss) {
    current.onDismiss?.();
  }
  return true;
}

export function showDialog(options: ShowDialogOptions): number {
  const previous = state.modal;
  const dialog: FeedbackDialog = {
    kind: 'dialog',
    id: nextId++,
    title: options.title,
    message: options.message,
    actions: options.actions,
    cancelable: options.cancelable ?? true,
    onDismiss: options.onDismiss,
  };

  state = {
    ...state,
    modal: dialog,
  };
  emit();

  if (previous) {
    previous.onDismiss?.();
  }

  return dialog.id;
}

export function confirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const settle = (value: boolean) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    showDialog({
      title: options.title,
      message: options.message,
      cancelable: options.cancelable ?? true,
      onDismiss: () => settle(false),
      actions: [
        {
          label: options.cancelLabel ?? 'Cancel',
          tone: 'default',
          onPress: () => settle(false),
        },
        {
          label: options.confirmLabel ?? 'Confirm',
          tone: options.confirmTone ?? 'primary',
          onPress: () => settle(true),
        },
      ],
    });
  });
}

export function showActionSheet(options: ShowActionSheetOptions): number {
  const previous = state.modal;
  const sheet: FeedbackActionSheet = {
    kind: 'sheet',
    id: nextId++,
    title: options.title,
    subtitle: options.subtitle,
    actions: options.actions,
    cancelLabel: options.cancelLabel,
    onDismiss: options.onDismiss,
  };

  state = {
    ...state,
    modal: sheet,
  };
  emit();

  if (previous) {
    previous.onDismiss?.();
  }

  return sheet.id;
}

export function dismissActiveFeedback(): boolean {
  const current = state.modal;
  if (!current) return false;
  if (current.kind === 'dialog' && current.cancelable === false) {
    return true;
  }
  closeFeedbackModal(current.id, true);
  return true;
}

export function resetFeedbackState(): void {
  const previous = state.modal;
  clearToastTimer();
  state = {
    toast: null,
    modal: null,
    hostStack: [],
  };
  emit();
  if (previous) {
    previous.onDismiss?.();
  }
}
