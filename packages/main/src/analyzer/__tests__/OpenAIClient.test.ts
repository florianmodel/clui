import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenAIClient, resolveOpenRouterModel } from '../OpenAIClient.js';
import { MODELS } from '../models.js';

function mockFetch(response: { ok: boolean; status?: number; json?: unknown; text?: string }) {
  const fn = vi.fn(async (_url: string, _init?: RequestInit) => ({
    ok: response.ok,
    status: response.status ?? (response.ok ? 200 : 500),
    json: async () => response.json ?? {},
    text: async () => response.text ?? '',
  }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('resolveOpenRouterModel', () => {
  it('uses the default for missing or malformed slugs', () => {
    expect(resolveOpenRouterModel(undefined)).toBe(MODELS.openrouter);
    expect(resolveOpenRouterModel('')).toBe(MODELS.openrouter);
    expect(resolveOpenRouterModel('not a slug')).toBe(MODELS.openrouter);
  });

  it('keeps a valid slug', () => {
    expect(resolveOpenRouterModel('openai/gpt-4o-mini')).toBe('openai/gpt-4o-mini');
  });
});

describe('OpenAIClient', () => {
  it('sends OpenRouter requests to openrouter.ai with the chosen model', async () => {
    const fetchMock = mockFetch({ ok: true, json: { choices: [{ message: { content: 'hi' } }] } });
    const out = await OpenAIClient.forOpenRouter('sk-or-v1-test', 'openai/gpt-4o-mini').rawComplete('hello');
    expect(out).toBe('hi');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer sk-or-v1-test');
    expect(JSON.parse(init!.body as string).model).toBe('openai/gpt-4o-mini');
  });

  it('still sends plain OpenAI requests to api.openai.com', async () => {
    const fetchMock = mockFetch({ ok: true, json: { choices: [{ message: { content: 'hi' } }] } });
    await new OpenAIClient('sk-proj-test').rawComplete('hello');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(JSON.parse(init!.body as string).model).toBe(MODELS.openai);
  });

  it('names the provider in API errors', async () => {
    mockFetch({ ok: false, status: 402, text: 'Insufficient credits' });
    await expect(OpenAIClient.forOpenRouter('k').rawComplete('x')).rejects.toThrow('OpenRouter API error 402: Insufficient credits');
  });

  it('validates an OpenRouter key without spending tokens', async () => {
    const fetchMock = mockFetch({ ok: false, status: 401, json: { error: { message: 'No auth credentials found' } } });
    expect(await OpenAIClient.validateOpenRouterKey('bad')).toEqual({ ok: false, error: 'No auth credentials found' });
    expect(fetchMock.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/key');
    expect(fetchMock.mock.calls[0][1]?.method).toBeUndefined();
  });
});
