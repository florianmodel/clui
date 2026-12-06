import type { FolderRunLogEvent, FolderRunState } from '@gui-bridge/shared';
import { Button, Disclosure, LogBox, Notice, Progress } from '../../../ui/index.js';
import { useT } from '../../../../i18n/index.js';
import '../Finder.css';

interface Props {
  actionLabel: string | null;
  runState: FolderRunState;
  message: string | null;
  failureDetail: string | null;
  logs: FolderRunLogEvent[];
  onStop: () => void;
  onOpenUrl: (url: string) => void;
}

export function FolderRunPanel({ actionLabel, runState, message, failureDetail, logs, onStop, onOpenUrl }: Props) {
  const t = useT();
  const running = runState.status === 'running';
  const failed = runState.status === 'error';

  return (
    <section className="finder-section" aria-label={t('jobs.folderRun.progress')}>
      <div role="status" className="ui-row" style={{ justifyContent: 'space-between' }}>
        <span className="ui-h3">
          {running
            ? (actionLabel ? t('jobs.folderRun.running', { action: actionLabel }) : t('jobs.folderRun.runningPlain'))
            : failed
              ? (actionLabel ? t('jobs.folderRun.failed', { action: actionLabel }) : t('jobs.folder.didntWork'))
              : (actionLabel ?? t('jobs.folderRun.done'))}
        </span>
        {running && <Button size="sm" variant="secondary" icon="stop" onClick={onStop}>{t('jobs.run.stop')}</Button>}
      </div>
      {running && <Progress label={t('jobs.folderRun.working')} />}
      {!running && message && (
        failed
          ? <Notice tone="danger">{t('jobs.folderRun.failedHelp')}</Notice>
          : <Notice>{message}</Notice>
      )}

      {runState.detectedUrls.length > 0 && (
        <div className="ui-stack" style={{ gap: 8 }}>
          {runState.detectedUrls.map((url) => (
            <div key={url} className="ui-row">
              <Button size="sm" variant="secondary" icon="external" onClick={() => onOpenUrl(url)}>{t('jobs.folderRun.openBrowser')}</Button>
              <span className="ui-muted ui-mono">{url}</span>
            </div>
          ))}
        </div>
      )}

      <Disclosure label={t('jobs.details')} rememberKey="finder-run-details">
        <LogBox
          lines={[...(failed && failureDetail ? [failureDetail, ''] : []), ...logs.map((l) => l.line)]}
          empty={t('jobs.folderRun.nothingYet')}
        />
      </Disclosure>
    </section>
  );
}
