import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import {
  closeFeedbackModal,
  confirmDialog,
  dismissActiveFeedback,
  dismissToast,
  getFeedbackState,
  registerFeedbackHost,
  resetFeedbackState,
  showActionSheet,
  showDialog,
  showToast,
  subscribeFeedback,
  unregisterFeedbackHost,
} from '../src/lib/feedback.ts';

beforeEach(() => {
  resetFeedbackState();
});

test('hostStack tracks registered hosts in LIFO order and handles unregister safely', () => {
  registerFeedbackHost('root');
  registerFeedbackHost('file-browser');
  registerFeedbackHost('file-preview');
  assert.deepEqual(getFeedbackState().hostStack, ['root', 'file-browser', 'file-preview']);

  // Re-registering an existing host moves it to the top without duplicating.
  registerFeedbackHost('root');
  assert.deepEqual(getFeedbackState().hostStack, ['file-browser', 'file-preview', 'root']);

  unregisterFeedbackHost('file-preview');
  assert.deepEqual(getFeedbackState().hostStack, ['file-browser', 'root']);

  // Unregistering an unknown host does not notify listeners.
  let calls = 0;
  const unsub = subscribeFeedback(() => {
    calls += 1;
  });
  unregisterFeedbackHost('missing-host');
  assert.equal(calls, 0);
  unsub();
});

test('showToast applies sensible defaults by tone and auto-dismisses after durationMs', async () => {
  const infoId = showToast({ title: 'Copied' });
  assert.equal(getFeedbackState().toast?.id, infoId);
  assert.equal(getFeedbackState().toast?.tone, 'info');
  assert.equal(getFeedbackState().toast?.code, 'INFO');
  assert.equal(getFeedbackState().toast?.position, 'top');
  assert.equal(getFeedbackState().toast?.haptic, true);
  assert.equal(getFeedbackState().toast?.durationMs, 2200);

  const errId = showToast({ tone: 'danger', title: 'Failed', detail: '/tmp/a.txt', durationMs: 30 });
  assert.equal(getFeedbackState().toast?.id, errId);
  assert.equal(getFeedbackState().toast?.code, 'ERR');
  assert.equal(getFeedbackState().toast?.detail, '/tmp/a.txt');

  // Dismissing a stale toast ID does not clear the active toast.
  dismissToast(infoId);
  assert.equal(getFeedbackState().toast?.id, errId);

  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(getFeedbackState().toast, null);
});

test('showToast replacement cancels the prior timer so the new toast stays visible', async () => {
  showToast({ tone: 'success', title: 'First', durationMs: 25 });
  const secondId = showToast({ tone: 'warning', title: 'Second', durationMs: 120 });

  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(getFeedbackState().toast?.id, secondId);
  assert.equal(getFeedbackState().toast?.code, 'WARN');

  dismissToast(secondId);
  assert.equal(getFeedbackState().toast, null);
});

test('confirmDialog resolves true on confirm and false on cancel, dismiss, or replacement', async () => {
  // Confirm path
  const p1 = confirmDialog({
    title: 'Discard?',
    message: 'Unsaved edits',
    cancelLabel: 'Keep',
    confirmLabel: 'Discard',
    confirmTone: 'danger',
  });
  const m1 = getFeedbackState().modal;
  assert.equal(m1?.kind, 'dialog');
  assert.equal(m1.actions.length, 2);
  assert.equal(m1.actions[1].tone, 'danger');
  closeFeedbackModal(m1.id, false);
  m1.actions[1].onPress?.();
  assert.equal(await p1, true);

  // Cancel button path
  const p2 = confirmDialog({
    title: 'Launch?',
    cancelLabel: 'Cancel',
    confirmLabel: 'Launch',
  });
  const m2 = getFeedbackState().modal;
  assert.equal(m2?.kind, 'dialog');
  closeFeedbackModal(m2.id, false);
  m2.actions[0].onPress?.();
  assert.equal(await p2, false);

  // Hardware back / backdrop dismiss path
  const p3 = confirmDialog({ title: 'Open settings?' });
  assert.equal(dismissActiveFeedback(), true);
  assert.equal(getFeedbackState().modal, null);
  assert.equal(await p3, false);

  // Replaced by another modal path (never leaks promise)
  const p4 = confirmDialog({ title: 'First confirm' });
  const sheetId = showActionSheet({
    title: 'Actions',
    subtitle: '/repo/file.ts',
    actions: [{ label: 'Copy path', icon: 'copy-outline' }],
    cancelLabel: 'Close',
  });
  assert.equal(getFeedbackState().modal?.id, sheetId);
  assert.equal(await p4, false);
});

