import { createContext, useContext } from 'react';
import type { AppLanguage, SupportedLanguage } from '../types/kitty';
import type { zh } from './locales/zh';

export const LANGUAGE_OPTIONS: {
  id: AppLanguage;
  code: string;
  nativeLabel: string;
}[] = [
  { id: 'auto', code: 'AUTO', nativeLabel: 'System' },
  { id: 'zh', code: 'ZH', nativeLabel: '简体中文' },
  { id: 'en', code: 'EN', nativeLabel: 'English' },
  { id: 'ja', code: 'JA', nativeLabel: '日本語' },
  { id: 'ko', code: 'KO', nativeLabel: '한국어' },
  { id: 'de', code: 'DE', nativeLabel: 'Deutsch' },
  { id: 'es', code: 'ES', nativeLabel: 'Español' },
];

export type TranslationKey = keyof typeof zh;
export type TranslationMap = Record<TranslationKey, string>;

const loadedDictionaries: Partial<Record<SupportedLanguage, TranslationMap>> = {};

function getDictionary(lang: SupportedLanguage): TranslationMap {
  const cached = loadedDictionaries[lang];
  if (cached) return cached;

  let dict: TranslationMap;
  switch (lang) {
    case 'zh':
      dict = (require('./locales/zh') as typeof import('./locales/zh')).zh;
      break;
    case 'ja':
      dict = (require('./locales/ja') as typeof import('./locales/ja')).ja;
      break;
    case 'ko':
      dict = (require('./locales/ko') as typeof import('./locales/ko')).ko;
      break;
    case 'de':
      dict = (require('./locales/de') as typeof import('./locales/de')).de;
      break;
    case 'es':
      dict = (require('./locales/es') as typeof import('./locales/es')).es;
      break;
    case 'en':
    default:
      dict = (require('./locales/en') as typeof import('./locales/en')).en;
      break;
  }

  loadedDictionaries[lang] = dict;
  return dict;
}

let cachedSystemLanguage: SupportedLanguage | null = null;

export function detectSystemLanguage(): SupportedLanguage {
  if (cachedSystemLanguage) return cachedSystemLanguage;
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale?.toLowerCase() || '';
    if (locale.startsWith('zh')) return (cachedSystemLanguage = 'zh');
    if (locale.startsWith('ja')) return (cachedSystemLanguage = 'ja');
    if (locale.startsWith('ko')) return (cachedSystemLanguage = 'ko');
    if (locale.startsWith('de')) return (cachedSystemLanguage = 'de');
    if (locale.startsWith('es')) return (cachedSystemLanguage = 'es');
    if (locale.startsWith('en')) return (cachedSystemLanguage = 'en');
  } catch {
    // ignore
  }
  return (cachedSystemLanguage = 'en');
}

export function resolveLanguage(lang: AppLanguage): SupportedLanguage {
  return lang === 'auto' ? detectSystemLanguage() : lang;
}

let activeResolvedLanguage: SupportedLanguage | null = null;

function getActiveResolvedLanguage(): SupportedLanguage {
  if (activeResolvedLanguage === null) {
    activeResolvedLanguage = detectSystemLanguage();
  }
  return activeResolvedLanguage;
}

export function setGlobalResolvedLanguage(lang: SupportedLanguage): void {
  activeResolvedLanguage = lang;
}

export function formatTranslation(
  lang: SupportedLanguage,
  key: TranslationKey,
  params?: Record<string, string | number>,
): string {
  const dict = getDictionary(lang);
  let text = dict[key];
  if (text === undefined) {
    text = lang !== 'en' ? (getDictionary('en')[key] ?? key) : key;
  }
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}

export function translate(
  key: TranslationKey,
  params?: Record<string, string | number>,
): string {
  return formatTranslation(getActiveResolvedLanguage(), key, params);
}

export interface I18nContextValue {
  language: AppLanguage;
  resolvedLanguage: SupportedLanguage;
  setLanguage: (lang: AppLanguage) => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

export const I18nContext = createContext<I18nContextValue>({
  language: 'auto',
  get resolvedLanguage() {
    return getActiveResolvedLanguage();
  },
  setLanguage: () => {},
  t: (key, params) => formatTranslation(getActiveResolvedLanguage(), key, params),
});

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
