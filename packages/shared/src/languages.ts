/**
 * Languages CLUI's own screens and the voice assistant can use. "system"
 * follows the computer's preferred languages, falling back to English.
 */
export const APP_LANGUAGES = [
  { code: 'en', name: 'English', english: 'English', dir: 'ltr' },
  { code: 'de', name: 'Deutsch', english: 'German', dir: 'ltr' },
  { code: 'fr', name: 'Français', english: 'French', dir: 'ltr' },
  { code: 'es', name: 'Español', english: 'Spanish', dir: 'ltr' },
  { code: 'pt', name: 'Português', english: 'Portuguese', dir: 'ltr' },
  { code: 'it', name: 'Italiano', english: 'Italian', dir: 'ltr' },
  { code: 'tr', name: 'Türkçe', english: 'Turkish', dir: 'ltr' },
  { code: 'ru', name: 'Русский', english: 'Russian', dir: 'ltr' },
  { code: 'ar', name: 'العربية', english: 'Arabic', dir: 'rtl' },
  { code: 'zh', name: '简体中文', english: 'Simplified Chinese', dir: 'ltr' },
  { code: 'ja', name: '日本語', english: 'Japanese', dir: 'ltr' },
  { code: 'ko', name: '한국어', english: 'Korean', dir: 'ltr' },
] as const;

export type AppLanguage = (typeof APP_LANGUAGES)[number]['code'];
export type LanguageSetting = AppLanguage | 'system';

const CODES = new Set<string>(APP_LANGUAGES.map((l) => l.code));

export function isAppLanguage(value: unknown): value is AppLanguage {
  return typeof value === 'string' && CODES.has(value);
}

export function isLanguageSetting(value: unknown): value is LanguageSetting {
  return value === 'system' || isAppLanguage(value);
}

/** The first supported language among the computer's preferred ones (e.g. "de-AT" → "de"). */
export function languageFromLocales(locales: readonly string[] | undefined): AppLanguage {
  for (const locale of locales ?? []) {
    const base = String(locale).toLowerCase().split(/[-_]/)[0];
    if (isAppLanguage(base)) return base;
  }
  return 'en';
}

export function resolveLanguage(setting: unknown, systemLocales: readonly string[] | undefined): AppLanguage {
  return isAppLanguage(setting) ? setting : languageFromLocales(systemLocales);
}

export function languageInfo(code: AppLanguage) {
  return APP_LANGUAGES.find((l) => l.code === code) ?? APP_LANGUAGES[0];
}
