import type { AppLanguage } from '@gui-bridge/shared';

/**
 * One area's messages: English is the source; every other language must have
 * every key (the compiler checks). Placeholders look like {name}. Plurals use
 * the suffixes _zero/_one/_two/_few/_many/_other, chosen by Intl.PluralRules
 * when a {count} is passed; English only needs _one and _other.
 */
export type Translations<T extends Record<string, string>> = Record<Exclude<AppLanguage, 'en'>, { [K in keyof T]: string } & Record<string, string>>;
