import { ReportProblem } from '../../common/FeedbackSection.js';
import { useEffectEvent, useState, useEffect, useRef } from 'react';
import type { InstallProgressEvent, SearchResult } from '@gui-bridge/shared';
import { matchCatalogJob } from '@gui-bridge/shared';
import { Button, Disclosure, Icon, LogBox, Notice, Progress } from '../../ui/index.js';
import { isCancelMessage, isMissingKeyError } from './flowUtils.js';
import { useT, type MessageKey } from '../../../i18n/index.js';
import './ProjectFlow.css';

/** Four steps the user sees; each real install stage belongs to one of them. */
const STEPS: MessageKey[] = ['setup.install.stepDownload', 'setup.install.stepCheck', 'setup.install.stepScreen', 'setup.install.stepReady'];

const STAGE_STEP: Record<string, number> = {
  cloning: 0, detecting: 0, registry: 0, installing: 0,
  building: 1, analyzing: 1,
  generating: 2, verifying: 2,
  complete: 3,
};

const STAGE_SENTENCE: Record<string, MessageKey> = {
  cloning: 'setup.install.stageCloning',
  detecting: 'setup.install.stageLooking',
  registry: 'setup.install.stageLooking',
  installing: 'setup.install.stageInstalling',
  building: 'setup.install.stageBuilding',
  analyzing: 'setup.install.stageAnalyzing',
  generating: 'setup.install.stageGenerating',
  verifying: 'setup.install.stageVerifying',
  complete: 'setup.install.stageComplete',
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

function formatElapsed(seconds: number, t: ReturnType<typeof useT>): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : t('setup.install.seconds', { seconds: s });
}

