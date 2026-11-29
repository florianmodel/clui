import { OPENROUTER_MODEL_PATTERN } from '@gui-bridge/shared';
import type { CapabilityDump, UISchema } from '@gui-bridge/shared';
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

  constructor(apiKey: string, endpoint: CompatibleEndpoint = OPENAI_ENDPOINT) {
    this.apiKey = apiKey;
    this.endpoint = endpoint;
  }

  /** Client for OpenRouter using the user's chosen model (or the default). */
  static forOpenRouter(apiKey: string, model?: string): OpenAIClient {
    return new OpenAIClient(apiKey, {
      label: 'OpenRouter',
      url: OPENROUTER_API_URL,
      model: resolveOpenRouterModel(model),
      // Optional attribution headers documented by OpenRouter.
      extraHeaders: { 'X-Title': 'CLUI' },
    });
  }

  async generateUISchema(dump: CapabilityDump, dockerImage: string, options?: GenerateOptions): Promise<{ schema: UISchema; warnings: string[] }> {
    const text = await this.complete(buildSchemaGenerationPrompt(dump, dockerImage, options));
    const { schema, warnings } = this.validator.parseWithWarnings(text);
    schema.dockerImage = dockerImage;
    return { schema, warnings };
  }

  async refineUISchema(
    currentSchema: UISchema,
    dump: CapabilityDump,
    dockerImage: string,
    feedback?: string,
  ): Promise<UISchema> {
    const text = await this.complete(buildRefinementPrompt(currentSchema, dump, feedback));
    const { schema: refined, warnings } = this.validator.parseWithWarnings(text);
    if (warnings.length > 0) {
      throw new Error(`Refined schema is invalid: ${warnings.join('; ')}`);
    }
    refined.dockerImage = dockerImage;
    return refined;
  }

  async rawComplete(prompt: string, maxTokens?: number): Promise<string> {
    return this.complete(prompt, maxTokens ?? TOKEN_LIMITS.commandFix);
  }

  private async complete(content: string, maxTokens: number = MAX_TOKENS): Promise<string> {
    const { label, url, model, extraHeaders } = this.endpoint;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        ...extraHeaders,
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        messages: [{ role: 'user', content }],
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`${label} API error ${res.status}: ${body.slice(0, 500)}`);
    }

    const data = (await res.json()) as {
      choices: Array<{ message: { content: string } }>;
    };
    const responseContent = data.choices?.[0]?.message?.content;
    if (!responseContent) {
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
