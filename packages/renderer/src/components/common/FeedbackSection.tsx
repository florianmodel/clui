import { useState } from 'react';
import type { ErrorRecord } from '@gui-bridge/shared';
import { Button, Field } from '../ui/index.js';
import { useT } from '../../i18n/index.js';
import '../SimpleMode/components/AIKeyForm.css';

interface Props {
  compact?: boolean;
}

const SUPPORT_EMAIL = 'support@clui.ai';
const MAX_LOG_CHARS = 12_000;

export function FeedbackSection({ compact = false }: Props) {
  const t = useT();
  const [message, setMessage] = useState('');
  const [attachLogs, setAttachLogs] = useState(true);
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState('');

  async function sendFeedback() {
    const trimmed = message.trim();
    if (!trimmed) return;

    setSending(true);
    setStatus('');

    try {
      const logs = attachLogs ? await loadLogsForEmail() : '';
      const subject = encodeURIComponent('CLUI feedback');
      const body = encodeURIComponent([
        trimmed,
        '',
        '--',
        'Sent from CLUI',
        logs,
      ].filter(Boolean).join('\n'));

      await window.electronAPI.app.openExternal(`mailto:${SUPPORT_EMAIL}?subject=${subject}&body=${body}`);
      setStatus(t('feedback.opened'));
      setMessage('');
    } catch (err) {
      void err;
      setStatus(t('feedback.failed', { email: SUPPORT_EMAIL }));
    } finally {
      setSending(false);
    }
  }

  return (
    <section className={compact ? 'ui-stack' : 'ui-stack fb--card'}>
      {!compact && <h3 className="ui-h3">{t('feedback.title')}</h3>}
      <Field label={t('feedback.message')} hint={t('feedback.hint', { email: SUPPORT_EMAIL })}>
        {({ inputId, describedBy }) => (
          <textarea
            id={inputId}
            aria-describedby={describedBy}
            className="ui-input"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder={t('feedback.placeholder')}
            rows={compact ? 3 : 4}
          />
        )}
      </Field>

      <label className="fb__check">
        <input type="checkbox" checked={attachLogs} onChange={(e) => setAttachLogs(e.target.checked)} />
        <span>
          {t('feedback.attachLogs')}
          <span className="ui-field__hint" style={{ display: 'block' }}>{t('feedback.attachHint')}</span>
        </span>
      </label>

      <div className="ui-row">
        <Button variant="primary" loading={sending} disabled={!message.trim()} onClick={() => void sendFeedback()}>
          {t('feedback.write')}
        </Button>
        <span className="ui-small ui-muted">{t('feedback.writeHint')}</span>
      </div>

      {status && <div className="ui-small ui-muted" role="status">{status}</div>}
    </section>
  );
}

async function loadLogsForEmail(): Promise<string> {
  const res = await window.electronAPI.errorLog.get();
  const records = res.records.slice(0, 25);
  if (records.length === 0) {
    return '\nLogs: no recent errors recorded.';
  }

  const lines = records.map(formatRecord).join('\n\n');
  const truncated = lines.length > MAX_LOG_CHARS
    ? `${lines.slice(0, MAX_LOG_CHARS)}\n\n[Log excerpt truncated]`
    : lines;

  return [
    '',
    'Recent CLUI logs:',
    `Log file: ${res.logPath}`,
    truncated,
  ].join('\n');
}

function formatRecord(record: ErrorRecord): string {
  return [
    `[${record.timestamp}] ${record.category}`,
    record.projectId ? `Project: ${record.projectId}` : '',
    record.message,
    record.detail ? `Detail: ${record.detail}` : '',
  ].filter(Boolean).join('\n');
}
