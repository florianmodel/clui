import { useEffect, useRef } from 'react';
import type { ExecLogEvent } from '@gui-bridge/shared';
import { Button, Disclosure, LogBox, Notice, Progress } from '../../../ui/index.js';
import { getLanguage, useT } from '../../../../i18n/index.js';

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : new Intl.NumberFormat(getLanguage(), { style: 'unit', unit: 'second', unitDisplay: 'narrow' }).format(s);
}

/** Last "NN%" mentioned in the log stream, if the tool reports one. */
export function detectPercent(logs: ExecLogEvent[]): number | undefined {
  for (let i = logs.length - 1; i >= Math.max(0, logs.length - 20); i--) {
    if (logs[i].stream === 'system') continue;
    const m = /(\d{1,3}(?:\.\d+)?)\s*%/.exec(logs[i].line);
    if (m) {
      const n = parseFloat(m[1]);
      if (n >= 0 && n <= 100) return n;
    }
  }
  return undefined;
}

export function LogDetails({ logs, extra }: { logs: ExecLogEvent[]; extra?: string }) {
  const t = useT();
  if (logs.length === 0 && !extra) return null;
  const lines = [...(extra ? [extra] : []), ...logs.map((l) => l.line).filter(Boolean)];
  if (!lines.length) return null;
  return (
    <Disclosure label={t('jobs.details')}>
      <LogBox lines={lines} />
    </Disclosure>
  );
}

interface RunningProps {
  title: string;
  logs: ExecLogEvent[];
  elapsed: number;
  progress?: ExecLogEvent;
  inputCount: number;
  stopNotice?: string;
  stopping?: boolean;
  /** Extra status line, e.g. while CLUI repairs the tool before the job starts. */
  status?: string;
  onStop: () => void;
}

export function RunningPanel({ title, logs, elapsed, progress, inputCount, stopping, status, stopNotice, onStop }: RunningProps) {
  const t = useT();
  const stage = progress?.stage ?? 'preparing';
  const count = progress?.completed;
  const total = progress?.total;
  const hasCount = count !== undefined && total !== undefined && total > 0;
  const percent = hasCount ? Math.min(100, Math.max(0, 100 * count / total)) : stage === 'processing' ? detectPercent(logs) : undefined;
  const phase = t(`jobs.run.${stage}`);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { headingRef.current?.focus(); }, []);
  return (
    <div className="ui-card gf-run">
      <div className="gf-run-top">
        <h2 className="ui-h2" ref={headingRef} tabIndex={-1}>{stopping ? t('jobs.run.stoppingJob', { job: title }) : `${title}…`}</h2>
        <span className="ui-small ui-muted">{formatElapsed(elapsed)}</span>
      </div>
      <div className="gf-run-top ui-small ui-muted" role="status">
        <span>{stopping ? t('jobs.run.stopping') : status || phase}</span>
        {hasCount ? <span>{t('jobs.run.progressCount', { count, total })}</span>
          : stage !== 'saving' && inputCount > 1 && <span>{t('jobs.form.inputCount', { count: inputCount })}</span>}
      </div>
      <Progress value={percent} label={phase} />
      {stopNotice && <Notice>{stopNotice}</Notice>}
      <div className="gf-btn-row">
        <Button variant="secondary" icon="stop" loading={stopping} onClick={onStop}>{stopping ? t('jobs.run.stopping') : t('jobs.run.stop')}</Button>
      </div>
      <LogDetails logs={logs} />
    </div>
  );
}
