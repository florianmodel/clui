import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  FolderAction,
  FolderContext,
  FolderRunState,
  FolderRunLogEvent,
  FolderRunCompleteEvent,
  FolderRunUrlEvent,
} from '@gui-bridge/shared';
import { friendlyProjectName } from '@gui-bridge/shared';
import { BackButton, Button, Disclosure, Icon, Notice, iconForText } from '../../ui/index.js';
import { FolderRunPanel } from './finder/FolderRunPanel.js';
import './Finder.css';

interface Props {
  folderPath: string;
  onBack: () => void;
  onOpenProject: (projectId: string) => void;
  onInstall: (owner: string, repo: string, name: string) => void;
}

const KIND_LABEL: Record<FolderContext['kind'], string> = {
  node: 'Web project',
  python: 'Code project (Python)',
  rust: 'Code project (Rust)',
  'media-heavy': 'Photos and media',
  mixed: 'Mixed project',
  unknown: 'Folder',
};

export function FinderFolderScreen({ folderPath, onBack, onOpenProject, onInstall }: Props) {
  const [context, setContext] = useState<FolderContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [logs, setLogs] = useState<FolderRunLogEvent[]>([]);
  const [runMessage, setRunMessage] = useState<string | null>(null);
  const [failureDetail, setFailureDetail] = useState<string | null>(null);
  const [runState, setRunState] = useState<FolderRunState>({ status: 'idle', detectedUrls: [] });
  const [currentActionLabel, setCurrentActionLabel] = useState<string | null>(null);
  const runIdRef = useRef<string | undefined>(undefined);

  /** `quiet` refreshes in the background without replacing the screen with a loader. */
  const loadContext = useCallback(async (quiet = false) => {
    if (!quiet) { setLoading(true); setError(null); setErrorDetail(null); }
    try {
      const result = await window.electronAPI.folder.scan({ folderPath });
      if (!result.ok || !result.context) {
        if (!quiet) { setContext(null); setError('CLUI could not read this folder.'); setErrorDetail(result.error ?? null); }
      } else {
        setContext(result.context);
      }
    } catch {
      if (!quiet) { setContext(null); setError('CLUI could not read this folder.'); }
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [folderPath]);

  useEffect(() => { void loadContext(); }, [loadContext]);

  useEffect(() => {
    const cleanupLog = window.electronAPI.on.folderRunLog((event: FolderRunLogEvent) => {
      if (!runIdRef.current || event.runId !== runIdRef.current) return;
      setLogs((prev) => [...prev, event]);
    });
    const cleanupUrl = window.electronAPI.on.folderRunUrl((event: FolderRunUrlEvent) => {
      if (!runIdRef.current || event.runId !== runIdRef.current) return;
      setRunState((prev) => ({
        ...prev,
        detectedUrls: prev.detectedUrls.includes(event.url) ? prev.detectedUrls : [...prev.detectedUrls, event.url],
      }));
    });
    const cleanupComplete = window.electronAPI.on.folderRunComplete((event: FolderRunCompleteEvent) => {
      if (!runIdRef.current || event.runId !== runIdRef.current) return;
      runIdRef.current = undefined;
      const ok = !event.canceled && event.exitCode === 0;
      setRunState((prev) => ({ ...prev, status: event.canceled ? 'stopped' : ok ? 'success' : 'error' }));
      setRunMessage(event.canceled ? 'Stopped.' : ok ? 'Finished.' : "That didn't work.");
      setFailureDetail(ok || event.canceled ? null : [event.error, `Exit code ${event.exitCode}`].filter(Boolean).join('\n'));
      void loadContext(true);
    });
    return () => {
      cleanupLog();
      cleanupUrl();
      cleanupComplete();
      if (runIdRef.current) void window.electronAPI.folder.cancel();
    };
  }, [loadContext]);

  const primaryAction = useMemo(() => {
    if (!context) return null;
    return context.actions.find((a) => a.id === context.primaryActionId) ?? context.actions[0] ?? null;
  }, [context]);
  const moreActions = useMemo(
    () => (context && primaryAction ? context.actions.filter((a) => a.id !== primaryAction.id) : []),
    [context, primaryAction],
  );

  async function handleAction(action: FolderAction) {
    setNotice(null);
    try {
      if (action.type === 'open-project' && action.projectId) { onOpenProject(action.projectId); return; }
      if (action.type === 'install-project' && action.owner && action.repo) {
        onInstall(action.owner, action.repo, friendlyProjectName(action.repo));
        return;
      }
      if (action.confirm) {
        const res = await window.electronAPI.dialog.confirm(action.confirm);
        if (!res.confirmed) return;
      }
      setLogs([]);
      setRunMessage(null);
      setFailureDetail(null);
      setCurrentActionLabel(action.label);
      setRunState({ status: 'running', actionId: action.id, detectedUrls: [] });
      const result = await window.electronAPI.folder.run({ folderPath, actionId: action.id });
      if (!result.ok || !result.runId) {
        setRunState({ status: 'error', actionId: action.id, detectedUrls: [] });
        setRunMessage("That didn't work.");
        setFailureDetail(result.error ?? 'The action could not start.');
        return;
      }
      runIdRef.current = result.runId;
    } catch {
      setRunState({ status: 'error', actionId: action.id, detectedUrls: [] });
      setRunMessage("That didn't work.");
      setFailureDetail('The action could not start.');
    }
  }

  async function openUrl(url: string) {
    try { await window.electronAPI.app.openExternal(url); } catch { setNotice('CLUI could not open that link.'); }
  }

  if (loading) {
    return (
      <div className="ui-page ui-page--narrow">
        <BackButton onClick={onBack} />
        <div className="ui-row ui-muted" role="status"><span className="ui-spinner" aria-hidden /> Looking at this folder…</div>
      </div>
    );
  }

  if (error || !context) {
    return (
      <div className="ui-page ui-page--narrow">
        <BackButton onClick={onBack} />
        <h1 className="ui-h2">CLUI couldn&apos;t read this folder</h1>
        <Notice tone="danger">Check that the folder still exists and that CLUI is allowed to open it, then try choosing it again.</Notice>
        {errorDetail && <Disclosure label="Details"><p className="ui-small ui-muted ui-mono">{errorDetail}</p></Disclosure>}
      </div>
    );
  }

  const busy = runState.status === 'running';
  const hasRun = runState.status !== 'idle' || logs.length > 0 || runMessage !== null;

  return (
    <div className="ui-page ui-page--narrow">
      <BackButton onClick={onBack} />

      <header className="finder-header">
        <Icon name="folder" size={28} className="finder-header__icon" />
        <div className="finder-header__text">
          <h1 className="ui-h1 finder-header__name" title={context.folderPath}>{context.folderName}</h1>
          <p className="ui-muted ui-small">{KIND_LABEL[context.kind]}</p>
        </div>
      </header>

      <section className="finder-section" aria-labelledby="finder-sees">
        <h2 id="finder-sees" className="ui-h3">What CLUI sees</h2>
        <p>{context.summary}</p>
        {context.details && <p className="ui-muted ui-small">{context.details}</p>}
      </section>

      {notice && <Notice tone="danger">{notice}</Notice>}

      <section className="finder-section" aria-labelledby="finder-do">
        <h2 id="finder-do" className="ui-h3">What you can do here</h2>
        {primaryAction ? (
          <>
            <div className="finder-suggest">
              <div className="ui-row">
                <Button variant="primary" size="lg" disabled={busy} onClick={() => void handleAction(primaryAction)}>
                  {primaryAction.label}
                </Button>
              </div>
              {primaryAction.description && <p className="finder-suggest__desc">{primaryAction.description}</p>}
            </div>
            {moreActions.length > 0 && (
              <Disclosure label="More actions">
                <div className="ui-stack" style={{ gap: 8 }}>
                  {moreActions.map((action) => (
                    <button
                      key={action.id}
                      type="button"
                      className="ui-card ui-card--interactive finder-row"
                      disabled={busy}
                      onClick={() => void handleAction(action)}
                    >
                      <Icon name={iconForText(`${action.label} ${action.description}`)} size={18} />
                      <span className="finder-row__text">
                        <span className="finder-row__title">{action.label}</span>
                        {action.description && <span className="ui-muted ui-small">{action.description}</span>}
                      </span>
                    </button>
                  ))}
                </div>
              </Disclosure>
            )}
          </>
        ) : (
          <p className="ui-muted ui-small">CLUI doesn&apos;t have a confident suggestion for this folder yet.</p>
        )}
      </section>

      {hasRun && (
        <FolderRunPanel
          actionLabel={currentActionLabel}
          runState={runState}
          message={runMessage}
          failureDetail={failureDetail}
          logs={logs}
          onStop={() => void window.electronAPI.folder.cancel()}
          onOpenUrl={(u) => void openUrl(u)}
        />
      )}

      {context.actions.some((a) => a.commandPreview) && (
        <Disclosure label="Details">
          <p className="ui-muted ui-small">Location: <span className="ui-mono">{context.folderPath}</span></p>
          {context.actions.filter((a) => a.commandPreview).map((a) => (
            <div key={a.id}>
              <div className="finder-meta__title">{a.label}</div>
              <code className="ui-mono" style={{ overflowWrap: 'anywhere' }}>{a.commandPreview}</code>
            </div>
          ))}
        </Disclosure>
      )}
    </div>
  );
}
