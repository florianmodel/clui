import { describe, expect, it } from 'vitest';
import { hasLLMKey, maskConfigSecrets, sanitizeConfigUpdate } from '../llm-config.js';

describe('maskConfigSecrets', () => {
  it('never returns plaintext for any provider key', () => {
    const config = {
      anthropicApiKey: 'sk-ant-api03-secretsecretsecret',
      openaiApiKey: 'sk-proj-secretsecretsecret',
      openrouterApiKey: 'sk-or-v1-secretsecretsecret',
      openrouterModel: 'vendor/model',
    };
    const masked = maskConfigSecrets(config);
    for (const field of ['anthropicApiKey', 'openaiApiKey', 'openrouterApiKey'] as const) {
      expect(masked[field]).toBeTruthy();
      expect(masked[field]).not.toBe(config[field]);
      expect(masked[field]).not.toContain('secretsecret');
    }
    expect(masked.openrouterModel).toBe('vendor/model');
  });

  it('fully hides short keys', () => {
    expect(maskConfigSecrets({ openrouterApiKey: 'short' }).openrouterApiKey).toBe('••••');
  });
});

describe('hasLLMKey', () => {
  it('counts an OpenRouter key', () => {
    expect(hasLLMKey({})).toBe(false);
    expect(hasLLMKey({ openrouterApiKey: 'sk-or-v1-x' })).toBe(true);
  });
});

describe('sanitizeConfigUpdate', () => {
  it('accepts only explicit boolean automatic repair preferences', () => {
    expect(sanitizeConfigUpdate({ autoRepair: true }).autoRepair).toBe(true);
    expect(sanitizeConfigUpdate({ autoRepair: false }).autoRepair).toBe(false);
    expect(sanitizeConfigUpdate({ autoRepair: 'true' as never })).toEqual({});
    expect(sanitizeConfigUpdate({})).toEqual({});
  });

  it('accepts well-formed model slugs and trims them', () => {
    expect(sanitizeConfigUpdate({ openrouterModel: ' anthropic/claude-haiku-4.5 ' }).openrouterModel).toBe('anthropic/claude-haiku-4.5');
    expect(sanitizeConfigUpdate({ openrouterModel: 'meta-llama/llama-3.3-70b-instruct:free' }).openrouterModel).toBe('meta-llama/llama-3.3-70b-instruct:free');
  });

  it('clears the override on an empty model', () => {
    const out = sanitizeConfigUpdate({ openrouterModel: '   ' });
    expect('openrouterModel' in out).toBe(true);
    expect(out.openrouterModel).toBeUndefined();
  });

  it.each([
    'no-slash',
    '../../etc/passwd',
    'vendor/model\nX-Injected: 1',
    'https://evil.example/v1',
    'vendor/model"}',
    'vendor/' + 'a'.repeat(200),
    42 as unknown as string,
    { toString: () => 'vendor/model' } as unknown as string,
  ])('rejects malformed model %j', (model) => {
    if (typeof model !== 'string') {
      // Non-strings are treated as "clear the override", never persisted.
      expect(sanitizeConfigUpdate({ openrouterModel: model }).openrouterModel).toBeUndefined();
    } else {
      expect(() => sanitizeConfigUpdate({ openrouterModel: model })).toThrow(/OpenRouter model name/);
    }
  });

  it('drops unknown providers and keeps known ones', () => {
    expect('llmProvider' in sanitizeConfigUpdate({ llmProvider: 'evil' as never })).toBe(false);
    expect(sanitizeConfigUpdate({ llmProvider: 'openrouter' }).llmProvider).toBe('openrouter');
  });

  it('leaves unrelated fields untouched', () => {
    expect(sanitizeConfigUpdate({ mockMode: true, uiMode: 'classic' })).toEqual({ mockMode: true, uiMode: 'classic' });
  });
});
