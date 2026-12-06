import type { AppLanguage } from '@gui-bridge/shared';
import * as common from './messages/common.js';
import * as shell from './messages/shell.js';
import * as assistant from './messages/assistant.js';
import * as setup from './messages/setup.js';
import * as jobs from './messages/jobs.js';
import * as feedback from './messages/feedback.js';

/** Every area of the app registers its messages here. */
const PARTS = [common, shell, assistant, setup, jobs, feedback] as const;

type PartKeys<P> = P extends { en: infer E } ? keyof E : never;
export type MessageKey = PartKeys<(typeof PARTS)[number]>;

export type Catalog = Record<AppLanguage, Record<string, string>>;

export const CATALOG: Catalog = (() => {
  const out = { en: {} } as Catalog;
  for (const part of PARTS) {
    Object.assign(out.en, part.en);
    for (const [lang, messages] of Object.entries(part.translations)) {
      out[lang as AppLanguage] = { ...(out[lang as AppLanguage] ?? {}), ...messages };
    }
  }
  return out;
})();
