import type { FolderRunLogEvent, FolderRunState } from '@gui-bridge/shared';
import { Button, Disclosure, LogBox, Notice, Progress } from '../../../ui/index.js';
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
  const running = runState.status === 'running';
  const failed = runState.status === 'error';

  return (
    <section className="finder-section" aria-label="Progress">
      <div role="status" className="ui-row" style={{ justifyContent: 'space-between' }}>
        <span className="ui-h3">
          {running ? `${actionLabel ?? 'This'} is running…` : failed ? `${actionLabel ?? 'This'}: That didn’t work.` : `${actionLabel ?? 'Done'}`}
        </span>
        {running && <Button size="sm" variant="secondary" icon="stop" onClick={onStop}>Stop</Button>}
      </div>
      {running && <Progress label="Working" />}
      {!running && message && (
        failed
          ? <Notice tone="danger">That didn&apos;t work. Open Details below to see what happened, or try a different action.</Notice>
          : <Notice>{message}</Notice>
      )}

      {runState.detectedUrls.length > 0 && (
        <div className="ui-stack" style={{ gap: 8 }}>
          {runState.detectedUrls.map((url) => (
            <div key={url} className="ui-row">
              <Button size="sm" variant="secondary" icon="external" onClick={() => onOpenUrl(url)}>Open in your browser</Button>
              <span className="ui-muted ui-mono">{url}</span>
            </div>
          ))}
        </div>
      )}

      <Disclosure label="Details" rememberKey="finder-run-details">
        <LogBox
          lines={[...(failed && failureDetail ? [failureDetail, ''] : []), ...logs.map((l) => l.line)]}
          empty="Nothing to show yet."
        />
      </Disclosure>
    </section>
  );
}
