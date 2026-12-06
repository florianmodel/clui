import { app } from 'electron';
import { resolveLanguage, type AppLanguage } from '@gui-bridge/shared';
import { configManager } from './config/ConfigManager.js';

/** The language CLUI speaks: the one chosen in Settings, else the computer's. */
export function appLanguage(): AppLanguage {
  let system: string[] = [];
  try { system = app.getPreferredSystemLanguages(); } catch { system = [app.getLocale()]; }
  return resolveLanguage(configManager.getConfig().language, system);
}
