import * as http from 'http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OPENROUTER_KEY_EXCHANGE_URL, OpenRouterAuth, isValidKeyShape, readBounded } from '../OpenRouterAuth.js';

function get(url: string, headers: Record<string, string> = {}, method = 'GET'): Promise<{ status: number; body: string; csp?: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, csp: res.headers['content-security-policy'] as string | undefined }));
    });
    req.on('error', reject);
    req.end();
  });
}

function setup(opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}) {
  const opened: string[] = [];
  const saved: string[] = [];
  const focus = vi.fn();
  let opener: (u: string) => void = () => undefined;
  const openedPromise = new Promise<string>((r) => { opener = r; });
  const auth = new OpenRouterAuth({
    openExternal: async (u) => { opened.push(u); opener(u); },
    saveKey: (k) => { saved.push(k); },
    focusWindow: focus,
    fetchImpl: opts.fetchImpl ?? (async () => new Response(JSON.stringify({ key: 'sk-or-v1-abcdefghijkl' }), { status: 200 })),
    timeoutMs: opts.timeoutMs,
  });
  return { auth, opened, saved, focus, openedPromise };
}

const parse = (u: string) => {
  const url = new URL(u);
  const cb = new URL(url.searchParams.get('callback_url')!);
  return { url, cb, state: url.searchParams.get('state')! };
};

let running: OpenRouterAuth | null = null;
afterEach(() => { running?.cancel(); running = null; });

describe('OpenRouterAuth', () => {
  it('opens only the fixed OpenRouter origin with PKCE S256, state and a modest limit', async () => {
    const t = setup(); running = t.auth;
    const p = t.auth.start();
    const { url, cb } = parse(await t.openedPromise);
    expect(url.origin + url.pathname).toBe('https://openrouter.ai/auth');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get('limit')).toBe('5');
    expect(cb.hostname).toBe('localhost');
    t.auth.cancel();
    expect(await p).toEqual({ ok: false, canceled: true });
  });

  it('completes the happy path: saves the key, focuses the window, never returns the key', async () => {
    const calls: Array<{ url: string; body: Record<string, string> }> = [];
    const t = setup({ fetchImpl: (async (u: string, init: RequestInit) => {
      calls.push({ url: u, body: JSON.parse(init.body as string) });
      return new Response(JSON.stringify({ key: 'sk-or-v1-abcdefghijkl' }), { status: 200 });
    }) as unknown as typeof fetch });
    running = t.auth;
    const p = t.auth.start();
    const { url, cb, state } = parse(await t.openedPromise);
    const res = await get(`http://127.0.0.1:${cb.port}/callback?code=abc123&state=${state}`);
    expect(res.status).toBe(200);
    expect(res.body).toContain("You're signed in");
    expect(res.csp).toContain("default-src 'none'");
    const result = await p;
    expect(result).toEqual({ ok: true });
    expect(JSON.stringify(result)).not.toContain('sk-or');
    expect(t.saved).toEqual(['sk-or-v1-abcdefghijkl']);
    expect(t.focus).toHaveBeenCalled();
    expect(calls[0].url).toBe(OPENROUTER_KEY_EXCHANGE_URL);
    expect(calls[0].body).toMatchObject({ code: 'abc123', code_challenge_method: 'S256' });
    expect(calls[0].body.code_verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get('code_challenge')).not.toBe(calls[0].body.code_verifier);
  });

  it('does not echo query values in the callback page', async () => {
    const t = setup(); running = t.auth;
    const p = t.auth.start();
    const { cb, state } = parse(await t.openedPromise);
    const res = await get(`http://127.0.0.1:${cb.port}/callback?code=zzzMARKER&state=${state}`);
    expect(res.body).not.toContain('zzzMARKER');
    expect(res.body).not.toContain(state);
    await p;
  });

  it('rejects wrong state, missing state, wrong path, wrong method, bad host, bad code with 404 and keeps waiting', async () => {
    const t = setup(); running = t.auth;
    const p = t.auth.start();
    const { cb, state } = parse(await t.openedPromise);
    const base = `http://127.0.0.1:${cb.port}`;
    expect((await get(`${base}/callback?code=abc&state=wrong`)).status).toBe(404);
    expect((await get(`${base}/callback?code=abc`)).status).toBe(404);
    expect((await get(`${base}/other?code=abc&state=${state}`)).status).toBe(404);
    expect((await get(`${base}/callback?code=abc&state=${state}`, {}, 'POST')).status).toBe(404);
    expect((await get(`${base}/callback?code=abc&state=${state}`, { Host: 'evil.example' })).status).toBe(404);
    expect((await get(`${base}/callback?code=a%20b&state=${state}`)).status).toBe(404);
    expect(t.auth.isWaiting()).toBe(true);
    expect(t.saved).toEqual([]);
    t.auth.cancel();
    await p;
  });

  it('accepts exactly one callback and closes the listener afterwards', async () => {
    const t = setup(); running = t.auth;
    const p = t.auth.start();
    const { cb, state } = parse(await t.openedPromise);
    const base = `http://127.0.0.1:${cb.port}`;
    expect((await get(`${base}/callback?code=abc&state=${state}`)).status).toBe(200);
    await p;
    await expect(get(`${base}/callback?code=abc&state=${state}`)).rejects.toThrow();
    expect(t.auth.isWaiting()).toBe(false);
  });

  it('a second start cancels the first and closes its listener', async () => {
    const t = setup(); running = t.auth;
    const first = t.auth.start();
    const { cb } = parse(await t.openedPromise);
    const second = t.auth.start();
    expect(await first).toEqual({ ok: false, canceled: true });
    await expect(get(`http://127.0.0.1:${cb.port}/callback`)).rejects.toThrow();
    t.auth.cancel();
    expect(await second).toEqual({ ok: false, canceled: true });
  });

  it('times out with a plain-language error', async () => {
    const t = setup({ timeoutMs: 50 }); running = t.auth;
    const result = await t.auth.start();
    expect(result.ok).toBe(false);
    expect(result.canceled).toBeUndefined();
    expect(result.error).toMatch(/too long/);
  });

  it('fails without saving when the exchange is rejected, malformed or the key is oddly shaped', async () => {
    for (const response of [
      () => new Response('nope', { status: 403 }),
      () => new Response('not json', { status: 200 }),
      () => new Response(JSON.stringify({ key: 'has space inside-key' }), { status: 200 }),
      () => new Response(JSON.stringify({ key: 42 }), { status: 200 }),
      () => new Response(JSON.stringify({ key: 'x'.repeat(600) }), { status: 200 }),
    ]) {
      const t = setup({ fetchImpl: (async () => response()) as unknown as typeof fetch });
      const p = t.auth.start();
      const { cb, state } = parse(await t.openedPromise);
      await get(`http://127.0.0.1:${cb.port}/callback?code=abc&state=${state}`);
      const result = await p;
      expect(result.ok).toBe(false);
      expect(t.saved).toEqual([]);
      expect(t.focus).not.toHaveBeenCalled();
    }
  });

  it('bounds the response size', async () => {
    await expect(readBounded(new Response('x'.repeat(100_000)), 1024)).rejects.toThrow(/too large/);
    expect(await readBounded(new Response('ok'), 1024)).toBe('ok');
  });

  it('validates key shape', () => {
    expect(isValidKeyShape('sk-or-v1-abcdefgh')).toBe(true);
    for (const bad of ['', 'short', 'has space here', 'a\nb-longenough', 5, null, 'x'.repeat(513)]) {
      expect(isValidKeyShape(bad)).toBe(false);
    }
  });
});
