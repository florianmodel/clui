import { codexComplete, withModelFallback } from './CodexResponses.js';
import { DEFAULT_OPENROUTER_MODEL, CODEX_MODEL, WORKFLOW_MODEL, OPENROUTER_MODEL_PATTERN } from '@gui-bridge/shared';
import type { AppLanguage, CapabilityDump, UISchema } from '@gui-bridge/shared';
import { buildSchemaGenerationPrompt, buildRefinementPrompt } from './prompts/generate-schema.js';
import { SchemaValidator } from './SchemaValidator.js';
import type { GenerateOptions, ILLMClient } from './LLMClient.js';
import { MODELS, TOKEN_LIMITS } from './models.js';

const OPENAI_API_URL = 'https://api.openai.com/v1/chat/completions';
const OPENROUTER_API_URL = 'https://openrouter.ai/api/v1/chat/completions';
const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key';
const MODEL = MODELS.openai;
const MAX_TOKENS = TOKEN_LIMITS.schemaGeneration;

/** Endpoint settings for an OpenAI-compatible chat-completions API. Main-owned: never renderer-supplied. */
interface CompatibleEndpoint {
  /** Human-readable provider name used in error messages. */
  label: string;
  url: string;
  model: string;
  planning?: boolean;
  fallback?: string;
  extraHeaders?: Record<string, string>;
}

const OPENAI_ENDPOINT: CompatibleEndpoint = { label: 'OpenAI', url: OPENAI_API_URL, model: MODEL };

/**
 * Resolve the OpenRouter model slug. Anything that does not look like a
 * "vendor/model" slug falls back to the default instead of being sent upstream.
 */
export function resolveOpenRouterModel(model: string | undefined): string {
  const trimmed = model?.trim();
  return trimmed && OPENROUTER_MODEL_PATTERN.test(trimmed) ? trimmed : MODELS.openrouter;
}

/** OpenAI-compatible LLM client. Defaults to OpenAI (gpt-4o-mini); see `forOpenRouter`. */
export class OpenAIClient implements ILLMClient {
  private apiKey: string;
  private endpoint: CompatibleEndpoint;
  private validator = new SchemaValidator();

  constructor(apiKey: string, endpoint: CompatibleEndpoint = OPENAI_ENDPOINT, private readonly language: AppLanguage = 'en') {
    this.apiKey = apiKey;
    this.endpoint = endpoint;
  }

  static forPlanning(key: string, language: AppLanguage, router?: { model?: string }): OpenAIClient {
    if (router) {
      const client = OpenAIClient.forOpenRouter(key, router.model?.trim() || WORKFLOW_MODEL, language);
      client.endpoint.planning = true;
      if (!router.model?.trim()) client.endpoint.fallback = DEFAULT_OPENROUTER_MODEL;
      return client;
    }
    return new OpenAIClient(key, { ...OPENAI_ENDPOINT, model: CODEX_MODEL }, language);
  }

  get usesCodex(): boolean {
    return this.endpoint.model === CODEX_MODEL || this.endpoint.model === WORKFLOW_MODEL ||
      (this.endpoint.planning === true && this.endpoint.model === DEFAULT_OPENROUTER_MODEL);
  }

  /** Client for OpenRouter using the user's chosen model (or the default). */
  static forOpenRouter(apiKey: string, model?: string, language: AppLanguage = 'en'): OpenAIClient {
    return new OpenAIClient(apiKey, {
      label: 'OpenRouter',
      url: OPENROUTER_API_URL,
      model: resolveOpenRouterModel(model),
      // Optional attribution headers documented by OpenRouter.
      extraHeaders: { 'X-Title': 'CLUI' },
    }, language);
  }

  async generateUISchema(dump: CapabilityDump, dockerImage: string, options?: GenerateOptions, signal?: AbortSignal): Promise<{ schema: UISchema; warnings: string[] }> {
    const text = await this.complete(buildSchemaGenerationPrompt(dump, dockerImage, { ...options, language: this.language }), MAX_TOKENS, 60_000, signal);
    signal?.throwIfAborted();
    const { schema, warnings } = this.validator.parseWithWarnings(text);
    schema.dockerImage = dockerImage;
    return { schema, warnings };
  }

  async refineUISchema(
    currentSchema: UISchema,
    dump: CapabilityDump,
    dockerImage: string,
    feedback?: string,
    signal?: AbortSignal,
  ): Promise<UISchema> {
    const text = await this.complete(buildRefinementPrompt(currentSchema, dump, feedback, this.language), MAX_TOKENS, 60_000, signal);
    signal?.throwIfAborted();
    const { schema: refined, warnings } = this.validator.parseWithWarnings(text);
    if (warnings.length > 0) {
      throw new Error(`Refined schema is invalid: ${warnings.join('; ')}`);
    }
    refined.dockerImage = dockerImage;
    return refined;
  }

  async rawComplete(prompt: string, maxTokens?: number, timeoutMs?: number, signal?: AbortSignal): Promise<string> {
    return this.complete(prompt, maxTokens ?? TOKEN_LIMITS.commandFix, timeoutMs, signal);
  }

  private async complete(content: string, maxTokens: number = MAX_TOKENS, timeoutMs = 60_000, parent?: AbortSignal): Promise<string> {
    const { label, url, model, extraHeaders } = this.endpoint;
    const budget = this.usesCodex ? maxTokens + 2048 : maxTokens;
    if (url === OPENAI_API_URL && model === CODEX_MODEL) return codexComplete(this.apiKey, content, budget, timeoutMs, parent);
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
    signal.throwIfAborted();
    const res = await withModelFallback(model, this.endpoint.fallback, selected => fetch(url, {
      signal, redirect: 'error',
      method: 'POST',
      headers: {
        ...extraHeaders,
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: selected,
        max_tokens: budget,
        ...(this.usesCodex ? { reasoning: { effort: 'low', exclude: true } } : {}),
        messages: [{ role: 'user', content }],
      }),
    }));

    if (!res.ok) {
      if (this.usesCodex) throw new Error(`${label} API error ${res.status}`);
      const body = await res.text().catch(() => '');
      throw new Error(`${label} API error ${res.status}: ${body.slice(0, 500)}`);
    }

    const data = (await res.json()) as {
      choices: Array<{ message: { content: string }; finish_reason?: string }>;
    };
    const finish = data.choices?.[0]?.finish_reason;
    if (this.usesCodex && finish && finish !== 'stop') throw new Error('Incomplete planning response.');
    const responseContent = data.choices?.[0]?.message?.content;
    if (typeof responseContent !== 'string' || !responseContent.trim()) {
      throw new Error(`${label} returned no content (choices length: ${data.choices?.length ?? 0})`);
    }
    return responseContent;
  }

  static async validateKey(apiKey: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const res = await fetch(OPENAI_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: 5,
          messages: [{ role: 'user', content: 'Hi' }],
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: { message?: string } };
        return { ok: false, error: body?.error?.message ?? `HTTP ${res.status}` };
      }
      return { ok: true };
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Checks an OpenRouter key against the key-info endpoint (no tokens spent). */
  static async validateOpenRouterKey(apiKey: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const res = await fetch(OPENROUTER_KEY_URL, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: { message?: string } };
        return { ok: false, error: body?.error?.message ?? `HTTP ${res.status}` };
      }
      return { ok: true };
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
