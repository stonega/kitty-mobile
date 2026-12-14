import { AppState, Platform } from 'react-native';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as MediaLibrary from 'expo-media-library';
import { canAttachCapture, promptDrafts, type PendingImage } from './promptDrafts';
import { loadCaptureSince, saveCaptureSince } from './promptStore';
import { CAPTURE_WINDOW_MS, isAndroidCapture, isIOSCapture, recentCaptures } from './recentCaptures';

export async function hasPhotoAccess(request = false) {
  const permissions = request ? MediaLibrary.requestPermissionsAsync : MediaLibrary.getPermissionsAsync;
  const result = await permissions(false, ['photo']);
  return result.granted && result.accessPrivileges !== 'limited' && result.accessPrivileges !== 'none';
}

async function newestCapture(since: number) {
  const { Asset, AssetField, MediaType, Query } = MediaLibrary;
  const now = Date.now();
  // Android screenshots can lack DATE_TAKEN. Query by update time, then check capture time.
  const field = Platform.OS === 'android' ? AssetField.MODIFICATION_TIME : AssetField.CREATION_TIME;
  const assets = await new Query()
    .eq(AssetField.MEDIA_TYPE, MediaType.IMAGE)
    .gte(field, Math.max(since, now - CAPTURE_WINDOW_MS))
    .orderBy({ key: field, ascending: false })
    .limit(8)
    .exeForMetadata();

  for (const { asset, time } of recentCaptures(assets, since, now)) {
    if (Platform.OS === 'ios' && !isIOSCapture(asset)) continue;
    const uri = await new Asset(asset.id).getUri().catch(() => null);
    if (!uri) continue;
    if (Platform.OS === 'android' && !isAndroidCapture(uri)) continue;
    return { uri, time, id: asset.id };
  }
  return null;
}

async function prepareCapture(uri: string, id: string): Promise<PendingImage> {
  // Bound memory for high-resolution photos and normalize HEIC to a bridge-supported format.
  const context = ImageManipulator.manipulate(uri, { maxWidth: 2560, maxHeight: 2560 });
  try {
    const image = await context.renderAsync();
    try {
      const result = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.92, base64: true });
      // Only remove the temporary conversion. The original belongs to the user.
      const temporary = new File(result.uri);
      if (temporary.exists) temporary.delete();
      if (!result.base64) throw new Error('Missing photo data');
      return {
        source: 'capture', fingerprint: id, mimeType: 'image/jpeg',
        previewUri: uri, dataBase64: result.base64,
      };
    } finally {
      image.release();
    }
  } finally {
    context.release();
  }
}

// One watcher per visible prompt. Only consult the library while the app is active.
export function watchPromptImages(sessionKey: string, checkClipboard: () => Promise<void>) {
  let active = AppState.currentState == null || AppState.currentState === 'active';
  let subscription: ReturnType<typeof MediaLibrary.addListener> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let queued = false;

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(false), 300);
  };

  async function refresh(checkPaste: boolean) {
    if (!active) return;
    if (busy) {
      queued = true;
      return;
    }
    busy = true;
    const before = promptDrafts.get(sessionKey);
    try {
      const since = await loadCaptureSince();
      if (since && await hasPhotoAccess() && active) {
        subscription ??= MediaLibrary.addListener(schedule);
        const capture = await newestCapture(since);
        if (capture && active) {
          const image = canAttachCapture(before) ? await prepareCapture(capture.uri, capture.id) : null;
          if (!active) return;
          // Consume even when a manual attachment won. Never offer it in a different window.
          void saveCaptureSince(capture.time);
          if (image && promptDrafts.get(sessionKey).image === before.image) {
            promptDrafts.attach(sessionKey, image, true);
          }
          return;
        }
      }
    } catch {
      // Permissions may have changed or the media provider may still be writing the image.
    } finally {
      busy = false;
      if (queued && active) {
        queued = false;
        schedule();
      }
    }
    if (active && checkPaste) await checkClipboard();
  }

  function pause() {
    active = false;
    subscription?.remove();
    subscription = undefined;
    clearTimeout(timer);
  }

  void refresh(true);
  const lifecycle = AppState.addEventListener('change', state => {
    if (state !== 'active') pause();
    else if (!active) {
      active = true;
      void refresh(true);
    }
  });
  return () => {
    lifecycle.remove();
    pause();
  };
}
