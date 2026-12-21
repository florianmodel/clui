import { ReportProblem } from '../../common/FeedbackSection.js';
import { useState, useEffect, useRef } from 'react';
import type { UISchema, Step, ExecLogEvent, ExecCompleteEvent } from '@gui-bridge/shared';
import { BackButton, Button, Disclosure, Notice } from '../../ui/index.js';
import { fileKind } from '../components/DragDropFile.js';
import { StepField } from './GuidedForm/StepField.js';
import { RunDetails } from './GuidedForm/RunDetails.js';
import { numberProblem, rangeView } from './GuidedForm/numberRange.js';
import { conversionPair, unsupportedInput } from '@gui-bridge/shared';
import { jobTitle, taskTitle } from '../things.js';
import { RunningPanel } from './GuidedForm/RunPanels.js';
import { LogRing, appendDiagnostic } from './GuidedForm/runLogs.js';
import { RecentRuns } from './GuidedForm/RecentRuns.js';
import { useT, type MessageKey } from '../../../i18n/index.js';
import './GuidedForm/GuidedForm.css';

interface Props {
  schema: UISchema;
  projectId: string;
  /** Which job (workflow) to show; defaults to the first one. */
  workflowId?: string;
  schemaSource?: string;
  sampleError?: string;
  alternativeLabel?: string;
  onAlternative?: (values: Record<string, unknown>, destination: string) => void;
  initialDestination?: string;
  initialValues?: Record<string, unknown>;
  contextHint?: {
    title: string;
    description: string;
  };
  onResult: (outputFiles: string[], logs: ExecLogEvent[], values: Record<string, unknown>, outputDir: string) => void;
  onBack: () => void;
  /** Called when an AI action fails because no key is set. */
  onNeedKey: () => void;
  /** Called when a run starts (true) or ends (false). */
  onRunningChange?: (running: boolean) => void;
}

type Workflow = UISchema['workflows'][number];
type RunState = 'idle' | 'running' | 'error';

/** Explain a slow stop while continuing to wait for the run's completion. */
const STOP_CONFIRM_MS = 8000;
const DESTINATION_KEY = 'clui.jobDestination';

interface ActiveRun {
  submitted: boolean;
  stopRequested: boolean;
  logCleanup?: () => void;
  completeCleanup?: () => void;
  stopTimer?: ReturnType<typeof setTimeout>;
  logFrame?: number;
}

interface FailedRun {
  message: string;
  kind: 'command' | 'start' | 'destination' | 'save';
  outputDir: string;
  values: Record<string, unknown>;
  workflow: Workflow;
  diagnostics: string;
  completion?: ExecCompleteEvent;
}

function readDestination(): string {
  try { return localStorage.getItem(DESTINATION_KEY) ?? ''; } catch { return ''; }
}

function cleanupRun(run: ActiveRun) {
  clearTimeout(run.stopTimer);
  if (run.logFrame !== undefined) cancelAnimationFrame(run.logFrame);
  run.logCleanup?.();
  run.completeCleanup?.();
}
type FixedExecute = Pick<Workflow['execute'], 'executable' | 'args' | 'shellScript'>;

/** Automatic fixes tried per visit to this screen, so a stubborn failure cannot loop. */
const MAX_AUTO_FIXES = 2;

const KEY_ERROR = /api key|key (is )?(missing|not set)|add one in settings|no key/i;

/** "Add a video to continue" etc., keyed by the kind of file the step accepts. */
const ADD_FILE_KEY: Record<string, MessageKey> = {
  video: 'jobs.form.addVideo', audio: 'jobs.form.addAudio', image: 'jobs.form.addImage', document: 'jobs.form.addDocument',
};

function initValues(workflow: Workflow, initialValues?: Record<string, unknown>): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const step of workflow.steps ?? []) {
    if (step.default !== undefined) values[step.id] = step.default;
  }
  return { ...values, ...(initialValues ?? {}) };
}

function isFileStep(step: Step): boolean {
  return step.type === 'file_input' || step.type === 'directory_input';
}

