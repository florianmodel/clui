import { CODEX_MODEL as MODEL, FALLBACK_MODEL } from '@gui-bridge/shared';
const RESPONSES_URL = 'https://api.openai.com/v1/responses';
const MODELS_URL = 'https://api.openai.com/v1/models/';
const DEFAULT_TIMEOUT_MS = 60_000;

function timeoutSignal(timeoutMs: number): AbortSignal {
  return AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, 10 * 60_000)));
}

export async function withModelFallback(primary: string, fallback: string | undefined, send: (model: string) => Promise<Response>) {
  const result = await send(primary);
  if (!fallback || (result.status !== 404 && result.status !== 503)) return result;
  await result.body?.cancel().catch(() => undefined);
  return send(fallback);
}

export async function codexComplete(apiKey: string, prompt: string, maxTokens: number, timeoutMs = DEFAULT_TIMEOUT_MS, parent?: AbortSignal): Promise<string> {
  const timeout = timeoutSignal(timeoutMs);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  signal.throwIfAborted();
  const res = await withModelFallback(MODEL, FALLBACK_MODEL, model => fetch(RESPONSES_URL, {
    method: 'POST', redirect: 'error', signal,
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, input: prompt, store: false, tools: [],
      reasoning: { effort: 'low' }, max_output_tokens: Math.max(256, Math.min(maxTokens, 32_000)) }),
  }));
  if (!res.ok) throw new Error(`OpenAI Responses API request failed (HTTP ${res.status})`);
  const data = await res.json() as { status?: string; output?: Array<{ type?: string; role?: string; content?: Array<{ type?: string; text?: string }> }> };
  if (data.status !== 'completed') throw new Error('OpenAI Responses API returned an incomplete response');
  if (data.output?.some(item => item.content?.some(part => part.type === 'refusal'))) throw new Error('OpenAI Responses API returned no usable output');
  const texts = (data.output ?? []).filter(item => item.type === 'message' && item.role === 'assistant')
    .flatMap(item => item.content ?? []).filter(part => part.type === 'output_text').map(part => part.text ?? '');
  if (!texts.length || texts.some(text => !text.trim())) throw new Error('OpenAI Responses API returned no usable output');
  return texts.join('');
}

export async function validateCodexKey(apiKey: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const signal = timeoutSignal(15_000);
    const res = await withModelFallback(MODEL, FALLBACK_MODEL, model => fetch(MODELS_URL + model, {
      method: 'GET', redirect: 'error', signal, headers: { Authorization: `Bearer ${apiKey}` },
    }));
    return res.ok ? { ok: true } : { ok: false, error: `OpenAI API key check failed (HTTP ${res.status})` };
  } catch {
    return { ok: false, error: 'Could not reach OpenAI to check the API key' };
  }
}
