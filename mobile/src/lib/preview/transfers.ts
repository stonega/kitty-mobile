import { Directory, File, Paths } from 'expo-file-system';
import { AppState, Platform } from 'react-native';
import { androidDev } from '../devNative';
import { type FileInfo, type Context, source, localName } from './client';

const folder = 'kitty-preview';
const lifetime = 60 * 60 * 1000;
let sequence = 0;

function remove(dir: Directory) {
  try {
    if (dir.exists) dir.delete();
  } catch {
    // A system cache eviction can race cleanup. Try again on the next launch.
  }
}

export function cleanPreviewCopies() {
  if (Platform.OS === 'web') return;
  try {
    const root = new Directory(Paths.cache, folder);
    if (!root.exists) return;
    const cutoff = Date.now() - lifetime;
    for (const entry of root.list()) {
      if (entry instanceof Directory && (entry.info().modificationTime ?? Date.now()) < cutoff) remove(entry);
    }
  } catch {
    // The cache is optional. Never prevent startup if it is unavailable.
  }
}

export async function openWithSystem(local: File, title: string, signal: AbortSignal) {
  if (Platform.OS === 'android' && androidDev?.openPreviewFile) {
    return androidDev.openPreviewFile(local.contentUri, title);
  }
  if (Platform.OS === 'ios' && (await local.canPreview())) {
    if (signal.aborted || AppState.currentState === 'background') return false;
    await local.preview({ title: local.name });
    return true;
  }
  return false;
}

// Stage only the original bytes fetched with this preview's existing credentials.
// An external viewer receives a local file, never the bridge URL, ID or headers.
export async function withPreviewCopy(
  ctx: Context,
  file: FileInfo,
  signal: AbortSignal,
  onReady: (local: File) => Promise<'keep' | 'remove'>,
) {
  if (signal.aborted) return;
  cleanPreviewCopies();
  if (file.size > Paths.availableDiskSpace) throw Error('diskFull');
  const dir = new Directory(Paths.cache, folder, Date.now() + '-' + sequence++);
  dir.create({ intermediates: true });
  let keep = false;
  try {
    const { uri, headers } = source(ctx, file);
    const local = new File(dir, localName(file.path));
    const out = await File.createDownloadTask(uri, local, {
      headers,
      signal,
      sessionType: 'foreground',
    }).downloadAsync();
    if (signal.aborted || AppState.currentState === 'background') return;
    if (!out?.exists || out.size !== file.size) throw Error('changed');
    keep = (await onReady(out)) === 'keep';
  } finally {
    // Android choosers and native previews can resolve before the recipient reads the file.
    if (keep) setTimeout(() => remove(dir), lifetime);
    else remove(dir);
  }
}
