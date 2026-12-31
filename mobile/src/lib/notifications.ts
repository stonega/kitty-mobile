import { Platform } from 'react-native';
import { AndroidImportance } from 'expo-notifications';
import * as Notifications from 'expo-notifications';
import type { NotificationTarget } from './notificationTarget';
import { translate } from './i18n';
import type { SelectedWindow } from '../types/kitty';

const CHANNEL_ID = 'kitty-alerts';

let initialized = false;
let channelPromise: Promise<void> | null = null;
let permissionGrantedCache: boolean | null = null;
const lastAlert = new Map<string, { at: number; promptKey?: string }>();

function ensureNotificationChannel(): Promise<void> {
  if (Platform.OS !== 'android') return Promise.resolve();
  if (!channelPromise) {
    channelPromise = Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: translate('notif.channelName'),
      importance: AndroidImportance.HIGH,
      vibrationPattern: [0, 180, 100, 180],
      lightColor: '#58a6ff',
      enableVibrate: true,
      showBadge: false,
    })
      .then(() => {})
      .catch(() => {
        channelPromise = null;
      });
  }
  return channelPromise;
}

export function initNotifications(options?: { deferChannel?: boolean }): void {
  if (Platform.OS === 'web' || initialized) return;
  initialized = true;
  try {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
        priority: Notifications.AndroidNotificationPriority.HIGH,
      }),
    });

    if (Platform.OS === 'android' && !options?.deferChannel) {
      void ensureNotificationChannel();
    }
  } catch {
    // Ignore in environments without native notification module
  }
}

export function setupNotificationChannel(): void {
  if (Platform.OS !== 'android') return;
  initNotifications({ deferChannel: true });
  void ensureNotificationChannel();
}

export async function ensureNotificationPermission(promptIfNeeded = true): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    const existing = await Notifications.getPermissionsAsync();
    if (existing.granted) {
      permissionGrantedCache = true;
      return true;
    }
    if (!promptIfNeeded || existing.canAskAgain === false) {
      permissionGrantedCache = false;
      return false;
    }
    const requested = await Notifications.requestPermissionsAsync();
    permissionGrantedCache = requested.granted;
    return requested.granted;
  } catch {
    return false;
  }
}

async function scheduleLocalAlert(
  dedupeKey: string,
  cooldownMs: number,
  title: string,
  body: string,
  selected: SelectedWindow,
  profileId: string,
  promptKey?: string
): Promise<void> {
  if (Platform.OS === 'web') return;
  const now = Date.now();
  const prev = lastAlert.get(dedupeKey);
  if (prev && prev.promptKey === promptKey && now - prev.at < cooldownMs) return;

  initNotifications();
  if (Platform.OS === 'android') {
    await ensureNotificationChannel();
  }
  const granted =
    permissionGrantedCache === true ? true : await ensureNotificationPermission(false);
  if (!granted) return;

  lastAlert.set(dedupeKey, { at: now, promptKey });
  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        sound: 'default',
        data: { selected, profileId },
        ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
      },
      trigger: null,
    });
  } catch {
    // Ignore scheduling errors
  }
}

export async function notifyAgentCompleted(
  sessionTitle: string,
  selected: SelectedWindow,
  profileId: string
): Promise<void> {
  const key = `done:${profileId}:${selected.socket}:${selected.window.id}`;
  await scheduleLocalAlert(
    key,
    6000,
    translate('notif.completedTitle'),
    translate('notif.completedBody', { title: sessionTitle }),
    selected,
    profileId
  );
}

export async function notifyApprovalNeeded(
  sessionTitle: string,
  promptKey: string,
  selected: SelectedWindow,
  profileId: string
): Promise<void> {
  const key = `approval:${profileId}:${selected.socket}:${selected.window.id}`;
  // Menu identity includes terminal commands that should stay off the lock screen.
  const cleanSnippet = promptKey.startsWith('menu:') ? '' : promptKey.replace(/\s+/g, ' ').trim();
  const preview =
    cleanSnippet.length > 90 ? `${cleanSnippet.slice(0, 90)}…` : cleanSnippet;
  await scheduleLocalAlert(
    key,
    12000,
    translate('notif.approvalTitle', { title: sessionTitle }),
    preview || translate('notif.approvalFallback'),
    selected,
    profileId,
    promptKey
  );
}

export function subscribeNotificationTap(
  onOpenWindow: (target: NotificationTarget) => void
): () => void {
  if (Platform.OS === 'web') return () => {};
  let lastId: string | undefined;
  const receive = (response: Notifications.NotificationResponse) => {
    const request = response.notification.request;
    if (request.identifier === lastId) return;
    lastId = request.identifier;
    const data = request.content.data as Partial<NotificationTarget>;
    if (data?.selected?.socket && data.selected.window) {
      onOpenWindow({ selected: data.selected, profileId: data.profileId });
    }
    try {
      Notifications.clearLastNotificationResponse();
    } catch {
      // Some native builds only expose the response listener.
    }
  };
  let sub: { remove(): void };
  try {
    sub = Notifications.addNotificationResponseReceivedListener(receive);
  } catch {
    return () => {};
  }
  try {
    const last = Notifications.getLastNotificationResponse();
    if (last) receive(last);
  } catch {
    // Keep listening for live taps when launch data is unavailable.
  }
  return () => sub.remove();
}
