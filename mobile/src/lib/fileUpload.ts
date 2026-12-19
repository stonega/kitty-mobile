import { Platform } from 'react-native';
import { Directory, File, Paths, UploadType } from 'expo-file-system';
import type { ServerConfig } from '../types/kitty';
import {
  MAX_FILE_UPLOAD_BYTES,
  buildWindowFileUploadRequest,
  parseWindowFileUploadResult,
  type WindowFileUploadResponse,
} from './api';
import { promptDrafts, type PendingFile } from './promptDrafts';

const PENDING_UPLOADS_DIR = 'pending-uploads';
const FILE_UPLOAD_TIMEOUT_MS = 120_000;

let cleanedStaleOnce = false;

function cleanupStalePendingUploadsOnce() {
  if (cleanedStaleOnce || Platform.OS === 'web') return;
  cleanedStaleOnce = true;
  try {
    const root = new Directory(Paths.cache, PENDING_UPLOADS_DIR);
    if (root.exists) root.delete();
  } catch {
    // Ignore stale cache cleanup failures.
  }
}

export function cleanupPendingFile(file: PendingFile) {
  if (!file.cleanupDirUri) return;
  try {
    const dir = new Directory(file.cleanupDirUri);
    if (dir.exists) dir.delete();
  } catch {
    // Ignore cleanup errors for temporary staged files.
  }
}

promptDrafts.setFileCleanup(cleanupPendingFile);

export type PickFileOutcome =
  | { status: 'picked'; file: PendingFile }
  | { status: 'too_large' }
  | { status: 'canceled' };

export async function pickAttachmentFile(): Promise<PickFileOutcome> {
  if (Platform.OS === 'web') return { status: 'canceled' };
  cleanupStalePendingUploadsOnce();

  const picked = await File.pickFileAsync({
    mimeTypes: '*/*',
    multipleFiles: false,
  });
  if (picked.canceled || !picked.result) return { status: 'canceled' };

  const source = picked.result;
  const initialSize = typeof source.size === 'number' && source.size >= 0 ? source.size : 0;
  if (initialSize > MAX_FILE_UPLOAD_BYTES) {
    return { status: 'too_large' };
  }

  let targetFile = source;
  let cleanupDirUri: string | undefined;

  // Android SAF URIs can have opaque basenames (e.g. msf:12345). Copying to a local
  // staging directory resolves the provider's real display filename and guarantees
  // stable local read access until the user sends or dismisses the draft.
  if (Platform.OS === 'android' && source.uri.startsWith('content://')) {
    const stageId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const stageDir = new Directory(Paths.cache, PENDING_UPLOADS_DIR, stageId);
    try {
      stageDir.create({ intermediates: true, idempotent: true });
      await source.copy(stageDir);
      const entries = stageDir.list();
      const copied = entries.find((entry): entry is File => entry instanceof File);
      if (copied) {
        targetFile = copied;
        cleanupDirUri = stageDir.uri;
      } else {
        if (stageDir.exists) stageDir.delete();
      }
    } catch {
      try {
        if (stageDir.exists) stageDir.delete();
      } catch {
        // Ignore failed stage cleanup.
      }
    }
  }

  const resolvedSize = typeof targetFile.size === 'number' && targetFile.size >= 0
    ? targetFile.size
    : initialSize;
  if (resolvedSize > MAX_FILE_UPLOAD_BYTES) {
    if (cleanupDirUri) {
      cleanupPendingFile({
        uri: targetFile.uri,
        name: targetFile.name || 'file',
        mimeType: targetFile.type || 'application/octet-stream',
        size: resolvedSize,
        cleanupDirUri,
        source: 'file',
      });
    }
    return { status: 'too_large' };
  }

  const name = targetFile.name || source.name || 'file';
  const mimeType = targetFile.type || source.type || 'application/octet-stream';

  return {
    status: 'picked',
    file: {
      uri: targetFile.uri,
      name,
      mimeType,
      size: resolvedSize,
      cleanupDirUri,
      source: 'file',
    },
  };
}

export async function sendWindowFile(
  cfg: ServerConfig,
  socket: string,
  id: number,
  file: PendingFile,
  opts: { caption?: string; submit?: boolean } = {}
): Promise<WindowFileUploadResponse> {
  const { url, headers, parameters } = buildWindowFileUploadRequest(cfg, socket, id, {
    filename: file.name,
    caption: opts.caption,
    submit: opts.submit,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FILE_UPLOAD_TIMEOUT_MS);
  try {
    const res = await new File(file.uri).upload(url, {
      httpMethod: 'POST',
      uploadType: UploadType.MULTIPART,
      fieldName: 'file',
      mimeType: file.mimeType || 'application/octet-stream',
      headers,
      parameters,
      sessionType: 'foreground',
      signal: controller.signal,
    });
    return parseWindowFileUploadResult(res.status, res.body);
  } finally {
    clearTimeout(timer);
  }
}
