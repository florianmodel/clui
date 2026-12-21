import { afterEach, describe, expect, it, vi } from 'vitest';
import { codexComplete, validateCodexKey } from './CodexResponses.js';

afterEach(() => vi.unstubAllGlobals());
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

describe('Codex Responses API', () => {
  it('sends bounded stateless low reasoning request and extracts assistant output_text', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ status: 'completed', output: [
      { type: 'reasoning', summary: [] }, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'answer' }] },
    ] }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(codexComplete('secret', 'prompt', 500)).resolves.toBe('answer');
    expect(fetchMock).toHaveBeenCalledWith('https://api.openai.com/v1/responses', expect.objectContaining({ redirect: 'error' }));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({ model: 'gpt-6.1-terra', input: 'prompt', store: false, tools: [], reasoning: { effort: 'low' }, max_output_tokens: 500 });
  });
  it('rejects incomplete responses and does not expose upstream error body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response({ status: 'incomplete', output: [] })));
    await expect(codexComplete('key', 'p', 100)).rejects.toThrow(/incomplete/);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ error: 'secret key leaked' }, 401)));
    await expect(codexComplete('secret', 'p', 100)).rejects.not.toThrow(/secret/);
  });
  it('rejects refusal-only output', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'no' }] }] })));
    await expect(codexComplete('key', 'p', 100)).rejects.toThrow(/no usable output/);
  });
  it('checks model access without sending a token-using request and sanitizes failures', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({}, 403));
    vi.stubGlobal('fetch', fetchMock);
    await expect(validateCodexKey('secret')).resolves.toEqual({ ok: false, error: 'OpenAI API key check failed (HTTP 403)' });
    expect(fetchMock).toHaveBeenCalledWith('https://api.openai.com/v1/models/gpt-6.1-terra', expect.objectContaining({ method: 'GET', redirect: 'error' }));
  });
});
