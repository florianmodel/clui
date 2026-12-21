import { OPENROUTER_MODEL_PATTERN, isLanguageSetting } from '@gui-bridge/shared';
import type { AppConfig, ConfigSetRequest } from '@gui-bridge/shared';

/** Config fields holding API keys: encrypted at rest and masked before crossing IPC. */
export const SECRET_CONFIG_FIELDS = ['anthropicApiKey', 'openaiApiKey', 'openrouterApiKey'] as const;

const LLM_PROVIDERS = ['anthropic', 'openai', 'openrouter'] as const;

/** True when at least one LLM provider key is configured. */
export function hasLLMKey(config: AppConfig): boolean {
  return SECRET_CONFIG_FIELDS.some((field) => !!config[field]);
}

/** Replace API key values with short, non-reversible previews. */
export function maskConfigSecrets(config: AppConfig): AppConfig {
  const maskKey = (value: string | undefined): string | undefined => {
    if (!value) return value;
    if (value.length <= 8) return '••••';
    return `${value.slice(0, 3)}…${value.slice(-4)}`;
  };
  const masked: AppConfig = { ...config };
  for (const field of SECRET_CONFIG_FIELDS) masked[field] = maskKey(config[field]);
  return masked;
}

/**
 * Validate the LLM-routing fields of a renderer-supplied config update.
 * An unknown provider is dropped; an empty model clears the override (the
 * default is used); a malformed model slug is rejected with a readable error.
 */
export function sanitizeConfigUpdate(req: ConfigSetRequest): ConfigSetRequest {
  const out: ConfigSetRequest = { ...req };

  if ('llmProvider' in out && !LLM_PROVIDERS.includes(out.llmProvider as (typeof LLM_PROVIDERS)[number])) {
    delete out.llmProvider;
  }

  if ('openrouterModel' in out) {
    const model = typeof out.openrouterModel === 'string' ? out.openrouterModel.trim() : '';
    if (model === '') {
      out.openrouterModel = undefined;
    } else if (!OPENROUTER_MODEL_PATTERN.test(model)) {
      throw new Error('That does not look like an OpenRouter model name. Use the form "vendor/model", for example "openai/gpt-6-luna".');
    } else {
      out.openrouterModel = model;
    }
  }

  if (typeof out.autoRepair !== 'boolean') delete out.autoRepair;

  if ('language' in out && !isLanguageSetting(out.language)) delete out.language;

  return out;
}
