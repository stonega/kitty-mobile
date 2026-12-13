import { requireOptionalNativeModule } from 'expo';
import { Directory, File, Paths } from 'expo-file-system';
import { missingBytes, vad, type ModelAsset, type SpeechLanguage } from './dictation';

type StreamEvent = { id: string } & (
  | { type: 'ready' | 'mic' | 'model' }
  | { type: 'level'; levels: number[] }
  | { type: 'text' | 'end'; json: string }
);

interface DictationModule {
  sha256(uri: string): Promise<string>;
  start(id: string, model: string, vad: string, language: string): void;
  stop(id: string): void;
  cancel(id: string): void;
  addListener(name: 'onStream', listener: (event: StreamEvent) => void): { remove(): void };
}

// Expo Go can still use all the other prompt features.
export const dictation = requireOptionalNativeModule<DictationModule>('KittyDictation');
const folder = () => new Directory(Paths.cache, 'tinyasr');
const fileFor = (asset: ModelAsset) => new File(folder(), asset.file);

export function downloadSize(language: SpeechLanguage) {
  return missingBytes(language, asset => fileFor(asset).size === asset.bytes);
}

export async function prepareSpeech(
  language: SpeechLanguage,
  signal: AbortSignal,
  onProgress: (value: number) => void,
) {
  if (!dictation) throw new Error('Missing TinyASR module');
  const dir = folder();
  dir.create({ idempotent: true, intermediates: true });
  const total = downloadSize(language);
  const check = () => {
    if (signal.aborted) throw new Error('Cancelled');
  };
  let done = 0;
  for (const asset of [vad, language.model]) {
    check();
    const file = fileFor(asset);
    if (file.exists) {
      if (file.size === asset.bytes && await dictation.sha256(file.uri) === asset.sha256) continue;
      check();
      file.delete();
      // Prompt before transferring data again if a previously installed pack was corrupted.
      if (!total) throw new Error('Corrupt speech model');
    }
    check();
    if (!total) throw new Error('Speech model evicted');
    const temp = new File(dir, asset.file + '.' + Date.now() + '.part');
    const temporaryUri = temp.uri;
    try {
      const task = File.createDownloadTask(asset.url, temp, {
        signal,
        sessionType: 'foreground',
        onProgress: ({ bytesWritten }) => {
          if (!signal.aborted) onProgress(Math.min(1, (done + bytesWritten) / total));
        },
      });
      const result = await task.downloadAsync();
      check();
      if (!result || result.size !== asset.bytes || await dictation.sha256(result.uri) !== asset.sha256) {
        throw new Error('Invalid speech model');
      }
      check();
      // move() is asynchronous and changes the source object's URI on success.
      await result.move(file);
      done += asset.bytes;
    } finally {
      const leftover = new File(temporaryUri);
      if (leftover.exists) leftover.delete();
    }
  }
  check();
  return { model: fileFor(language.model).uri, vad: fileFor(vad).uri };
}