export function InstallingScreen({ owner, repo, projectName, searchResult, intent, goal, onComplete, onBack, onNeedKey }: Props) {
  const t = useT();
  const projectId = `${owner}--${repo}`;
  const [stage, setStage] = useState<string>('cloning');
  const [message, setMessage] = useState(() => t('setup.install.starting'));
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [isCanceling, setIsCanceling] = useState(false);
  const [cancelFailed, setCancelFailed] = useState(false);
  const [modelPercent, setModelPercent] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const preparing = useRef(false);
  const onNeedKeyRef = useRef(onNeedKey);
  onNeedKeyRef.current = onNeedKey;
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  // Read current labels and callbacks without restarting installation on a language change.
  const onReady = useEffectEvent(onComplete);
  const label = useEffectEvent(t);
  useEffect(() => {
    setFailure(null);
    setIsCanceling(false);
    setCancelFailed(false);
    setModelPercent(null);
    setStage('cloning');
    setElapsed(0);
    setLogLines([`[${new Date().toLocaleTimeString()}] ${label('setup.install.logStart', { name: `${owner}/${repo}` })}`]);
    let completeTimer: ReturnType<typeof setTimeout> | undefined;
    let verificationTimer: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    let verifying = false;
    const startedAt = Date.now();
    const ticker = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);

    function fail(text: string) {
      if (finished) return;
      finished = true;
      clearInterval(ticker);
      if (isCancelMessage(text.replace(/^Installation failed: /, ''))) { finished = true; onBackRef.current(); return; }
      setFailure(text);
      if (isMissingKeyError(text)) onNeedKeyRef.current();
    }

    async function verifyCompletion() {
      if (finished || verifying) return;
      verifying = true;
      try {
        const saved = await window.electronAPI.projects.get({ projectId });
        if (finished) return;
        if (!saved.ok || !saved.meta) {
          fail(saved.error ?? label('setup.install.failed'));
          return;
        }
        finished = true;
        clearInterval(ticker);
        if (saved.meta.status !== 'ready' || (saved.meta.projectType !== 'web-app' && !saved.schema)) {
          // The project screen explains what needs attention.
          onReady(projectId);
          return;
        }
        setStage('complete');
        completeTimer = setTimeout(() => onReady(projectId), 800);
      } catch (error) {
        fail(error instanceof Error ? error.message : label('setup.install.failed'));
      } finally {
        verifying = false;
      }
    }

    // Fresh install, or UI generation for an already-installed project with no screen yet.
    preparing.current = true;
    void window.electronAPI.projects.get({ projectId }).then((existing) => {
      if (finished || !preparing.current) return;
      preparing.current = false;
      if (existing.ok && existing.meta?.status === 'no-schema' && !matchCatalogJob(intent ?? '')) {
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
      if (finished || !res) return;
      const r = res as { ok?: boolean; error?: string };
      if (r.ok === false) fail(r.error ?? label('setup.install.failed'));
      else if (r.ok) void verifyCompletion();
      else fail(label('setup.install.failed'));
    }).catch((err) => fail(err instanceof Error ? err.message : label('setup.install.failed')));

    const cleanup = window.electronAPI.on.installProgress((event: InstallProgressEvent) => {
      if (finished || event.projectId !== projectId) return;
      setMessage(event.message);
      setLogLines((lines) => [...lines, `[${new Date().toLocaleTimeString()}] [${event.stage}] ${event.message}`].slice(-500));
      const percent = event.message.match(/Progress:\s*(\d+)%/i);
      if (percent) setModelPercent(Number(percent[1]));

      if (event.stage === 'complete') {
        // The install response may still be pending. Verify after a short
        // delay if it never arrives, and never trust the event as proof of readiness.
        if (!verificationTimer) verificationTimer = setTimeout(() => void verifyCompletion(), 1500);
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
      if (verificationTimer) clearTimeout(verificationTimer);
    };
  }, [attempt, projectId, owner, repo, intent, searchResult, projectName]);

  async function cancelInstallation() {
    if (preparing.current) {
      preparing.current = false;
      onBack();
      return;
    }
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

  const needsDocker = failure?.endsWith('Docker is unavailable.');
  const [startingDocker, setStartingDocker] = useState(false);
  useEffect(() => {
    if (!startingDocker) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = Date.now() + 60_000;
    async function check() {
      const ready = await window.electronAPI.docker.checkHealth().then(h => h.ok).catch(() => false);
      if (!active) return;
      if (ready || Date.now() >= deadline) {
        setStartingDocker(false);
        if (ready) setAttempt(v => v + 1);
      } else {
        timer = setTimeout(check, 1500);
      }
    }
    void window.electronAPI.files.open('/Applications/Docker.app').then(() => {
      if (active) void check();
    }).catch(() => { if (active) setStartingDocker(false); });
    return () => { active = false; clearTimeout(timer); };
  }, [startingDocker]);

  const currentStep = STAGE_STEP[stage] ?? 0;
  const isComplete = stage === 'complete';
  const progress = modelPercent !== null && stage === 'installing'
    ? 28 + Math.round(modelPercent * 0.17)
    : (STAGE_PROGRESS[stage] ?? 10);

  return (
    <div className="ui-page ui-page--narrow">
      {failure !== null ? (
        <>
          <h1 className="ui-h1">{goal ? t('setup.install.failTitleGoal') : t('setup.install.failTitle', { name: projectName })}</h1>
          <Notice tone="danger">
            {needsDocker ? t('setup.install.docker') : isMissingKeyError(failure)
              ? t('setup.install.needKey')
              : goal
                ? t('setup.install.failGoal')
                : t('setup.install.failTool')}
          </Notice>
          <div className="ui-row">
            {needsDocker
              ? <Button variant="primary" loading={startingDocker} onClick={() => setStartingDocker(true)}>{t('shell.settings.dockerStart')}</Button>
              : <Button variant="primary" onClick={() => setAttempt((v) => v + 1)}>{t('common.tryAgain')}</Button>}
            <Button variant="secondary" onClick={onBack}>{t('common.back')}</Button>
          </div>
        </>
      ) : (
        <>
          <h1 className="ui-h1">{isComplete ? t('setup.install.ready') : goal ? t('setup.install.titleGoal') : t('setup.install.title', { name: projectName })}</h1>
          {goal && !isComplete && <p className="ui-muted">{goal.trim().replace(/[.!]+$/, '')}</p>}
          <p className="ui-lead" role="status">{STAGE_SENTENCE[stage] ? t(STAGE_SENTENCE[stage]) : t('setup.install.working')}</p>
          <Progress value={progress} label={t('setup.install.progressLabel')} />

          <ol className="pf-steps">
            {STEPS.map((label, i) => {
              const done = isComplete || i < currentStep;
              const active = !done && i === currentStep;
              return (
                <li key={label} className={`pf-step ${done ? 'pf-step--done' : ''} ${active ? 'pf-step--active' : ''}`} aria-current={active ? 'step' : undefined}>
                  <span className="pf-step__mark">{done && <Icon name="check" size={12} />}</span>
                  <span>{t(label)}</span>
                  <span className="ui-sr-only">{done ? ` ${t('setup.install.stepDone')}` : active ? ` ${t('setup.install.stepActive')}` : ''}</span>
                </li>
              );
            })}
          </ol>

          {!isComplete && (
            <div className="ui-row">
              <span className="ui-muted ui-small">{t('setup.install.elapsed', { time: formatElapsed(elapsed, t) })}</span>
              <span style={{ flex: 1 }} />
              <Button variant="secondary" size="sm" onClick={() => void cancelInstallation()} loading={isCanceling}>
                {t('common.cancel')}
              </Button>
            </div>
          )}
          {cancelFailed && <Notice>{t('setup.install.cantCancel')}</Notice>}
          {modelPercent !== null && stage === 'installing' && (
            <p className="ui-muted ui-small">{t('setup.install.largeDownload')}</p>
          )}
        </>
      )}

      {failure && <ReportProblem area="setup" error={failure} />}
      <Disclosure label={t('setup.details')}>
        <div className="ui-stack">
          <div className="ui-row" style={{ justifyContent: 'space-between' }}>
            <span className="ui-small ui-muted">{failure ?? message}</span>
            <Button variant="ghost" size="sm" icon="copy" onClick={() => void window.electronAPI.clipboard.write(logLines.join('\n'))}>{t('setup.copy')}</Button>
          </div>
          <LogBox lines={logLines} />
        </div>
      </Disclosure>
    </div>
  );
}
