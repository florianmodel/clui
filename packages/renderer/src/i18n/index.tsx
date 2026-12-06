import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { languageFromLocales, languageInfo, resolveLanguage, type AppLanguage, type LanguageSetting } from '@gui-bridge/shared';
import { CATALOG, type MessageKey } from './catalog.js';

export type { MessageKey } from './catalog.js';
export type Vars = Record<string, string | number>;

const PLURAL_SUFFIXES = ['zero', 'one', 'two', 'few', 'many', 'other'];

/** Translate `key` into `language`, falling back to English, then to the key itself. */
export function translate(language: AppLanguage, key: MessageKey | (string & {}), vars?: Vars): string {
  const table = CATALOG[language] ?? CATALOG.en;
  let template: string | undefined;
  if (vars && typeof vars.count === 'number') {
    const form = new Intl.PluralRules(language).select(vars.count);
    template = table[`${key}_${form}`] ?? table[`${key}_other`]
      ?? CATALOG.en[`${key}_${new Intl.PluralRules('en').select(vars.count)}`] ?? CATALOG.en[`${key}_other`];
  }
  template ??= table[key] ?? CATALOG.en[key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    if (value === undefined) return match;
    return typeof value === 'number' ? new Intl.NumberFormat(language).format(value) : value;
  });
}

export function isPluralSuffix(key: string): boolean {
  const i = key.lastIndexOf('_');
  return i > 0 && PLURAL_SUFFIXES.includes(key.slice(i + 1));
}

export function systemLanguage(): AppLanguage {
  return languageFromLocales(typeof navigator === 'undefined' ? [] : navigator.languages);
}

// The current language for code outside React (formatters, list models).
let currentLanguage: AppLanguage = systemLanguage();
export function getLanguage(): AppLanguage { return currentLanguage; }
/** Translate with the language the app currently shows. */
export function t(key: MessageKey | (string & {}), vars?: Vars): string {
  return translate(currentLanguage, key, vars);
}

interface I18nValue {
  language: AppLanguage;
  setting: LanguageSetting;
  setSetting: (setting: LanguageSetting) => Promise<void>;
  t: (key: MessageKey | (string & {}), vars?: Vars) => string;
}

const I18nContext = createContext<I18nValue>({
  language: currentLanguage,
  setting: 'system',
  setSetting: async () => {},
  t: (key, vars) => translate(currentLanguage, key, vars),
});

function apply(language: AppLanguage): void {
  currentLanguage = language;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = language;
    document.documentElement.dir = languageInfo(language).dir;
  }
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [setting, setSettingState] = useState<LanguageSetting>('system');
  const language = resolveLanguage(setting, typeof navigator === 'undefined' ? [] : navigator.languages);
  apply(language);

  useEffect(() => {
    let alive = true;
    void window.electronAPI?.config.get().then((res) => {
      if (alive && res?.config?.language) setSettingState(res.config.language);
    }).catch(() => {});
    return () => { alive = false; };
  }, []);

  const setSetting = useCallback(async (next: LanguageSetting) => {
    setSettingState(next);
    await window.electronAPI.config.set({ language: next });
  }, []);

  const value = useMemo<I18nValue>(() => ({
    language,
    setting,
    setSetting,
    t: (key, vars) => translate(language, key, vars),
  }), [language, setting, setSetting]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** The translate function for the language the app shows: `const t = useT(); t('common.back')`. */
export function useT(): I18nValue['t'] {
  return useContext(I18nContext).t;
}

export function useLanguage(): I18nValue {
  return useContext(I18nContext);
}
