import { useState, useEffect, useRef } from 'react';
import type { InstallProgressEvent, SearchResult } from '@gui-bridge/shared';
import { Button, Disclosure, Icon, LogBox, Notice, Progress } from '../../ui/index.js';
import { isCancelMessage, isMissingKeyError } from './flowUtils.js';
import './ProjectFlow.css';

/** Four steps the user sees; each real install stage belongs to one of them. */
const STEPS = ['Download', 'Check it works', 'Prepare your screen', 'Ready'] as const;

const STAGE_STEP: Record<string, number> = {
  cloning: 0, detecting: 0, registry: 0, installing: 0,
  building: 1, analyzing: 1,
  generating: 2, verifying: 2,
  complete: 3,
};

const STAGE_SENTENCE: Record<string, string> = {
  cloning: 'Downloading it to this Mac.',
  detecting: 'Looking at what it needs.',
  registry: 'Looking at what it needs.',
  installing: 'Getting it ready to use.',
  building: 'Checking that it works on this Mac.',
  analyzing: 'Learning what it can do.',
  generating: 'Building a simple screen for it.',
  verifying: 'Making sure the screen works.',
  complete: 'Ready to use.',
};

const STAGE_PROGRESS: Record<string, number> = {
  cloning: 10, detecting: 20, registry: 28, installing: 45, building: 55,
  analyzing: 75, generating: 90, verifying: 96, complete: 100,
};

