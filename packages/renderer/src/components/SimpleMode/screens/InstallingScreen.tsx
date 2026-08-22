import { useState, useEffect, useRef } from 'react';
import type { InstallProgressEvent, SearchResult } from '@gui-bridge/shared';

const STAGE_LABELS: Record<string, string> = {
  cloning:    'Downloading tool…',
  detecting:  'Checking compatibility…',
  registry:   'Checking community templates…',
  installing: 'Installing on your Mac…',
  building:   'Setting up environment…',
  analyzing:  'Learning the tool…',
  generating: 'Creating your interface…',
  verifying:   'Verifying workflows…',
  complete:   'All set!',
  error:      'Setup failed',
};

const STAGE_PROGRESS: Record<string, number> = {
  cloning:    10,
  detecting:  20,
  registry:   28,
  installing: 45,
  building:   55,
  analyzing:  75,
  generating: 90,
  verifying:   96,
  complete:   100,
  error:      0,
};

interface Props {
  owner: string;
  repo: string;
  projectName: string;
  searchResult?: SearchResult;
  onComplete: (projectId: string) => void;
  onBack: () => void;
}

export function InstallingScreen({ owner, repo, projectName, searchResult, onComplete, onBack }: Props) {
  const projectId = `${owner}--${repo}`;
  const [stage, setStage] = useState<string>('cloning');
  const [message, setMessage] = useState('Starting…');
  const [isError, setIsError] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [showDebug, setShowDebug] = useState(false);
  const [debugLines, setDebugLines] = useState<string[]>([]);
  const [isCanceling, setIsCanceling] = useState(false);
  const [modelDownloadActive, setModelDownloadActive] = useState(false);
  const [modelDownloadPercent, setModelDownloadPercent] = useState<number | null>(null);
  const debugRef = useRef<HTMLPreElement>(null);

  const progress = modelDownloadActive && modelDownloadPercent !== null
    ? 45 + Math.round(modelDownloadPercent * 0.4)
    : (STAGE_PROGRESS[stage] ?? 50);
  const label = modelDownloadActive ? 'Downloading application models…' : (STAGE_LABELS[stage] ?? message);

  useEffect(() => {
    setIsError(false);
    setErrorMessage('');
    setIsCanceling(false);
    setModelDownloadActive(false);
    setModelDownloadPercent(null);
    setDebugLines([`[${new Date().toLocaleTimeString()}] Starting installation for ${owner}/${repo}`]);
    let completeTimer: ReturnType<typeof setTimeout> | undefined;
    // Fresh install or schema generation for an already-installed project with no UI yet
    void window.electronAPI.projects.get({ projectId }).then((existing) => {
      if (existing.ok && existing.meta?.status === 'no-schema') {
        return window.electronAPI.projects.generateUi({ projectId });
      }

      return window.electronAPI.projects.install({
        owner,
        repo,
        searchResult: searchResult ?? {
          owner, repo,
          fullName: `${owner}/${repo}`,
          description: projectName,
          stars: 0, language: '', topics: [],
          lastUpdated: new Date().toISOString(),
          htmlUrl: `https://github.com/${owner}/${repo}`,
        },
      });
    });

    // Subscribe to progress events
    const cleanup = window.electronAPI.on.installProgress((event: InstallProgressEvent) => {
      if (event.projectId !== projectId) return;
      setStage(event.stage);
      setMessage(event.message);
      if (event.stage === 'installing' && /model|public\/models/i.test(event.message)) {
        setModelDownloadActive(true);
      }
      const percentMatch = event.message.match(/Progress:\s*(\d+)%/i);
      if (percentMatch) setModelDownloadPercent(Number(percentMatch[1]));
      if (event.stage !== 'installing') setModelDownloadActive(false);
      setDebugLines((lines) => [...lines, `[${new Date().toLocaleTimeString()}] [${event.stage}] ${event.message}`].slice(-500));

      if (event.stage === 'complete') {
        // Brief pause so user sees "All set!" before navigating
        completeTimer = setTimeout(() => onComplete(projectId), 800);
      } else if (event.stage === 'error') {
        setIsError(true);
        setErrorMessage(event.message);
      }
    });

    return () => {
      cleanup();
      // Pressing Back during the pause must not force navigation afterwards.
      if (completeTimer) clearTimeout(completeTimer);
    };
  }, [attempt]);

  useEffect(() => {
    if (showDebug && debugRef.current) debugRef.current.scrollTop = debugRef.current.scrollHeight;
  }, [debugLines, showDebug]);

  async function cancelInstallation() {
    setIsCanceling(true);
    const result = await window.electronAPI.projects.cancelInstall({ projectId });
    if (!result.ok || !result.canceled) {
      setIsCanceling(false);
      setDebugLines((lines) => [...lines, `[${new Date().toLocaleTimeString()}] Cancel is not available during the current stage.`]);
    }
  }

  function copyDebugLog() {
    void window.electronAPI.clipboard.write(debugLines.join('\n'));
  }

  return (
    <div style={styles.root}>
      <div style={styles.content}>
        {/* Tool name */}
        <div style={styles.toolName}>{projectName}</div>

        {isError ? (
          <>
            <div style={styles.errorIcon}>⚠️</div>
            <div style={styles.errorTitle}>Setup failed</div>
            <div style={styles.errorDesc}>{errorMessage}</div>
            <button type="button" style={styles.primaryBtn} onClick={() => setAttempt((value) => value + 1)}>
              Retry setup
            </button>
            <button type="button" style={styles.backBtn} onClick={onBack}>
              ← Go back
            </button>
          </>
        ) : (
          <>
            {/* Stage label */}
            <div style={styles.stageLabel}>
              {stage === 'complete' ? '✓ ' : ''}{label}
            </div>

            {/* Progress bar */}
            <div style={styles.progressTrack}>
              <div style={{ ...styles.progressFill, width: `${progress}%` }} />
            </div>

            {/* Detail message — raw progress line */}
            <div style={styles.detailMsg}>{message}</div>
            {modelDownloadActive && (
              <div style={styles.longRunningNote}>Model downloads can take several minutes. Progress continues as long as data is arriving.</div>
            )}

            {/* Steps */}
            <div style={styles.steps}>
              {Object.entries(STAGE_LABELS)
                .filter(([s]) => s !== 'error')
                .map(([s, lbl]) => {
                  const p = STAGE_PROGRESS[s] ?? 0;
                  const done = progress > p;
                  const active = s === stage;
                  return (
                    <div key={s} style={{
                      ...styles.step,
                      color: active ? 'var(--text)' : done ? 'var(--text-muted)' : 'var(--text-muted)',
                      opacity: done ? 0.5 : 1,
                    }}>
                      <span style={{
                        ...styles.stepDot,
                        background: active ? 'var(--accent)' : done ? 'var(--green)' : 'var(--border)',
                      }} />
                      <span style={{ fontWeight: active ? 600 : 400 }}>{lbl}</span>
                      {active && stage !== 'complete' && (
                        <span style={styles.spinner} />
                      )}
                      {done && <span style={styles.checkmark}>✓</span>}
                    </div>
                  );
                })}
            </div>
            <button type="button" style={styles.cancelBtn} onClick={() => void cancelInstallation()} disabled={isCanceling}>
              {isCanceling ? 'Canceling…' : 'Cancel setup'}
            </button>
          </>
        )}

        <div style={styles.debugSection}>
          <button type="button" style={styles.debugToggle} onClick={() => setShowDebug((visible) => !visible)}>
            {showDebug ? 'Hide debug details' : 'Show debug details'}
          </button>
          {showDebug && (
            <div style={styles.debugPanel}>
              <div style={styles.debugHeader}>
                <span>Live installation log</span>
                <button type="button" style={styles.copyBtn} onClick={copyDebugLog}>Copy</button>
              </div>
              <pre ref={debugRef} style={styles.debugLog}>{debugLines.join('\n')}</pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: {
    flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
    padding: '40px 24px',
  },
  content: {
    width: '100%', maxWidth: 480,
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 20,
  },
  toolName: {
    fontSize: 22, fontWeight: 800, color: 'var(--text)',
    letterSpacing: '-0.02em',
  },
  stageLabel: {
    fontSize: 16, fontWeight: 600, color: 'var(--accent)',
    minHeight: 24,
  },
  progressTrack: {
    width: '100%', height: 6, borderRadius: 4,
    background: 'var(--surface-2)', overflow: 'hidden',
  },
  progressFill: {
    height: '100%', background: 'var(--accent)', borderRadius: 4,
    transition: 'width 0.6s ease',
  },
  detailMsg: {
    fontSize: 11, color: 'var(--text-muted)',
    textAlign: 'center' as const, minHeight: 16, fontFamily: 'monospace',
    maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const,
  },
  longRunningNote: { marginTop: -10, fontSize: 11, color: 'var(--text-muted)', textAlign: 'center', lineHeight: 1.4 },
  steps: {
    width: '100%', display: 'flex', flexDirection: 'column', gap: 10,
    marginTop: 8,
    padding: '20px 24px', background: 'var(--surface)', borderRadius: 14,
    border: '1px solid var(--border)',
  },
  step: {
    display: 'flex', alignItems: 'center', gap: 10,
    fontSize: 13, transition: 'color 0.2s',
  },
  stepDot: {
    width: 8, height: 8, borderRadius: '50%', flexShrink: 0,
    transition: 'background 0.3s',
  },
  spinner: {
    display: 'inline-block',
    width: 12, height: 12, borderRadius: '50%',
    border: '2px solid var(--border)',
    borderTopColor: 'var(--accent)',
    animation: 'spin 0.7s linear infinite',
    marginLeft: 'auto', flexShrink: 0,
  },
  checkmark: {
    marginLeft: 'auto', color: 'var(--green)', fontSize: 12, flexShrink: 0,
  },
  errorIcon: { fontSize: 48, marginTop: 8 },
  errorTitle: { fontSize: 20, fontWeight: 700, color: 'var(--text)' },
  errorDesc: {
    fontSize: 13, color: 'var(--text-muted)', lineHeight: 1.6,
    textAlign: 'center' as const, maxWidth: 360,
  },
  backBtn: {
    marginTop: 8, padding: '10px 20px', borderRadius: 10,
    border: '1px solid var(--border)', background: 'transparent',
    color: 'var(--text)', fontSize: 13, fontWeight: 600, cursor: 'pointer',
    fontFamily: 'inherit',
  },
  primaryBtn: {
    padding: '10px 20px', borderRadius: 10, border: 'none', background: 'var(--accent)',
    color: 'var(--bg)', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
  },
  cancelBtn: {
    padding: '8px 14px', borderRadius: 8, border: '1px solid var(--border)',
    background: 'transparent', color: 'var(--text-muted)', fontSize: 12,
    cursor: 'pointer', fontFamily: 'inherit',
  },
  debugSection: { width: '100%', display: 'flex', flexDirection: 'column', gap: 8 },
  debugToggle: {
    alignSelf: 'center', border: 'none', background: 'transparent', color: 'var(--text-muted)',
    fontSize: 12, cursor: 'pointer', textDecoration: 'underline', fontFamily: 'inherit',
  },
  debugPanel: { border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden', background: '#090a0b' },
  debugHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 10px', borderBottom: '1px solid var(--border)', color: '#aeb4bd', fontSize: 11 },
  copyBtn: { border: 'none', background: 'transparent', color: '#aeb4bd', fontSize: 11, cursor: 'pointer' },
  debugLog: { margin: 0, padding: 10, height: 180, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: '#c9d1d9', fontSize: 10, lineHeight: 1.5, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', textAlign: 'left' },
};
