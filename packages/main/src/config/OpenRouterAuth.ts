import * as crypto from 'crypto';
import * as http from 'http';
import type { AddressInfo } from 'net';
import type { OpenRouterSignInResult } from '@gui-bridge/shared';

/** Main-owned endpoints. Nothing here is ever supplied by the renderer. */
export const OPENROUTER_AUTH_URL = 'https://openrouter.ai/auth';
export const OPENROUTER_KEY_EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys';
export const CALLBACK_PATH = '/callback';
/** Prefilled spending limit (USD) on OpenRouter's approval page; the person can change it there. */
export const DEFAULT_SPEND_LIMIT_USD = 5;
export const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;
const EXCHANGE_TIMEOUT_MS = 20_000;
const MAX_RESPONSE_BYTES = 16 * 1024;

const CODE_PATTERN = /^[A-Za-z0-9._~-]{1,512}$/;
const KEY_PATTERN = /^\S{8,512}$/;

const CALLBACK_PAGE =
  '<!doctype html><meta charset="utf-8"><title>CLUI</title>' +
  '<body style="font-family:system-ui,sans-serif;padding:48px"><p>You\'re signed in. You can go back to CLUI.</p></body>';

export interface OpenRouterAuthDeps {
  /** Opens a URL in the system browser. Only ever called with the fixed OpenRouter auth origin. */
  openExternal: (url: string) => Promise<void>;
  /** Stores the key through the encrypted config path. */
  saveKey: (key: string) => void;
  /** Brings the CLUI window to the front after success. */
  focusWindow: () => void;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

interface Flight {
  server: http.Server;
  finish: (result: OpenRouterSignInResult) => void;
  settled: boolean;
}

export function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function isValidKeyShape(key: unknown): key is string {
  return typeof key === 'string' && KEY_PATTERN.test(key);
}

/** Reads at most `limit` bytes of a response body; throws when it is larger. */
export async function readBounded(res: Response, limit: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new Error('response too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * "Sign in with OpenRouter" (OAuth PKCE). The verifier, state, loopback
 * listener and the resulting key all stay in the main process; callers only
 * get a result without any secret in it.
 */
export class OpenRouterAuth {
  private flight: Flight | null = null;

  constructor(private readonly deps: OpenRouterAuthDeps) {}

  isWaiting(): boolean {
    return this.flight !== null && !this.flight.settled;
  }

  cancel(): void {
    this.flight?.finish({ ok: false, canceled: true });
  }

  async start(): Promise<OpenRouterSignInResult> {
    this.cancel(); // only one sign-in in flight

    const verifier = base64Url(crypto.randomBytes(32));
    const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
    const state = base64Url(crypto.randomBytes(24));

    return new Promise<OpenRouterSignInResult>((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      let hostOk: (host: string | undefined) => boolean = () => false;
      let handled = false;

      const server = http.createServer();
      const flight: Flight = {
        server,
        settled: false,
        finish: (result) => {
          if (flight.settled) return;
          flight.settled = true;
          if (timer) clearTimeout(timer);
          server.close();
          server.closeAllConnections?.();
          if (this.flight === flight) this.flight = null;
          resolve(result);
        },
      };
      this.flight = flight;

      server.on('request', (req, res) => {
        const reject = () => { res.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); res.end('Not found'); };
        let url: URL;
        try { url = new URL(req.url ?? '', 'http://127.0.0.1'); } catch { return reject(); }
        const code = url.searchParams.get('code');
        const gotState = url.searchParams.get('state');
        const stateOk = typeof gotState === 'string' && gotState.length === state.length &&
          crypto.timingSafeEqual(Buffer.from(gotState), Buffer.from(state));
        if (handled || flight.settled || req.method !== 'GET' || url.pathname !== CALLBACK_PATH ||
            !hostOk(req.headers.host) || !stateOk || !code || !CODE_PATTERN.test(code)) {
          return reject();
        }
        handled = true;
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        });
        res.end(CALLBACK_PAGE);
        void this.exchange(code, verifier).then((result) => {
          if (result.ok) this.deps.focusWindow();
          flight.finish(result);
        });
      });

      server.on('error', () => flight.finish({ ok: false, error: 'CLUI could not start the sign-in. Please try again.' }));

      server.listen(0, '127.0.0.1', () => {
        const port = (server.address() as AddressInfo).port;
        hostOk = (host) => host === `localhost:${port}` || host === `127.0.0.1:${port}`;
        timer = setTimeout(
          () => flight.finish({ ok: false, error: 'Sign-in took too long and was stopped. Please try again.' }),
          this.deps.timeoutMs ?? SIGN_IN_TIMEOUT_MS,
        );
        const params = new URLSearchParams({
          callback_url: `http://localhost:${port}${CALLBACK_PATH}`,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          state,
          limit: String(DEFAULT_SPEND_LIMIT_USD),
          key_label: 'CLUI',
        });
        this.deps.openExternal(`${OPENROUTER_AUTH_URL}?${params.toString()}`).catch(() => {
          flight.finish({ ok: false, error: 'CLUI could not open your browser. Please try again.' });
        });
      });
    });
  }

  private async exchange(code: string, verifier: string): Promise<OpenRouterSignInResult> {
    const failed = { ok: false, error: 'OpenRouter did not finish the sign-in. Please try again.' } as const;
    try {
      const res = await (this.deps.fetchImpl ?? fetch)(OPENROUTER_KEY_EXCHANGE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
        redirect: 'error',
        signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
      });
      if (!res.ok) return failed;
      const parsed = JSON.parse(await readBounded(res, MAX_RESPONSE_BYTES)) as { key?: unknown };
      if (!isValidKeyShape(parsed?.key)) return failed;
      this.deps.saveKey(parsed.key);
      return { ok: true };
    } catch {
      return failed;
    }
  }
}
