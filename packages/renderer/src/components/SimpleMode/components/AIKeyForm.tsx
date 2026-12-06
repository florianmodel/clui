import { useEffect, useRef, useState } from 'react';
import type { LLMProvider } from '@gui-bridge/shared';
import { Button, Choices, Disclosure, Field, Icon, Notice } from '../../ui/index.js';
import './AIKeyForm.css';

export const PROVIDER_INFO: Record<LLMProvider, {
  name: string;
  keyField: 'anthropicApiKey' | 'openaiApiKey' | 'openrouterApiKey';
  placeholder: string;
  url: string;
}> = {
  openrouter: { name: 'OpenRouter', keyField: 'openrouterApiKey', placeholder: 'sk-or-v1-…', url: 'https://openrouter.ai/keys' },
  anthropic: { name: 'Claude by Anthropic', keyField: 'anthropicApiKey', placeholder: 'sk-ant-api03-…', url: 'https://console.anthropic.com/settings/keys' },
  openai: { name: 'ChatGPT by OpenAI', keyField: 'openaiApiKey', placeholder: 'sk-proj-…', url: 'https://platform.openai.com/api-keys' },
};

interface Props {
  onConnected: () => void;
  /** Show the OpenRouter explanation and "Get a key" link (default true). */
  showIntro?: boolean;
}

/** Key entry shared by the Connect AI dialog and Settings. Keys are only ever sent to main, never read back. */
export function AIKeyForm({ onConnected, showIntro = true }: Props) {
  const [provider, setProvider] = useState<LLMProvider>('openrouter');
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);
  const mounted = useRef(true);
  const info = PROVIDER_INFO[provider];

  // Leaving the form (closing the dialog) stops a pending sign-in.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void window.electronAPI.openrouterAuth.cancel().catch(() => undefined);
    };
  }, []);

  async function signIn() {
    if (signingIn) return;
    setSigningIn(true);
    setSignInError(null);
    try {
      const res = await window.electronAPI.openrouterAuth.start();
      if (!mounted.current) return;
      if (res.ok) {
        setProvider('openrouter');
        setDone(true);
        setTimeout(onConnected, 700);
      } else if (!res.canceled) {
        setSignInError(res.error ?? 'Sign-in did not finish. Please try again.');
      }
    } catch {
      if (mounted.current) setSignInError('Sign-in did not finish. Please try again.');
    } finally {
      if (mounted.current) setSigningIn(false);
    }
  }

  function cancelSignIn() {
    void window.electronAPI.openrouterAuth.cancel().catch(() => undefined);
  }

  function pick(p: string) {
    setProvider(p as LLMProvider);
    setApiKey('');
    setError(null);
    setDetail(null);
  }

  async function connect() {
    const key = apiKey.trim();
    if (!key || busy) return;
    setBusy(true);
    setError(null);
    setDetail(null);
    try {
      const res = await window.electronAPI.config.validateKey({ apiKey: key, provider });
      if (!res.ok) {
        setError('That key was not accepted. Check that you copied all of it, then try again.');
        setDetail(res.error ?? null);
        return;
      }
      if (provider === 'anthropic') {
        await window.electronAPI.config.set({ anthropicApiKey: key, llmProvider: 'anthropic', mockMode: false });
      } else if (provider === 'openrouter') {
        await window.electronAPI.config.set({ openrouterApiKey: key, llmProvider: 'openrouter', mockMode: false });
      } else {
        await window.electronAPI.config.set({ openaiApiKey: key, llmProvider: 'openai', mockMode: false });
      }
      setApiKey('');
      setDone(true);
      setTimeout(onConnected, 700);
    } catch {
      setError('CLUI could not save the key. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="aikey__done" role="status">
        <Icon name="check" size={18} /> Connected to {info.name}
      </div>
    );
  }

  return (
    <div className="ui-stack">
      <div className="ui-stack aikey__signin">
        {showIntro && (
          <p className="ui-muted ui-small">
            You'll approve CLUI on OpenRouter's site. You pay OpenRouter directly for what you use.
          </p>
        )}
        {signingIn ? (
          <div className="ui-row aikey__waiting" role="status">
            <span>Waiting for OpenRouter… finish in your browser</span>
            <Button type="button" variant="ghost" size="sm" onClick={cancelSignIn}>Cancel</Button>
          </div>
        ) : (
          <div className="ui-row">
            <Button type="button" variant="primary" iconAfter="external" onClick={() => void signIn()}>
              Sign in with OpenRouter
            </Button>
          </div>
        )}
        {signInError && <Notice tone="danger">{signInError} You can also use an API key instead.</Notice>}
      </div>

      <Disclosure label="Use an API key instead">
        <form className="ui-stack" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
          <Choices
            label="AI service"
            value={provider}
            onChange={pick}
            options={(['openrouter', 'anthropic', 'openai'] as LLMProvider[]).map((p) => ({ value: p, label: PROVIDER_INFO[p].name }))}
          />
          <p className="ui-muted ui-small">
            {`Use your own ${info.name} key. You pay the AI service directly; CLUI adds nothing.`}
          </p>
          <div className="ui-row">
            <Button type="button" variant="secondary" size="sm" iconAfter="external" onClick={() => window.electronAPI.app.openExternal(info.url)}>
              Get a key
            </Button>
          </div>
          <Field label="Paste your key" error={error}>
            {({ inputId, describedBy }) => (
              <input
                id={inputId}
                aria-describedby={describedBy}
                aria-invalid={error ? true : undefined}
                className="ui-input ui-mono aikey__input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={apiKey}
                placeholder={info.placeholder}
                onChange={(e) => { setApiKey(e.target.value); setError(null); setDetail(null); }}
              />
            )}
          </Field>
          {error && detail && (
            <Disclosure label="Details"><p className="ui-small ui-muted ui-mono">{detail}</p></Disclosure>
          )}
          <div className="ui-row">
            <Button type="submit" variant="secondary" loading={busy} disabled={!apiKey.trim()}>Connect with key</Button>
          </div>
        </form>
      </Disclosure>
    </div>
  );
}
