import type { DeliverPrompt, PromptDraft, PromptDrafts } from './promptDrafts';

// Kept in sync with modules/kitty-dictation/native/build.sh. Hashes cover the gzip files.
const revision = '70ba462fabf7683f1da0252f8223a94396aca4f6';

function asset(name: string, bytes: number, sha256: string) {
  return {
    bytes, sha256, file: sha256 + '.gz',
    url: 'https://raw.githubusercontent.com/dkaraush/tinyasr/' + revision + '/models/' + name + '.gz',
  };
}

export type ModelAsset = ReturnType<typeof asset>;
export const vad = asset('silero_vad.onnx', 1936861, '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13');
const chinese = asset('zh.tzf', 37248441, '5c381dab6ed388ac485c957835e3fe0d67edaebf00c98163b0666dabab478eea');

export const languages = [
  { code: 'zh-Hans', label: '简体中文', model: chinese },
  { code: 'zh-Hant', label: '繁體中文', model: chinese },
  { code: 'en', label: 'English', model: asset('en-ru-uk.tzf', 33400935, '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53') },
  { code: 'ja', label: '日本語', model: asset('ja.tzf', 38764152, 'a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7') },
  { code: 'ko', label: '한국어', model: asset('ko.tzf', 37771646, '90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0') },
  { code: 'de', label: 'Deutsch', model: asset('fr-de.tzf', 32274593, 'bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226') },
  { code: 'es', label: 'Español', model: asset('en-es-it-pt.tzf', 32201841, '7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20') },
] as const;
export type SpeechLanguage = typeof languages[number];

export function speechLanguage(code: string) {
  return languages.find(l => l.code === code || (code === 'zh' && l.model === chinese)) ?? languages[2];
}

export function missingBytes(language: SpeechLanguage, installed: (asset: ModelAsset) => boolean) {
  return [vad, language.model].reduce((n, a) => n + (installed(a) ? 0 : a.bytes), 0);
}

export interface Transcript {
  committed: string;
  partial: string;
}

export const emptyTranscript: Transcript = { committed: '', partial: '' };

// Three real RMS samples per microphone packet. Keep one extra packet for scrolling.
export const wavePacket = 3;
export const waveColumns = 144;
export const silentLevels = (): number[] => Array(waveColumns + wavePacket).fill(0);

export function appendLevels(history: number[], packet: number[]) {
  const next = history.slice(packet.length);
  let previous = history[history.length - 1] ?? 0;
  for (const rms of packet) {
    // Lift soft syllables, round off loud peaks and let the tail settle gradually.
    const amplitude = 1 - Math.exp(-3.8 * Math.sqrt(Math.max(0, rms - .002)));
    const smooth = previous + (amplitude - previous) * (amplitude > previous ? .88 : .58);
    previous = smooth < .025 ? 0 : smooth;
    next.push(previous);
  }
  return next;
}

interface Word { text: string; join?: boolean }
type Event =
  | { type: 'partial'; open: Word[]; tail: Word[] }
  | { type: 'commit' | 'replace'; words: Word[] }
  | { type: 'language' | 'eou' };

function append(text: string, words: Word[]) {
  for (const word of words) {
    if (text && !word.join) text += ' ';
    text += word.text;
  }
  return text;
}

// TinyASR rewrites the open phrase. Only commits survive a subsequent partial or finish.
export function reduceTranscript(previous: Transcript, json: string): Transcript {
  let { committed, partial } = previous;
  for (const event of JSON.parse(json) as Event[]) {
    if (event.type === 'commit' || event.type === 'replace') {
      committed = append(event.type === 'replace' ? '' : committed, event.words);
      partial = '';
    } else if (event.type === 'partial') {
      const full = append(append(committed, event.open), event.tail);
      partial = full.slice(committed.length);
    }
  }
  return { committed, partial };
}

export const MAX_PROMPT = 8000;

export function appendDictation(text: string, spoken: string) {
  // Only the input bar's Enter setting may submit a command.
  const words = spoken.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
  if (!words) return text;
  const separate = /[\p{Script=Latin}\d]$/u.test(text) && /^[\p{Script=Latin}\d]/u.test(words);
  const result = text + (separate ? ' ' : '') + words;
  return result.length <= MAX_PROMPT ? result : null;
}

export type DictationAction = 'draft' | { draft: PromptDraft; send: DeliverPrompt };

export function completeDictation(
  drafts: PromptDrafts, key: string, spoken: string, action: DictationAction,
): 'empty' | 'full' | undefined {
  const draft = drafts.get(key);
  const text = appendDictation(draft.text, spoken);
  if (text === null) return 'full';
  if (text === draft.text) return 'empty';
  drafts.update(key, { text });
  // Only send the draft the user saw, never a late clipboard attachment or another edit.
  if (action !== 'draft' && draft === action.draft && !draft.sending) {
    void drafts.send(key, drafts.get(key), action.send);
  }
}
