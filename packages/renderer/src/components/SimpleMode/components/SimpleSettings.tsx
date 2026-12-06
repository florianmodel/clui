import { useState, useEffect, useCallback } from 'react';
import { DEFAULT_OPENROUTER_MODEL } from '@gui-bridge/shared';
import type { AppConfig, LLMProvider } from '@gui-bridge/shared';
import { Dialog, Button, Disclosure, IconButton, Field } from '../../ui/index.js';
import { FeedbackSection } from '../../common/FeedbackSection.js';
import { AIKeyForm, PROVIDER_INFO } from './AIKeyForm.js';
import './AIKeyForm.css';

interface Props {
  theme: 'dark' | 'light';
  onClose: () => void;
  onToggleTheme: () => void;
  onSwitchToClassic: () => void;
}

const DOCKER_APP_PATH = '/Applications/Docker.app';

export function SimpleSettings({ theme, onClose, onToggleTheme, onSwitchToClassic }: Props) {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [editingKey, setEditingKey] = useState(false);
  const [model, setModel] = useState('');
  const [modelMsg, setModelMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [dockerStatus, setDockerStatus] = useState<'checking' | 'ok' | 'error'>('checking');

  const loadConfig = useCallback(async () => {
    const res = await window.electronAPI.config.get();
    setConfig(res.config);
    setModel(res.config.openrouterModel ?? '');
  }, []);

  const checkDocker = useCallback(async () => {
    setDockerStatus('checking');
    try {
      const res = await window.electronAPI.docker.checkHealth();
      setDockerStatus(res.ok ? 'ok' : 'error');
    } catch {
      setDockerStatus('error');
    }
  }, []);

  useEffect(() => {
    void loadConfig();
    void checkDocker();
  }, [loadConfig, checkDocker]);

  const provider = (config?.llmProvider as LLMProvider | undefined) ?? 'openrouter';
  const connected = !!config && !!config[PROVIDER_INFO[provider].keyField];

  async function saveModel() {
    setModelMsg(null);
    try {
      await window.electronAPI.config.set({ openrouterModel: model.trim() });
      setModelMsg({ ok: true, text: model.trim() ? 'Saved.' : 'Using the standard model.' });
      void loadConfig();
    } catch (err: unknown) {
      void err;
      setModelMsg({ ok: false, text: 'CLUI could not use that model name. Check it matches a name on openrouter.ai/models, then try again.' });
    }
  }

  return (
    <Dialog title="Settings" onClose={onClose} width={480}>
      <div className="aiset__body">
        <section className="aiset__section" aria-labelledby="set-ai">
          <h3 id="set-ai" className="ui-label">AI service</h3>
          <div className="aiset__status">
            <span role="status">
              {config === null ? 'Checking…' : connected ? `Connected to ${PROVIDER_INFO[provider].name}` : 'Not connected'}
            </span>
            {!editingKey && config !== null && (
              <Button size="sm" onClick={() => setEditingKey(true)}>{connected ? 'Change key' : 'Connect'}</Button>
            )}
          </div>
          {editingKey && (
            <AIKeyForm onConnected={() => { setEditingKey(false); void loadConfig(); }} />
          )}
          {connected && provider === 'openrouter' && (
            <Disclosure label="AI model">
                <form className="ui-stack" onSubmit={(e) => { e.preventDefault(); void saveModel(); }}>
                  <Field
                    label="Model name"
                    hint={`Leave empty to use ${DEFAULT_OPENROUTER_MODEL}. Any model name from openrouter.ai/models works.`}
                    error={modelMsg && !modelMsg.ok ? modelMsg.text : null}
                  >
                    {({ inputId, describedBy }) => (
                      <input
                        id={inputId}
                        aria-describedby={describedBy}
                        className="ui-input ui-mono"
                        type="text"
                        value={model}
                        placeholder={DEFAULT_OPENROUTER_MODEL}
                        spellCheck={false}
                        onChange={(e) => { setModel(e.target.value); setModelMsg(null); }}
                      />
                    )}
                  </Field>
                  <div className="ui-row">
                    <Button type="submit" size="sm">Save model</Button>
                    {modelMsg?.ok && <span className="ui-small ui-muted" role="status">{modelMsg.text}</span>}
                  </div>
                </form>
            </Disclosure>
          )}
        </section>

        <section className="aiset__section" aria-labelledby="set-look">
          <h3 id="set-look" className="ui-label">Appearance</h3>
          <div className="aiset__theme" role="radiogroup" aria-label="Appearance">
            {(['dark', 'light'] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="radio"
                aria-checked={theme === t}
                onClick={() => theme !== t && onToggleTheme()}
              >
                {t === 'dark' ? 'Dark' : 'Light'}
              </button>
            ))}
          </div>
        </section>

        <section className="aiset__section" aria-labelledby="set-fb">
          <h3 id="set-fb" className="ui-label">Feedback</h3>
          <FeedbackSection compact />
        </section>

        <section className="aiset__section">
          <Disclosure label="Advanced">
            <div className="ui-stack">
              <div className="ui-stack">
                <div className="ui-row" style={{ justifyContent: 'space-between' }}>
                  <span className="ui-small">
                    Some tools CLUI hasn&apos;t tested need Docker.{' '}
                    <span className="ui-muted" role="status">
                      {dockerStatus === 'checking' ? 'Checking…' : dockerStatus === 'ok' ? 'It is running.' : 'It is not running.'}
                    </span>
                  </span>
                  <IconButton icon="refresh" label="Check Docker again" onClick={() => void checkDocker()} />
                </div>
                {dockerStatus === 'error' && (
                  <div className="ui-row">
                    <Button size="sm" onClick={() => void window.electronAPI.files.open(DOCKER_APP_PATH)}>Start Docker</Button>
                  </div>
                )}
              </div>
              <div className="ui-stack">
                <div className="ui-row">
                  <Button variant="secondary" onClick={onSwitchToClassic}>Switch to Classic mode</Button>
                </div>
                <p className="ui-small ui-muted">The original interface with more controls.</p>
              </div>
            </div>
          </Disclosure>
        </section>
      </div>
    </Dialog>
  );
}
