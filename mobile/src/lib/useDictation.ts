import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking } from 'react-native';
import { Camera } from 'expo-camera';
import * as SecureStore from 'expo-secure-store';
import {
  appendLevels, completeDictation, emptyTranscript, reduceTranscript, silentLevels,
  speechLanguage, type DictationAction, type SpeechLanguage,
} from './dictation';
import { dictation, downloadSize, prepareSpeech } from './speechModels';
import { promptDrafts } from './promptDrafts';
import { useI18n } from './i18n';

const preference = 'kitty_mobile_dictation_language';
type Phase = 'ready' | 'downloading' | 'preparing' | 'listening' | 'finishing';
type Failure = 'failed' | 'mic' | 'denied' | 'empty' | 'full';
let nextId = 0;

// Android's permission activity backgrounds the app, sometimes until just after
// the permission promise resolves. Never start capture while that UI is still up.
async function returnFromPermissionDialog() {
  if (AppState.currentState === 'active') return;
  await new Promise<void>(resolve => {
    const done = () => {
      clearTimeout(timeout);
      subscription.remove();
      resolve();
    };
    const timeout = setTimeout(done, 1500);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') done();
    });
  });
}

export function useDictation(sessionKey: string, dismiss: () => void, completion: DictationAction) {
  const { resolvedLanguage } = useI18n();
  const [language, setLanguage] = useState(() => speechLanguage(resolvedLanguage));
  const [phase, setPhase] = useState<Phase>('preparing');
  const [error, setError] = useState<Failure | null>(null);
  const [progress, setProgress] = useState(0);
  const [transcript, setTranscript] = useState(emptyTranscript);
  const [levels, setLevels] = useState(silentLevels);
  const [seconds, setSeconds] = useState(0);
  const active = useRef<{ id: string; abort: AbortController; asking: boolean; finishing: DictationAction | null } | null>(null);
  const last = useRef(emptyTranscript);
  const dismissRef = useRef(dismiss);
  useEffect(() => { dismissRef.current = dismiss; }, [dismiss]);

  const reset = useCallback(() => {
    const task = active.current;
    active.current = null;
    if (task) {
      task.abort.abort();
      dictation?.cancel(task.id);
    }
  }, []);

  const cancel = useCallback(() => {
    reset();
    dismissRef.current();
  }, [reset]);

  const fail = useCallback((reason: Failure) => {
    reset();
    setError(reason);
    setPhase('ready');
  }, [reset]);

  const choose = useCallback((next: SpeechLanguage) => {
    reset();
    setError(null);
    setTranscript(emptyTranscript);
    setLevels(silentLevels());
    setSeconds(0);
    setPhase('ready');
    setLanguage(next);
    void SecureStore.setItemAsync(preference, next.code).catch(() => {});
  }, [reset]);

  const begin = useCallback(async (selected: SpeechLanguage) => {
    if (!dictation || active.current) return;
    const task = { id: String(++nextId), abort: new AbortController(), asking: false, finishing: null };
    active.current = task;
    const downloading = downloadSize(selected) > 0;
    setError(null);
    setProgress(0);
    setSeconds(0);
    setLevels(silentLevels());
    last.current = emptyTranscript;
    setTranscript(emptyTranscript);
    setPhase(downloading ? 'downloading' : 'preparing');
    let failure: Failure = 'failed';
    try {
      const paths = await prepareSpeech(selected, task.abort.signal, setProgress);
      if (active.current !== task) return;
      // A long download should never turn the microphone on unexpectedly.
      if (downloading) {
        active.current = null;
        setPhase('ready');
        return;
      }
      failure = 'mic';
      let permission = await Camera.getMicrophonePermissionsAsync();
      if (active.current !== task) return;
      if (!permission.granted && permission.canAskAgain) {
        task.asking = true;
        permission = await Camera.requestMicrophonePermissionsAsync();
        await returnFromPermissionDialog();
        task.asking = false;
      }
      if (active.current !== task) return;
      if (!permission.granted) return fail(permission.canAskAgain ? 'mic' : 'denied');
      if (AppState.currentState !== 'active') return cancel();
      dictation.start(task.id, paths.model, paths.vad, selected.code);
    } catch {
      if (active.current === task) fail(failure);
    }
  }, [cancel, fail]);

  const finish = useCallback((intent: DictationAction) => {
    const task = active.current;
    if (!task || task.finishing) return;
    task.finishing = intent;
    setPhase('finishing');
    dictation?.stop(task.id);
  }, []);

  useEffect(() => {
    let mounted = true;
    const stream = dictation?.addListener('onStream', event => {
      const task = active.current;
      if (!task || task.id !== event.id) return;
      switch (event.type) {
        case 'mic': return fail('mic');
        case 'model': return fail('failed');
        case 'ready': return setPhase('listening');
        case 'level':
          setLevels(prev => appendLevels(prev, event.levels));
          return;
        case 'text':
        case 'end': {
          try {
            last.current = reduceTranscript(last.current, event.json);
          } catch {
            return fail('mic');
          }
          setTranscript(last.current);
          if (event.type !== 'end' || !task.finishing) return;
          const failure = completeDictation(promptDrafts, sessionKey, last.current.committed, task.finishing);
          if (failure) return fail(failure);
          cancel();
        }
      }
    });
    const lifecycle = AppState.addEventListener('change', state => {
      if (state === 'background' && !active.current?.asking) cancel();
    });
    void SecureStore.getItemAsync(preference).catch(() => null).then(saved => {
      if (!mounted) return;
      const selected = speechLanguage(saved ?? resolvedLanguage);
      setLanguage(selected);
      if (downloadSize(selected)) setPhase('ready');
      else void begin(selected);
    });
    return () => {
      mounted = false;
      reset();
      stream?.remove();
      lifecycle.remove();
    };
  }, [sessionKey, resolvedLanguage, begin, cancel, fail, reset]);

  useEffect(() => {
    if (phase === 'finishing') {
      const timeout = setTimeout(() => fail('mic'), 30000);
      return () => clearTimeout(timeout);
    }
    if (phase !== 'listening') return;
    const started = Date.now();
    const timer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - started) / 1000);
      setSeconds(elapsed);
      if (elapsed >= 600) finish('draft');
    }, 500);
    return () => clearInterval(timer);
  }, [phase, fail, finish]);

  const action = () => {
    if (phase === 'listening') finish(completion);
    else if (error === 'denied') void Linking.openSettings().catch(() => fail('mic'));
    else if (phase === 'ready') void begin(language);
  };
  return { language, phase, error, progress, seconds, levels, transcript, action, cancel, choose };
}