interface Props {
  owner: string;
  repo: string;
  projectName: string;
  searchResult?: SearchResult;
  /** What the person asked for; helps the setup build the right job. */
  intent?: string;
  /** What the person wants, in their words. When set, the screen talks about that, not the tool. */
  goal?: string;
  onComplete: (projectId: string) => void;
  onBack: () => void;
  onNeedKey: () => void;
}

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`;
}

export function InstallingScreen({ owner, repo, projectName, searchResult, intent, goal, onComplete, onBack, onNeedKey }: Props) {
  const projectId = `${owner}--${repo}`;
  const [stage, setStage] = useState<string>('cloning');
  const [message, setMessage] = useState('Starting…');
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [isCanceling, setIsCanceling] = useState(false);
  const [cancelFailed, setCancelFailed] = useState(false);
  const [modelPercent, setModelPercent] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const onNeedKeyRef = useRef(onNeedKey);
  onNeedKeyRef.current = onNeedKey;
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    setFailure(null);
    setIsCanceling(false);
    setCancelFailed(false);
    setModelPercent(null);
    setStage('cloning');
    setElapsed(0);
    setLogLines([`[${new Date().toLocaleTimeString()}] Starting setup for ${owner}/${repo}`]);
    let completeTimer: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    const startedAt = Date.now();
    const ticker = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);

    function fail(text: string) {
      if (finished) return;
      if (isCancelMessage(text)) { finished = true; onBackRef.current(); return; }
      setFailure(text);
      if (isMissingKeyError(text)) onNeedKeyRef.current();
    }

    // Fresh install, or UI generation for an already-installed project with no screen yet.
    void window.electronAPI.projects.get({ projectId }).then((existing) => {
      if (existing.ok && existing.meta?.status === 'no-schema') {
        return window.electronAPI.projects.generateUi({ projectId });
      }
      return window.electronAPI.projects.install({
        owner,
        repo,
        intent,
        searchResult: searchResult ?? {
          owner, repo,
          fullName: `${owner}/${repo}`,
          description: projectName,
          stars: 0, language: '', topics: [],
          lastUpdated: new Date().toISOString(),
          htmlUrl: `https://github.com/${owner}/${repo}`,
        },
      });
    }).then((res) => {
      const r = res as { ok?: boolean; error?: string } | undefined;
      if (r && r.ok === false && r.error) fail(r.error);
    }).catch((err) => fail(err instanceof Error ? err.message : 'Setup failed'));

    const cleanup = window.electronAPI.on.installProgress((event: InstallProgressEvent) => {
      if (event.projectId !== projectId) return;
      setMessage(event.message);
      setLogLines((lines) => [...lines, `[${new Date().toLocaleTimeString()}] [${event.stage}] ${event.message}`].slice(-500));
      const percent = event.message.match(/Progress:\s*(\d+)%/i);
      if (percent) setModelPercent(Number(percent[1]));

      if (event.stage === 'complete') {
        finished = true;
        setStage('complete');
        clearInterval(ticker);
        completeTimer = setTimeout(() => onComplete(projectId), 800);
      } else if (event.stage === 'error') {
        clearInterval(ticker);
        fail(event.message);
      } else {
        setStage(event.stage);
      }
    });

    return () => {
      finished = true;
      cleanup();
      clearInterval(ticker);
      if (completeTimer) clearTimeout(completeTimer);
    };
  }, [attempt]);

  async function cancelInstallation() {
    setIsCanceling(true);
    setCancelFailed(false);
    try {
      const result = await window.electronAPI.projects.cancelInstall({ projectId });
      if (!result.ok || !result.canceled) {
        setIsCanceling(false);
        setCancelFailed(true);
      }
    } catch {
      setIsCanceling(false);
      setCancelFailed(true);
    }
  }

  const currentStep = STAGE_STEP[stage] ?? 0;
  const isComplete = stage === 'complete';
  const progress = modelPercent !== null && stage === 'installing'
    ? 28 + Math.round(modelPercent * 0.17)
    : (STAGE_PROGRESS[stage] ?? 10);

  return (
    <div className="ui-page ui-page--narrow">
      {failure !== null ? (
        <>
          <h1 className="ui-h1">{goal ? 'Couldn\u2019t get this ready' : <>Couldn&rsquo;t set up {projectName}</>}</h1>
          <Notice tone="danger">
            {isMissingKeyError(failure)
              ? 'CLUI needs to connect to AI to finish this. Connect it, then try again.'
              : goal
                ? 'Setup didn\u2019t finish. Try again, or go back and try another way.'
                : "Setup didn\u2019t finish. Try again, or go back and pick a different tool."}
          </Notice>
          <div className="ui-row">
            <Button variant="primary" onClick={() => setAttempt((v) => v + 1)}>Try again</Button>
            <Button variant="secondary" onClick={onBack}>Back</Button>
          </div>
        </>
      ) : (
        <>
          <h1 className="ui-h1">{isComplete ? 'Ready' : goal ? 'Getting this ready' : `Setting up ${projectName}`}</h1>
          {goal && !isComplete && <p className="ui-muted">{goal.trim().replace(/[.!]+$/, '')}</p>}
          <p className="ui-lead" role="status">{STAGE_SENTENCE[stage] ?? 'Working on it.'}</p>
          <Progress value={progress} label="Setup progress" />

          <ol className="pf-steps">
            {STEPS.map((label, i) => {
              const done = isComplete || i < currentStep;
              const active = !done && i === currentStep;
              return (
                <li key={label} className={`pf-step ${done ? 'pf-step--done' : ''} ${active ? 'pf-step--active' : ''}`} aria-current={active ? 'step' : undefined}>
                  <span className="pf-step__mark">{done && <Icon name="check" size={12} />}</span>
                  <span>{label}</span>
                  <span className="ui-sr-only">{done ? ' (done)' : active ? ' (in progress)' : ''}</span>
                </li>
              );
            })}
          </ol>

          {!isComplete && (
            <div className="ui-row">
              <span className="ui-muted ui-small">Elapsed {formatElapsed(elapsed)}</span>
              <span style={{ flex: 1 }} />
              <Button variant="secondary" size="sm" onClick={() => void cancelInstallation()} loading={isCanceling}>
                Cancel
              </Button>
            </div>
          )}
          {cancelFailed && <Notice>This can&rsquo;t be cancelled right now. It will be possible again in a moment.</Notice>}
          {modelPercent !== null && stage === 'installing' && (
            <p className="ui-muted ui-small">Large downloads can take several minutes. Setup continues as long as data is arriving.</p>
          )}
        </>
      )}

      <Disclosure label="Details">
        <div className="ui-stack">
          <div className="ui-row" style={{ justifyContent: 'space-between' }}>
            <span className="ui-small ui-muted">{failure ?? message}</span>
            <Button variant="ghost" size="sm" icon="copy" onClick={() => void window.electronAPI.clipboard.write(logLines.join('\n'))}>Copy</Button>
          </div>
          <LogBox lines={logLines} />
        </div>
      </Disclosure>
    </div>
  );
}
