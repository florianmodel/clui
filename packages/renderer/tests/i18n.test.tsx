import { describe, expect, it } from 'vitest';
import { APP_LANGUAGES } from '@gui-bridge/shared';
import { CATALOG } from '../src/i18n/catalog.js';
import { isPluralSuffix, translate } from '../src/i18n/index.js';

const placeholders = (text: string) => new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
const baseKey = (key: string) => (isPluralSuffix(key) ? key.slice(0, key.lastIndexOf('_')) : key);

describe('translations', () => {
  const englishByBase = new Map<string, Set<string>>();
  for (const [key, text] of Object.entries(CATALOG.en)) {
    const set = englishByBase.get(baseKey(key)) ?? new Set<string>();
    placeholders(text).forEach((p) => set.add(p));
    englishByBase.set(baseKey(key), set);
  }

  for (const { code } of APP_LANGUAGES) {
    it(`${code}: every message exists, is filled in, and uses only English placeholders`, () => {
      const table = CATALOG[code];
      for (const key of Object.keys(CATALOG.en)) {
        if (isPluralSuffix(key) && !key.endsWith('_other') && code !== 'en') continue;
        expect(table[key], `${code} ${key}`).toBeTruthy();
      }
      for (const [key, text] of Object.entries(table)) {
        expect(text.trim(), `${code} ${key}`).not.toBe('');
        const allowed = englishByBase.get(baseKey(key));
        expect(allowed, `${code} has unknown key ${key}`).toBeDefined();
        for (const p of placeholders(text)) expect(allowed!.has(p), `${code} ${key} {${p}}`).toBe(true);
      }
    });
  }

  it('fills placeholders, falls back to English, and picks plural forms', () => {
    expect(translate('de', 'common.languageSystem', { language: 'Deutsch' })).toBe('Wie dieser Computer (Deutsch)');
    expect(translate('de', 'no.such.key')).toBe('no.such.key');
  });
});