test('dismissActiveFeedback handles empty state, cancelable modals, sheets, and non-cancelable dialogs', () => {
  assert.equal(dismissActiveFeedback(), false);

  let sheetDismissed = 0;
  showActionSheet({
    title: 'file.ts',
    actions: [{ label: 'Open' }],
    onDismiss: () => {
      sheetDismissed += 1;
    },
  });
  assert.equal(dismissActiveFeedback(), true);
  assert.equal(sheetDismissed, 1);
  assert.equal(getFeedbackState().modal, null);

  let dialogDismissed = 0;
  const lockedId = showDialog({
    title: 'Required',
    cancelable: false,
    actions: [{ label: 'OK' }],
    onDismiss: () => {
      dialogDismissed += 1;
    },
  });
  // Swallows back press (returns true) without closing non-cancelable dialog.
  assert.equal(dismissActiveFeedback(), true);
  assert.equal(getFeedbackState().modal?.id, lockedId);
  assert.equal(dialogDismissed, 0);

  // Replacing a modal invokes its onDismiss even if it was non-cancelable.
  showDialog({ title: 'Replacement', actions: [{ label: 'Done' }] });
  assert.equal(dialogDismissed, 1);
});

test('closeFeedbackModal returns true once and false on duplicate or stale IDs', () => {
  let dismissed = 0;
  const firstId = showDialog({
    title: 'First',
    actions: [{ label: 'OK' }],
    onDismiss: () => {
      dismissed += 1;
    },
  });

  // Stale / mismatched ID does not close the modal.
  assert.equal(closeFeedbackModal(firstId + 999, false), false);
  assert.equal(getFeedbackState().modal?.id, firstId);

  // First matching close succeeds without calling onDismiss when invokeOnDismiss is false.
  assert.equal(closeFeedbackModal(firstId, false), true);
  assert.equal(getFeedbackState().modal, null);
  assert.equal(dismissed, 0);

  // Duplicate close (e.g. rapid double-tap) returns false.
  assert.equal(closeFeedbackModal(firstId, false), false);
});

test('showToast supports sticky durationMs: 0 and defaults warning/danger to 4000ms', async () => {
  const warnId = showToast({ tone: 'warning', title: 'Warn default' });
  assert.equal(getFeedbackState().toast?.id, warnId);
  assert.equal(getFeedbackState().toast?.durationMs, 4000);
  assert.equal(getFeedbackState().toast?.code, 'WARN');

  const dangerId = showToast({ tone: 'danger', title: 'Danger default' });
  assert.equal(getFeedbackState().toast?.id, dangerId);
  assert.equal(getFeedbackState().toast?.durationMs, 4000);
  assert.equal(getFeedbackState().toast?.code, 'ERR');

  const stickyId = showToast({ tone: 'info', title: 'Sticky', durationMs: 0 });
  assert.equal(getFeedbackState().toast?.durationMs, 0);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(getFeedbackState().toast?.id, stickyId);

  dismissToast(stickyId);
  assert.equal(getFeedbackState().toast, null);
});

test('resetFeedbackState settles an active confirmDialog to false and cancels pending toast timers', async () => {
  showToast({ tone: 'info', title: 'Expiring soon', durationMs: 25 });
  const pendingConfirm = confirmDialog({ title: 'Pending confirm' });

  resetFeedbackState();
  assert.equal(await pendingConfirm, false);
  assert.equal(getFeedbackState().modal, null);
  assert.equal(getFeedbackState().toast, null);

  // A new sticky toast created right after reset is not cleared by the old timer.
  const freshId = showToast({ tone: 'success', title: 'Fresh', durationMs: 0 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(getFeedbackState().toast?.id, freshId);
  dismissToast(freshId);
});
