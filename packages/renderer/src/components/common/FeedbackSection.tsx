import { useState } from 'react';
import type { CSSProperties } from 'react';
import type { ErrorRecord } from '@gui-bridge/shared';

interface Props {
  compact?: boolean;
}

const SUPPORT_EMAIL = 'support@clui.ai';
const MAX_LOG_CHARS = 12_000;

export function FeedbackSection({ compact = false }: Props) {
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
      setStatus('Email draft opened.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatus(`Could not open email: ${msg}`);
    } finally {
      setSending(false);
    }
  }

  return (
    <section style={compact ? styles.compactSection : styles.section}>
      <div style={styles.headerRow}>
        <div>
          <div style={styles.title}>Feedback</div>
          <div style={styles.desc}>Send bugs, rough edges, or feature requests to {SUPPORT_EMAIL}.</div>
        </div>
      </div>

      <textarea
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        placeholder="What happened, or what would make CLUI better?"
        rows={compact ? 3 : 4}
        style={styles.textarea}
      />

      <div style={styles.actionRow}>
        <label style={styles.checkboxLabel}>
          <input
            type="checkbox"
            checked={attachLogs}
            onChange={(e) => setAttachLogs(e.target.checked)}
            style={styles.checkbox}
          />
          Attach logs
        </label>

        <button
          type="button"
          style={{
            ...styles.sendBtn,
            opacity: trimmedOpacity(message, sending),
          }}
          disabled={sending || !message.trim()}
          onClick={sendFeedback}
        >
          {sending ? 'Opening…' : 'Send Email'}
        </button>
      </div>

      {status && <div style={styles.status}>{status}</div>}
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

function trimmedOpacity(message: string, sending: boolean): number {
  return sending || !message.trim() ? 0.55 : 1;
}

const styles: Record<string, CSSProperties> = {
  section: {
    display: 'flex', flexDirection: 'column', gap: 10,
    padding: '16px 18px',
    background: 'var(--surface)',
    border: '1px solid var(--border)', borderRadius: 10,
  },
  compactSection: {
    display: 'flex', flexDirection: 'column', gap: 10,
  },
  headerRow: {
    display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12,
  },
  title: {
    fontSize: 13, fontWeight: 700, color: 'var(--text)',
  },
  desc: {
    fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5, marginTop: 3,
  },
  textarea: {
    width: '100%', boxSizing: 'border-box' as const,
    resize: 'vertical' as const, minHeight: 82,
    background: 'var(--surface-2)', border: '1px solid var(--border)',
    borderRadius: 8, color: 'var(--text)', fontSize: 13,
    padding: '9px 11px', fontFamily: 'inherit', outline: 'none',
  },
  actionRow: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
  },
  checkboxLabel: {
    display: 'flex', alignItems: 'center', gap: 8,
    fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer',
  },
  checkbox: {
    margin: 0,
  },
  sendBtn: {
    border: 'none', borderRadius: 8,
    background: 'var(--accent)', color: 'var(--bg)',
    fontWeight: 700, fontSize: 12, padding: '7px 12px',
    cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0,
  },
  status: {
    fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.4,
  },
};
