import { useState, useEffect, useCallback } from 'react';
import { APP_LANGUAGES, DEFAULT_OPENROUTER_MODEL, WORKFLOW_MODEL, languageInfo } from '@gui-bridge/shared';
import type { AppConfig, LanguageSetting, LLMProvider } from '@gui-bridge/shared';
import { Dialog, Button, Disclosure, IconButton, Field } from '../../ui/index.js';
import { FeedbackSection } from '../../common/FeedbackSection.js';
import { AIKeyForm, PROVIDER_INFO } from './AIKeyForm.js';
import { systemLanguage, useLanguage } from '../../../i18n/index.js';
import './AIKeyForm.css';

interface Props {
  showDocker?: boolean;
  theme: 'dark' | 'light';
  onClose: () => void;
  onToggleTheme: () => void;
  onSwitchToClassic: () => void;
}

const DOCKER_APP_PATH = '/Applications/Docker.app';

export function SimpleSettings({ showDocker, theme, onClose, onToggleTheme, onSwitchToClassic }: Props) {
  const { t, setting: languageSetting, setSetting: setLanguageSetting } = useLanguage();
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [editingKey, setEditingKey] = useState(false);
  const [savingRepair, setSavingRepair] = useState(false);
  const [repairError, setRepairError] = useState(false);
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

  async function saveAutoRepair(enabled: boolean) {
    setSavingRepair(true);
    setRepairError(false);
    try {
      await window.electronAPI.config.set({ autoRepair: enabled });
      setConfig((current) => current && { ...current, autoRepair: enabled });
    } catch {
      setRepairError(true);
    } finally {
      setSavingRepair(false);
    }
  }

  async function saveModel() {
    setModelMsg(null);
    try {
      await window.electronAPI.config.set({ openrouterModel: model.trim() });
      setModelMsg({ ok: true, text: model.trim() ? t('shell.settings.saved') : t('shell.settings.standardModel') });
      void loadConfig();
    } catch (err: unknown) {
      void err;
      setModelMsg({ ok: false, text: t('shell.settings.modelError') });
    }
  }

  return (
    <Dialog title={t('shell.settings.title')} onClose={onClose} width={480}>
      <div className="aiset__body">
        {showDocker && <p role="status">{t('shell.thing.needsDocker')}</p>}
        <section className="aiset__section">
          <Field label={t('common.language')}>
            {({ inputId, describedBy }) => (
              <select
                id={inputId}
                aria-describedby={describedBy}
                className="ui-input"
                value={languageSetting}
                onChange={(e) => void setLanguageSetting(e.target.value as LanguageSetting)}
              >
                <option value="system">{t('common.languageSystem', { language: languageInfo(systemLanguage()).name })}</option>
                {APP_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code} lang={l.code}>{l.name}</option>
                ))}
              </select>
            )}
          </Field>
        </section>

        <section className="aiset__section" aria-labelledby="set-ai">
          <h3 id="set-ai" className="ui-label">{t('shell.ai.service')}</h3>
          <div className="aiset__status">
            <span role="status">
              {config === null ? t('shell.settings.checking') : connected ? t('shell.ai.connectedTo', { name: PROVIDER_INFO[provider].name }) : t('shell.settings.notConnected')}
            </span>
            {!editingKey && config !== null && (
              <Button size="sm" onClick={() => setEditingKey(true)}>{connected ? t('shell.settings.changeKey') : t('shell.settings.connect')}</Button>
            )}
          </div>
          {editingKey && (
            <AIKeyForm onConnected={() => { setEditingKey(false); void loadConfig(); }} />
          )}
          <div className="ui-stack">
            <label>
              <input
                type="checkbox"
                checked={config?.autoRepair === true}
                disabled={!config || savingRepair}
                aria-describedby="set-ai-repair-hint"
                onChange={(e) => void saveAutoRepair(e.target.checked)}
              />{' '}
              {t('shell.settings.autoRepair')}
            </label>
            <p id="set-ai-repair-hint" className="ui-small ui-muted">{t('shell.settings.autoRepairHint')}</p>
            {repairError && <p className="ui-small" role="alert">{t('shell.settings.autoRepairError')}</p>}
          </div>
          {connected && provider === 'openrouter' && (
            <Disclosure label={t('shell.settings.model')}>
                <form className="ui-stack" onSubmit={(e) => { e.preventDefault(); void saveModel(); }}>
                  <Field
                    label={t('shell.settings.modelName')}
                    hint={t('shell.settings.modelHint', { model: WORKFLOW_MODEL, voice: DEFAULT_OPENROUTER_MODEL })}
                    error={modelMsg && !modelMsg.ok ? modelMsg.text : null}
                  >
                    {({ inputId, describedBy }) => (
                      <input
                        id={inputId}
                        aria-describedby={describedBy}
                        className="ui-input ui-mono"
                        type="text"
                        value={model}
                        placeholder={WORKFLOW_MODEL}
                        spellCheck={false}
                        onChange={(e) => { setModel(e.target.value); setModelMsg(null); }}
                      />
                    )}
                  </Field>
                  <div className="ui-row">
                    <Button type="submit" size="sm">{t('shell.settings.saveModel')}</Button>
                    {modelMsg?.ok && <span className="ui-small ui-muted" role="status">{modelMsg.text}</span>}
                  </div>
                </form>
            </Disclosure>
          )}
        </section>

        <section className="aiset__section" aria-labelledby="set-look">
          <h3 id="set-look" className="ui-label">{t('shell.settings.appearance')}</h3>
          <div className="aiset__theme" role="radiogroup" aria-label={t('shell.settings.appearance')}>
            {(['dark', 'light'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={theme === mode}
                onClick={() => theme !== mode && onToggleTheme()}
              >
                {mode === 'dark' ? t('shell.settings.dark') : t('shell.settings.light')}
              </button>
            ))}
          </div>
        </section>

        <section className="aiset__section" aria-labelledby="set-fb">
          <h3 id="set-fb" className="ui-label">{t('shell.settings.feedback')}</h3>
          <FeedbackSection compact />
        </section>

        <section className="aiset__section">
          <Disclosure defaultOpen={showDocker} label={t('shell.settings.advanced')}>
            <div className="ui-stack">
              <div className="ui-stack">
                <div className="ui-row" style={{ justifyContent: 'space-between' }}>
                  <span className="ui-small">
                    {t('shell.settings.dockerNeeded')}{' '}
                    <span className="ui-muted" role="status">
                      {dockerStatus === 'checking' ? t('shell.settings.checking') : dockerStatus === 'ok' ? t('shell.settings.dockerRunning') : t('shell.settings.dockerStopped')}
                    </span>
                  </span>
                  <IconButton icon="refresh" label={t('shell.settings.dockerCheck')} onClick={() => void checkDocker()} />
                </div>
                {dockerStatus === 'error' && (
                  <div className="ui-row">
                    <Button size="sm" onClick={() => void window.electronAPI.files.open(DOCKER_APP_PATH)}>{t('shell.settings.dockerStart')}</Button>
                  </div>
                )}
              </div>
              <div className="ui-stack">
                <div className="ui-row">
                  <Button variant="secondary" onClick={onSwitchToClassic}>{t('shell.settings.classic')}</Button>
                </div>
                <p className="ui-small ui-muted">{t('shell.settings.classicHint')}</p>
              </div>
            </div>
          </Disclosure>
        </section>
      </div>
    </Dialog>
  );
}