function hasValue(step: Step, val: unknown): boolean {
  if (isFileStep(step)) return Array.isArray(val) ? val.length > 0 : !!val;
  return val !== undefined && val !== null && val !== '';
}

function applyFix(wf: Workflow, execute: FixedExecute): Workflow {
  if (execute.shellScript?.trim()) {
    return { ...wf, execute: { ...wf.execute, shellScript: execute.shellScript.trim(), executable: undefined, args: undefined, command: undefined } };
  }
  return { ...wf, execute: { ...wf.execute, executable: execute.executable?.trim(), args: execute.args ?? [], shellScript: undefined, command: undefined } };
}

export function GuidedForm({ schema, projectId, workflowId, initialValues, contextHint, sampleError, initialDestination, alternativeLabel, onAlternative, onResult, onBack, onNeedKey, onRunningChange }: Props) {
  const t = useT();
  const workflow = schema.workflows.find((w) => w.id === workflowId) ?? schema.workflows[0];

  const [values, setValues] = useState<Record<string, unknown>>(() => initValues(workflow, initialValues));
  const [currentWorkflow, setCurrentWorkflow] = useState(workflow);
  const [runState, setRunState] = useState<RunState>('idle');
  const [failure, setFailure] = useState<FailedRun | null>(null);
  const [destination, setDestination] = useState(() => initialDestination ?? readDestination());
  const [pickerError, setPickerError] = useState('');
  const [pickingDestination, setPickingDestination] = useState(false);
  const [progress, setProgress] = useState<ExecLogEvent>();
  const [runInputCount, setRunInputCount] = useState(0);
  const [logs, setLogs] = useState<ExecLogEvent[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [stopping, setStopping] = useState(false);
  const [stopNotice, setStopNotice] = useState('');
  const [fixStatus, setFixStatus] = useState<'idle' | 'thinking' | 'done' | 'found'>('idle');
  // Status while CLUI repairs the tool itself before a run, and the failure text if that did not work.
  const [repairMsg, setRepairMsg] = useState('');
  const [repairFailed, setRepairFailed] = useState('');
  const [aiReady, setAiReady] = useState(true);
  const autoFixes = useRef(0);
  const activeRun = useRef<ActiveRun | null>(null);
  const saveBusy = useRef(false);
  const [discarding, setDiscarding] = useState(false);
  const mounted = useRef(false);
  const fixing = useRef<object | null>(null);
  const repairFailedRef = useRef(false);

  const formRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const prevRunState = useRef<RunState>('idle');
  const onRunningChangeRef = useRef(onRunningChange);
  onRunningChangeRef.current = onRunningChange;

  useEffect(() => window.electronAPI.on.toolRepair((event) => {
    if (event.projectId !== projectId) return;
    if (event.state === 'repairing') { setRepairMsg(t('jobs.run.preparing')); setRepairFailed(''); }
    else if (event.state === 'repaired') setRepairMsg('');
    else { repairFailedRef.current = true; setRepairMsg(''); setRepairFailed(t('jobs.run.couldNotStart')); }
  }), [projectId, t]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      fixing.current = null;
      const run = activeRun.current;
      if (run) {
        activeRun.current = null;
        cleanupRun(run);
        if (run.submitted && !run.stopRequested) void window.electronAPI.exec.cancel().catch(() => undefined);
      }
      if (run) onRunningChangeRef.current?.(false);
    };
  }, []);

  useEffect(() => {
    onRunningChangeRef.current?.(runState === 'running');
  }, [runState]);

  useEffect(() => {
    if (runState !== 'running') return;
    const startTime = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - startTime) / 1000)), 500);
    return () => clearInterval(timer);
  }, [runState]);

  useEffect(() => {
    const prev = prevRunState.current;
    prevRunState.current = runState;
    if (prev === 'running' && runState !== 'running') {
      const target = runState === 'error' ? errorRef.current : formRef.current?.querySelector<HTMLElement>('button[type="submit"]');
      target?.focus();
    }
  }, [runState]);

  const visible = (workflow.steps ?? []).filter((s) => {
    if (!s.showIf) return true;
    return String(values[s.showIf.stepId]) === String(s.showIf.equals);
  });
  const isPrimary = (s: Step) => s.required || (isFileStep(s) && !s.advanced);
  const primarySteps = [...visible.filter((s) => isPrimary(s) && isFileStep(s)), ...visible.filter((s) => isPrimary(s) && !isFileStep(s))];
  const moreSteps = visible.filter((s) => !isPrimary(s));

  const fileSteps = visible.filter(isFileStep);
  const inputCount = fileSteps.reduce((count, step) => {
    const value = values[step.id];
    return count + (Array.isArray(value) ? value.length : hasValue(step, value) ? 1 : 0);
  }, 0);

  const missing = visible.find((s) => s.required && !hasValue(s, values[s.id]));
  const badNumber = visible.find((s) => s.type === 'number' && !rangeView(s) && numberProblem(values[s.id], s));
  const disabledReason = missing
    ? isFileStep(missing)
      ? missing.type === 'directory_input' ? t('jobs.form.chooseFolder') : t(ADD_FILE_KEY[fileKind(missing.accept) ?? ''] ?? 'jobs.form.addFile')
      : t('jobs.form.fillIn', { field: jobTitle(missing.label) })
    : badNumber ? t('jobs.form.check', { field: jobTitle(badNumber.label) }) : null;

  const pair = conversionPair(workflow);
  const title = taskTitle(workflow);
  const displayStep = (step: Step): Step => pair ? { ...step, label: pair.input.toUpperCase(), description: undefined } : step;

  // "Tested on a sample file" when setup's sample run passed for this job.
  const [tested, setTested] = useState(false);
  useEffect(() => {
    let live = true;
    setTested(false);
    if (!sampleError) {
      void window.electronAPI.projects.get({ projectId }).then((res) => {
        const passed = res.meta?.verification?.checks.some((c) => c.id === `smoke:${workflow.id}` && c.status === 'passed');
        if (live) setTested(!!passed);
      }).catch(() => undefined);
    }
    return () => { live = false; };
  }, [projectId, workflow.id, sampleError]);

  function releaseRun(run: ActiveRun) {
    if (activeRun.current !== run) return;
    activeRun.current = null;
    cleanupRun(run);
    setStopping(false);
    setStopNotice('');
    setRepairMsg('');
  }

  function showFailure(next: FailedRun) {
    setFailure(next);
    setRunState('error');
    if (next.kind === 'command' && !unsupportedInput(next.diagnostics) && !repairFailedRef.current && autoFixes.current < MAX_AUTO_FIXES) void findFix(next, false);
  }

  async function handleRun(target = destination) {
    if (activeRun.current) return;
    const run: ActiveRun = { submitted: false, stopRequested: false };
    const wf = currentWorkflow;
    activeRun.current = run;
    fixing.current = null;
    setRunState('running');
    setFailure(null);
    setFixStatus('idle');
    setAiReady(true);
    repairFailedRef.current = false;
    setRepairFailed('');
    setPickerError('');
    setLogs([]);
    setProgress(undefined);
    setElapsed(0);
    setRunInputCount(inputCount);

    const logsCollected = new LogRing();
    let diagnostics = '';
    let runId: string | null = null;
    let outputDir = target;
    const earlyLogs = new LogRing();
    const earlyComplete = new Map<string, ExecCompleteEvent>();

    const handleLog = (event: ExecLogEvent) => {
      if (event.stage) setProgress(event);
      if (!event.line) return;
      logsCollected.push(event);
      if (event.stream === 'stderr' || event.stream === 'system') diagnostics = appendDiagnostic(diagnostics, event.line);
    };
    const handleComplete = (event: ExecCompleteEvent) => {
      releaseRun(run);
      const finalLogs = logsCollected.toArray();
      setLogs(finalLogs);
      if (event.recoverable || event.destinationError) {
        showFailure({
          kind: 'save', message: event.error ?? t('jobs.save.failed'), outputDir,
          values, workflow: wf, diagnostics, completion: event,
        });
      } else if (event.canceled) {
        setRunState('idle');
      } else if (event.exitCode === 0) {
        setRunState('idle');
        keepFixedJob(wf);
        onResult(event.outputFiles, finalLogs, values, outputDir);
      } else {
        const message = event.error ?? t('jobs.run.stoppedEarly');
        showFailure({
          kind: 'command', message, outputDir, values, workflow: wf,
          diagnostics: appendDiagnostic(diagnostics, message), completion: event,
        });
      }
    };

    try {
      if (!outputDir) outputDir = await window.electronAPI.app.getDesktopPath();
      if (activeRun.current !== run) return;

      run.logCleanup = window.electronAPI.on.log((event) => {
        if (runId === null) earlyLogs.push(event);
        else if (event.runId === runId) {
          handleLog(event);
          if (run.logFrame === undefined) {
            run.logFrame = requestAnimationFrame(() => {
              run.logFrame = undefined;
              setLogs(logsCollected.toArray());
            });
          }
        }
      });
      run.completeCleanup = window.electronAPI.on.complete((event) => {
        if (runId === null) {
          if (earlyComplete.size < 10) earlyComplete.set(event.runId, event);
        } else if (event.runId === runId) handleComplete(event);
      });

      run.submitted = true;
      const res = await window.electronAPI.exec.schemaRun({
        workflow: wf,
        dockerImage: schema.dockerImage,
        dockerfilePath: schema.dockerfilePath,
        inputs: values,
        outputDir,
        projectId,
      });
      if (activeRun.current !== run) return;
      if (!res.ok || !res.runId) {
        releaseRun(run);
        if (res.canceled) { setRunState('idle'); return; }
        showFailure({
          kind: res.destinationError ? 'destination' : 'start',
          message: res.error ?? t('jobs.run.couldNotStart'), outputDir, values, workflow: wf, diagnostics,
        });
        return;
      }
      runId = res.runId;
      for (const event of earlyLogs.toArray()) if (event.runId === runId) handleLog(event);
      setLogs(logsCollected.toArray());
      const done = earlyComplete.get(runId);
      if (done) handleComplete(done);
    } catch (err) {
      if (activeRun.current !== run) return;
      releaseRun(run);
      showFailure({
        kind: 'start', message: err instanceof Error ? err.message : String(err),
        outputDir, values, workflow: wf, diagnostics,
      });
    }
  }

  /** A fix that worked sticks: the main process re-validates and saves it for next time. */
  function keepFixedJob(wf: Workflow) {
    if (JSON.stringify(wf.execute) === JSON.stringify(workflow.execute)) return;
    void window.electronAPI.schema
      .saveFixedJob({ projectId, workflowId: wf.id, execute: wf.execute })
      .catch(() => undefined);
  }

  async function findFix(failedRun: FailedRun, manual: boolean) {
    if (fixing.current && !manual) return;
    const request = {};
    fixing.current = request;
    // A slow provider must never lock the form or apply a stale suggestion.
    const timeout = setTimeout(() => {
      if (fixing.current !== request) return;
      fixing.current = null;
      setFixStatus('done');
    }, 20_000);
    let requested = manual;
    if (manual) {
      setFixStatus('thinking');
    }
    function needKey() {
      setAiReady(false);
      setFixStatus('idle');
      if (manual) onNeedKey();
    }
    try {
      const cfg = await window.electronAPI.config.get();
      if (fixing.current !== request || (!manual && !cfg.config.autoRepair)) return;
      if (!cfg.hasApiKey && !cfg.config.mockMode) { needKey(); return; }
      if (!manual) autoFixes.current += 1;
      requested = true;
      setAiReady(true);
      setFixStatus('thinking');
      const res = await window.electronAPI.exec.autofix({
        workflow: failedRun.workflow,
        errorOutput: failedRun.diagnostics,
        manual,
      });
      if (fixing.current !== request) return;
      if (KEY_ERROR.test(res.error ?? '')) { needKey(); return; }
      setFixStatus('done');
      if (!res.ok || !res.execute) {
        return;
      }
      setCurrentWorkflow(applyFix(failedRun.workflow, res.execute));
      setFixStatus('found');
    } catch (err) {
      if (fixing.current !== request || !requested) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (KEY_ERROR.test(msg)) { needKey(); return; }
      setFixStatus('done');
    } finally {
      clearTimeout(timeout);
      if (fixing.current === request) fixing.current = null;
    }
  }

  async function chooseDestination() {
    setPickerError('');
    setPickingDestination(true);
    try {
      const choice = await window.electronAPI.files.pick({
        title: t('jobs.destination.choose'), properties: ['openDirectory'],
      });
      if (!mounted.current || choice.canceled || !choice.filePaths[0]) return;
      const picked = choice.filePaths[0];
      setDestination(picked);
      try { localStorage.setItem(DESTINATION_KEY, picked); } catch { /* The choice still works for this visit. */ }
      return picked;
    } catch {
      if (mounted.current) setPickerError(t('jobs.finder.pickerFailed'));
    } finally {
      if (mounted.current) setPickingDestination(false);
    }
  }

  async function retrySaving(failedRun: FailedRun, chooseElsewhere: boolean) {
    const { completion } = failedRun;
    if (!completion?.recoverable || saveBusy.current || activeRun.current) return;
    saveBusy.current = true;
    setPickerError('');
    const run: ActiveRun = { submitted: false, stopRequested: false };
    let outputDir = failedRun.outputDir;
    try {
      if (chooseElsewhere) outputDir = await chooseDestination() || '';
      if (!outputDir || !mounted.current) return;

      activeRun.current = run;
      setRunState('running');
      setElapsed(0);
      setProgress({ runId: completion.runId, stage: 'saving', stream: 'system', line: '', timestamp: 0 });
      run.logCleanup = window.electronAPI.on.log((event) => {
        if (event.runId === completion.runId && event.stage === 'saving') setProgress(event);
      });

      run.submitted = true;
      const result = await window.electronAPI.exec.retrySave({ runId: completion.runId, outputDir });
      if (activeRun.current !== run) return;
      releaseRun(run);
      if (result.exitCode === 0 && !result.canceled && !result.recoverable && !result.destinationError) {
        setRunState('idle');
        setFailure(null);
        keepFixedJob(failedRun.workflow);
        onResult(result.outputFiles, logs, failedRun.values, outputDir);
      } else {
        const outputFiles = [...new Set([...completion.outputFiles, ...result.outputFiles])];
        showFailure({
          ...failedRun, outputDir, message: result.error ?? t('jobs.save.failed'),
          completion: { ...result, outputFiles },
        });
      }
    } catch (err) {
      if (activeRun.current !== run) return;
      releaseRun(run);
      const message = err instanceof Error ? err.message : String(err);
      showFailure({ ...failedRun, outputDir, message });
    } finally {
      saveBusy.current = false;
    }
  }

  async function discardSaving(failedRun: FailedRun) {
    const completion = failedRun.completion;
    if (!completion?.recoverable || saveBusy.current || activeRun.current) return;
    saveBusy.current = true;
    setDiscarding(true);
    setPickerError('');
    try {
      const consent = await window.electronAPI.dialog.confirm({
        title: t('jobs.save.discardTitle'),
        message: t('jobs.save.discardConfirm'),
        confirmLabel: t('jobs.save.discard'),
      });
      if (!consent.confirmed || !mounted.current) return;
      await window.electronAPI.exec.discardSave(completion.runId);
      if (!mounted.current) return;
      setFailure(null);
      setRunState('idle');
    } catch {
      if (mounted.current) setPickerError(t('jobs.save.discardFailed'));
    } finally {
      saveBusy.current = false;
      if (mounted.current) setDiscarding(false);
    }
  }

  function stop() {
    const run = activeRun.current;
    if (!run || run.stopRequested) return;
    if (!run.submitted) {
      releaseRun(run);
      setRunState('idle');
      return;
    }
    run.stopRequested = true;
    setStopNotice('');
    setStopping(true);
    run.stopTimer = setTimeout(() => setStopNotice(t('jobs.run.stopUnconfirmed')), STOP_CONFIRM_MS);
    void window.electronAPI.exec.cancel().catch(() => {
      if (activeRun.current !== run) return;
      clearTimeout(run.stopTimer);
      run.stopRequested = false;
      setStopping(false);
      setStopNotice(t('jobs.run.stopUnconfirmed'));
    });
  }

  function changeValue(id: string, value: unknown) {
    if (!failure?.completion?.recoverable) {
      fixing.current = null;
      setFixStatus('idle');
      setFailure(null);
      setRunState('idle');
      setPickerError('');
    }
    setValues((previous) => ({ ...previous, [id]: value }));
  }

  if (runState === 'running') {
    return (
      <div className="ui-page ui-page--narrow">
        <RunningPanel
          title={title} status={repairMsg} logs={logs} elapsed={elapsed}
          progress={progress} inputCount={runInputCount} stopping={stopping} stopNotice={stopNotice} onStop={stop}
        />
      </div>
    );
  }

  const failed = failure !== null;
  const recovering = !!failure?.completion?.recoverable;
  const busy = pickingDestination || discarding;
  const logLines = failure ? [failure.message, ...logs.map((entry) => entry.line)].filter(Boolean) : [];
  const incompatible = failure?.kind === 'command' && unsupportedInput(failure.diagnostics);
  const notice = incompatible ? t('jobs.task.unsupported', { tool: schema.projectName })
    : failure?.kind === 'save' ? t('jobs.save.failed')
    : failure?.kind === 'destination' ? t('jobs.destination.unavailable')
    : failure?.kind === 'start' ? t('jobs.run.couldNotStart')
    : fixStatus === 'thinking' ? t('jobs.fix.looking')
    : fixStatus === 'found' ? t('jobs.fix.changed')
    : repairFailed || (fixStatus === 'done' ? t('jobs.task.failed') : t('jobs.run.stoppedEarly'));

  const alternative = onAlternative && (
    <Button variant={incompatible || sampleError ? 'primary' : 'secondary'} size="lg" onClick={() => onAlternative(values, destination)}>
      {alternativeLabel ?? t('jobs.task.alternative')}
    </Button>
  );

  if (sampleError) {
    return (
      <div className="ui-page ui-page--narrow">
        <BackButton onClick={onBack} />
        <h1 className="ui-h1">{title}</h1>
        <Notice>{t(unsupportedInput(sampleError) ? 'jobs.task.unsupported' : 'jobs.task.sampleFailed', { tool: schema.projectName })}</Notice>
        <div className="gf-btn-row">{alternative}</div>
        <ReportProblem area="sample" error={sampleError} />
        <Disclosure label={t('jobs.details')}><pre className="gf-details__cmd">{sampleError}</pre></Disclosure>
      </div>
    );
  }

  return (
    <div className="ui-page ui-page--narrow" ref={formRef}>
      <BackButton onClick={onBack} />

      <header className="gf-head">
        <h1 className="ui-h1">{title}</h1>
        {!pair && workflow.description && <p className="ui-lead">{workflow.description}</p>}
        <div className="gf-uses">{t('jobs.form.uses', { tool: schema.projectName })}{tested ? ` · ${t('jobs.form.tested')}` : ''}</div>
      </header>

      {contextHint && (
        <Notice>
          <strong>{contextHint.title}</strong>
          <div className="ui-muted">{contextHint.description}</div>
        </Notice>
      )}

      <form
        noValidate
        className="gf-form"
        data-workflow-id={workflow.id}
        onSubmit={(e) => { e.preventDefault(); if (!disabledReason && !failed && !busy) void handleRun(); }}
      >
        {primarySteps.map((s) => (
          <StepField key={s.id} step={displayStep(s)} value={values[s.id]} onChange={(v) => changeValue(s.id, v)} />
        ))}

        {inputCount > 1 && <span className="gf-reason" role="status">{t('jobs.form.inputCount', { count: inputCount })}</span>}

        {moreSteps.length > 0 && (
          <Disclosure label={t('jobs.form.moreOptions')}>
            <div className="gf-more">
              {moreSteps.map((s) => (
                <StepField key={s.id} step={displayStep(s)} value={values[s.id]} onChange={(v) => changeValue(s.id, v)} />
              ))}
            </div>
          </Disclosure>
        )}

        <div className="gf-actions">
          {!recovering && (
            <div className="gf-details__row">
              <span className="gf-saved" title={destination}>
                {t('jobs.destination.folder', { folder: destination || t('setup.result.yourDesktop') })}
              </span>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => void chooseDestination()}>
                {t('jobs.destination.change')}
              </Button>
            </div>
          )}

          {pickerError && !failed && <Notice tone="danger">{pickerError}</Notice>}

          {failure && (
            <>
              <div ref={errorRef} tabIndex={-1} className="gf-error">
                <Notice tone={fixStatus === 'thinking' || fixStatus === 'found' ? 'neutral' : 'danger'}>
                  {pickerError || notice}
                </Notice>
              </div>
              {recovering ? (
                <>
                <p className="ui-small ui-muted">{t('jobs.save.expiration')}</p>
                <div className="gf-btn-row">
                  <Button variant="primary" size="lg" disabled={busy} onClick={() => void retrySaving(failure, false)}>
                    {t('jobs.save.retry')}
                  </Button>
                  <Button variant="secondary" size="lg" disabled={busy} onClick={() => void retrySaving(failure, true)}>
                    {t('jobs.save.elsewhere')}
                  </Button>
                  <Button variant="ghost" size="lg" disabled={busy} onClick={() => void discardSaving(failure)}>
                    {t('jobs.save.discard')}
                  </Button>
                </div>
                </>
              ) : (
                <div className="gf-btn-row">
                  {!incompatible && <Button variant="primary" size="lg" disabled={!!disabledReason || busy} onClick={() => void handleRun()}>{t('common.tryAgain')}</Button>}
                  {(incompatible || fixStatus === 'done' || !!repairFailed) && alternative}
                  {failure.kind === 'command' && !incompatible && !repairFailed && !busy && fixStatus === 'idle' && (aiReady ? (
                    <Button variant="secondary" size="lg" icon="sparkle" onClick={() => void findFix(failure, true)}>
                      {t('jobs.fix.look')}
                    </Button>
                  ) : (
                    <Button variant="secondary" size="lg" icon="sparkle" onClick={onNeedKey}>{t('jobs.fix.connectAi')}</Button>
                  ))}
                </div>
              )}
              {!!failure.completion?.outputFiles.length && (
                <Disclosure label={t('jobs.save.partial')}>
                  <ul className="gf-partial">
                    {failure.completion.outputFiles.map((filePath) => (
                      <li key={filePath}>
                        <span className="ui-small" title={filePath}>{filePath.split(/[\\/]/).pop()}</span>
                        <Button variant="secondary" size="sm" onClick={() => {
                          void window.electronAPI.files.showInFinder(filePath).catch(() => setPickerError(t('jobs.file.actionFailed')));
                        }}>{t('setup.result.showInFinder')}</Button>
                      </li>
                    ))}
                  </ul>
                </Disclosure>
              )}
            </>
          )}

          {!failed && (
            <div className="gf-primary-row">
              <Button type="submit" variant="primary" size="lg" disabled={!!disabledReason || busy}>{title}</Button>
              {disabledReason && <span className="gf-reason" role="status">{disabledReason}</span>}
            </div>
          )}
          {failure && <ReportProblem area={failure.kind} error={failure.diagnostics || failure.message} exitCode={failure.completion?.exitCode} />}
          <RunDetails
            workflow={currentWorkflow}
            values={values}
            dockerImage={schema.dockerImage}
            dockerfilePath={schema.dockerfilePath}
            projectId={projectId}
            destination={destination}
            ready={!recovering && !disabledReason}
            logLines={logLines}
          />
        </div>
      </form>

      {!failed && (
        <RecentRuns
          projectId={projectId}
          workflowId={workflow.id}
          onRedo={(inputs) => {
            const known = new Set((workflow.steps ?? []).map((st) => st.id));
            const picked: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(inputs)) if (known.has(k)) picked[k] = v;
            setValues(initValues(workflow, picked));
          }}
        />
      )}
    </div>
  );
}
