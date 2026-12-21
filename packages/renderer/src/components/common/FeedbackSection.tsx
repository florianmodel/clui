import { useEffect, useState } from 'react';
import { diagnosticSignals, isDiagnosticSignal, type ErrorLogGetResponse } from '@gui-bridge/shared';
import { Button, Disclosure } from '../ui/index.js';
import { useT } from '../../i18n/index.js';

type Context = {
  area: 'setup' | 'command' | 'start' | 'destination' | 'save' | 'sample' | 'search' | 'compatibility' | 'assistant' | 'voice' | 'general';
  error?: string;
  exitCode?: number;
};

export function ReportProblem(props: Context) {
  const t = useT();
  return <Disclosure label={t('feedback.report')}><FeedbackSection compact context={props} /></Disclosure>;
}

// Never put user input, raw log text, file names or identifiers in a URL.
// The person describes the issue in the destination's editor.
function summary({ area, error, exitCode }: Context, data?: ErrorLogGetResponse) {
  const info = data?.runtime;
  const lines = [info ? `CLUI ${info.version} · ${info.platform} ${info.arch}` : 'CLUI', area];
  if (Number.isSafeInteger(exitCode)) lines.push(`exit=${exitCode}`);
  lines.push(...diagnosticSignals(error));
  if (area === 'general') {
    for (const record of data?.records.slice(0, 3) ?? []) {
      const flags = record.metadata?.signals;
      const signals = Array.isArray(flags) ? flags.filter(isDiagnosticSignal).slice(0, 4) : [];
      const code = record.metadata?.exitCode;
      lines.push([record.category, ...signals, Number.isSafeInteger(code) ? `exit=${code}` : ''].filter(Boolean).join(' · '));
    }
  }
  return lines.join('\n');
}

export function FeedbackSection({ compact = false, context = { area: 'general' } }: { compact?: boolean; context?: Context }) {
  const t = useT();
  const [data, setData] = useState<ErrorLogGetResponse>();
  const [status, setStatus] = useState('');
  useEffect(() => {
    let active = true;
    void window.electronAPI.errorLog.get().then(res => { if (active) setData(res); }).catch(() => {});
    return () => { active = false; };
  }, []);
  const report = summary(context, data);

  async function share(copy: boolean) {
    setStatus('');
    try {
      if (copy) {
        await window.electronAPI.clipboard.write(report);
        setStatus(t('feedback.copied'));
      } else {
        const url = new URL('mailto:support@clui.ai');
        url.search = 'subject=' + encodeURIComponent(`CLUI · ${context.area}`) + '&body=' +
          encodeURIComponent(t('feedback.question') + '\r\n\r\n\r\n---\r\n' + report.replaceAll('\n', '\r\n'));
        await window.electronAPI.app.openExternal(url.href);
      }
    } catch {
      setStatus(t('feedback.unavailable'));
    }
  }

  return (
    <section className={compact ? 'ui-stack' : 'ui-stack fb--card'}>
      {!compact && <h3 className="ui-h3">{t('feedback.report')}</h3>}
      <p className="ui-small">{t('feedback.privacy')}</p>
      <pre className="ui-small ui-muted" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{report}</pre>
      <div className="ui-row">
        <Button size="sm" onClick={() => void share(false)}>{t('feedback.email')}</Button>
        <Button size="sm" variant="ghost" icon="copy" onClick={() => void share(true)}>{t('setup.copy')}</Button>
      </div>
      {status && <span className="ui-small" role="status">{status}</span>}
    </section>
  );
}
