import type { SupportedLanguage } from '../common/i18n/supported-languages';

/**
 * «Windows · браузер» — where a sign-in is, in the reader's language. Shared by
 * the code sign-in, the password sign-in and the administrator's view of a
 * person's devices (moved here 6 December 2026 so AuthService can use it
 * without importing the code service, which depends on it).
 */
const PLATFORM_WORDS: Record<string, Record<SupportedLanguage, string>> = {
  android: { ru: 'Android', de: 'Android', en: 'Android' },
  ios: { ru: 'iPhone или iPad', de: 'iPhone oder iPad', en: 'iPhone or iPad' },
  windows: { ru: 'Windows', de: 'Windows', en: 'Windows' },
  mac: { ru: 'Mac', de: 'Mac', en: 'Mac' },
  other: { ru: 'устройство', de: 'Gerät', en: 'device' },
};
const KIND_WORDS: Record<string, Record<SupportedLanguage, string>> = {
  app: { ru: 'приложение', de: 'App', en: 'app' },
  browser: { ru: 'браузер', de: 'Browser', en: 'browser' },
  homescreen: {
    ru: 'значок на экране',
    de: 'Symbol auf dem Startbildschirm',
    en: 'home screen icon',
  },
};

/** «Windows · браузер», in the reader's language. */
export function placeWords(
  platform: string | null,
  kind: string | null,
  lang: SupportedLanguage,
): string {
  const p = PLATFORM_WORDS[platform ?? 'other'] ?? PLATFORM_WORDS.other;
  const k = kind ? KIND_WORDS[kind] : undefined;
  return k ? `${p[lang]} · ${k[lang]}` : p[lang];
}
