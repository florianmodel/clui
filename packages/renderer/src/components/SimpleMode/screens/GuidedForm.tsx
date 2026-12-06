import { useState, useEffect, useRef } from 'react';
import type { UISchema, Step, ExecLogEvent, ExecCompleteEvent } from '@gui-bridge/shared';
import { buildCommand } from '@gui-bridge/shared';
import { BackButton, Button, Disclosure, Notice } from '../../ui/index.js';
import { fileNoun } from '../components/DragDropFile.js';
import { StepField } from './GuidedForm/StepField.js';
import { RunDetails } from './GuidedForm/RunDetails.js';
import { numberProblem, rangeView } from './GuidedForm/numberRange.js';
import { jobTitle } from '../things.js';
import { RunningPanel, LogDetails } from './GuidedForm/RunPanels.js';
import { RecentRuns } from './GuidedForm/RecentRuns.js';
import './GuidedForm/GuidedForm.css';

interface Props {
  schema: UISchema;
  projectId: string;
  /** Which job (workflow) to show; defaults to the first one. */
  workflowId?: string;
  schemaSource?: string;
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

/** How long Stop waits for the run to confirm before giving the form back. */
const STOP_CONFIRM_MS = 8000;
type FixedExecute = Pick<Workflow['execute'], 'executable' | 'args' | 'shellScript'>;

/** Automatic fixes tried per visit to this screen, so a stubborn failure cannot loop. */
const MAX_AUTO_FIXES = 2;

const KEY_ERROR = /api key|key (is )?(missing|not set)|add one in settings|no key/i;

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

export function GuidedForm({ schema, projectId, workflowId, initialValues, contextHint, onResult, onBack, onNeedKey, onRunningChange }: Props) {
  const workflow = schema.workflows.find((w) => w.id === workflowId) ?? schema.workflows[0];

  const [values, setValues] = useState<Record<string, unknown>>(() => initValues(workflow, initialValues));
  const [currentWorkflow, setCurrentWorkflow] = useState(workflow);
  const [runState, setRunState] = useState<RunState>('idle');
  const [runError, setRunError] = useState('');
  const [logs, setLogs] = useState<ExecLogEvent[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [stopping, setStopping] = useState(false);
  const [stopNotice, setStopNotice] = useState('');
  const [fixStatus, setFixStatus] = useState<'idle' | 'thinking' | 'done'>('idle');
  const [fixMsg, setFixMsg] = useState('');
  // Status while CLUI repairs the tool itself before a run, and the failure text if that did not work.
  const [repairMsg, setRepairMsg] = useState('');
  const [repairFailed, setRepairFailed] = useState('');
  const [aiReady, setAiReady] = useState(true);
  const [fixedJob, setFixedJob] = useState(false);
  const autoFixes = useRef(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const errorOutputRef = useRef('');
  const isRunningRef = useRef(false);
  const stoppedRef = useRef(false);
  const cleanupLogRef = useRef<(() => void) | null>(null);
  const cleanupCompleteRef = useRef<(() => void) | null>(null);

  const stopTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const prevRunState = useRef<RunState>('idle');
  const onRunningChangeRef = useRef(onRunningChange);
  onRunningChangeRef.current = onRunningChange;

  useEffect(() => window.electronAPI.on.toolRepair((event) => {
    if (event.projectId !== projectId) return;
    if (event.state === 'repairing') { setRepairMsg(event.message); setRepairFailed(''); }
    else if (event.state === 'repaired') setRepairMsg('');
    else { setRepairMsg(''); setRepairFailed(event.message); }
  }), [projectId]);

  // Leaving while a run is active stops it; nothing keeps running unseen.
  useEffect(() => () => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (stopTimeoutRef.current) clearTimeout(stopTimeoutRef.current);
    if (isRunningRef.current) {
      void window.electronAPI.exec.cancel().catch(() => undefined);
      onRunningChangeRef.current?.(false);
    }
    cleanupLogRef.current?.();
    cleanupCompleteRef.current?.();
  }, []);

  useEffect(() => {
    onRunningChangeRef.current?.(runState === 'running');
    const prev = prevRunState.current;
    prevRunState.current = runState;
    if (prev === 'running' && runState !== 'running') {
      // Back from the running panel: land on the error, or the primary button.
      const target = runState === 'error' ? errorRef.current : formRef.current?.querySelector<HTMLElement>('button[type="submit"]');
      target?.focus();
    }
  }, [runState]);

  // Switching to another job resets the form; going back and forth inside
  // the screen keeps what was typed.
  const lastWorkflowId = useRef(workflow.id);
  useEffect(() => {
    if (lastWorkflowId.current === workflow.id) return;
    lastWorkflowId.current = workflow.id;
    setValues(initValues(workflow, initialValues));
    setCurrentWorkflow(workflow);
    setFixedJob(false);
    autoFixes.current = 0;
    setRunState('idle');
  }, [workflow, initialValues]);

  const visible = (workflow.steps ?? []).filter((s) => {
    if (!s.showIf) return true;
    return String(values[s.showIf.stepId]) === String(s.showIf.equals);
  });
  const isPrimary = (s: Step) => s.required || (isFileStep(s) && !s.advanced);
  const primarySteps = [...visible.filter((s) => isPrimary(s) && isFileStep(s)), ...visible.filter((s) => isPrimary(s) && !isFileStep(s))];
  const moreSteps = visible.filter((s) => !isPrimary(s));

  const missing = visible.find((s) => s.required && !hasValue(s, values[s.id]));
  const badNumber = visible.find((s) => s.type === 'number' && !rangeView(s) && numberProblem(values[s.id], s));
  const disabledReason = missing
    ? isFileStep(missing)
      ? missing.type === 'directory_input' ? 'Choose a folder to continue' : `Add ${fileNoun(missing.accept)} to continue`
      : `Fill in “${jobTitle(missing.label)}” to continue`
    : badNumber ? `Check “${jobTitle(badNumber.label)}” to continue` : null;

  const title = jobTitle(workflow.name);

  // "Tested on a sample file" when setup's sample run passed for this job.
  const [tested, setTested] = useState(false);
  useEffect(() => {
    let live = true;
    setTested(false);
    void window.electronAPI.projects.get({ projectId }).then((res) => {
      const passed = res.meta?.verification?.checks.some((c) => c.id === `smoke:${workflow.id}` && c.status === 'passed');
      if (live) setTested(!!passed);
    }).catch(() => undefined);
    return () => { live = false; };
  }, [projectId, workflow.id]);

  function stopTimer() {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
  }
  function detach() {
    cleanupLogRef.current?.();
    cleanupCompleteRef.current?.();
    cleanupLogRef.current = null;
    cleanupCompleteRef.current = null;
    isRunningRef.current = false;
    if (stopTimeoutRef.current) clearTimeout(stopTimeoutRef.current);
    stopTimeoutRef.current = null;
    setStopping(false);
  }

  async function handleRun(wf = currentWorkflow) {
    if (isRunningRef.current) return;
    isRunningRef.current = true;
    stoppedRef.current = false;
    setRunState('running');
    setRunError('');
    setFixMsg('');
    setFixStatus('idle');
    setAiReady(true);
    setRepairFailed('');
    setStopNotice('');
    setLogs([]);
    setElapsed(0);
    // errorOutputRef accumulates across retries for better autofix context

    const startTime = Date.now();
    timerRef.current = setInterval(() => setElapsed(Math.floor((Date.now() - startTime) / 1000)), 500);
    const logsCollected: ExecLogEvent[] = [];
    let runId: string | null = null;
    let outputDir = '';

    // Events can arrive before schemaRun resolves with the run id (a very fast
    // failure); keep them and replay once the id is known.
    const earlyLogs: ExecLogEvent[] = [];
    const earlyComplete: ExecCompleteEvent[] = [];

    const handleLog = (event: ExecLogEvent) => {
      logsCollected.push(event);
      setLogs((prev) => [...prev, event]);
      if (event.stream === 'stderr' || event.stream === 'system') errorOutputRef.current += event.line + '\n';
    };
    const handleComplete = (event: ExecCompleteEvent) => {
      stopTimer();
      detach();
      setRepairMsg('');
      if (event.exitCode === 0) {
        keepFixedJob(wf);
        onResult(event.outputFiles, logsCollected, values, outputDir);
      } else if (stoppedRef.current) {
        setRunState('idle'); // the person's own Stop is not an error
      } else {
        setRunState('error');
        setRunError(event.error ?? 'The job stopped before it finished.');
      }
    };

    cleanupLogRef.current = window.electronAPI.on.log((event) => {
      if (runId === null) { earlyLogs.push(event); return; }
      if (event.runId === runId) handleLog(event);
    });
    cleanupCompleteRef.current = window.electronAPI.on.complete((event: ExecCompleteEvent) => {
      if (runId === null) { earlyComplete.push(event); return; }
      if (event.runId === runId) handleComplete(event);
    });

    try {
      outputDir = await window.electronAPI.app.getDesktopPath();
      const res = await window.electronAPI.exec.schemaRun({
        workflow: wf,
        dockerImage: schema.dockerImage,
        dockerfilePath: schema.dockerfilePath,
        inputs: values,
        outputDir,
        projectId,
      });
      if (!res.ok || !res.runId) {
        stopTimer();
        detach();
        setRepairMsg('');
        if (res.canceled) { setRunState('idle'); return; }
        setRunState('error');
        setRunError(res.error ?? 'The job could not start.');
        return;
      }
      runId = res.runId;
      for (const e of earlyLogs) if (e.runId === runId) handleLog(e);
      const done = earlyComplete.find((e) => e.runId === runId);
      if (done) handleComplete(done);
    } catch (err) {
      stopTimer();
      detach();
      setRunState('error');
      setRunError(err instanceof Error ? err.message : String(err));
    }
  }

  /** A fix that worked sticks: the main process re-validates and saves it for next time. */
  function keepFixedJob(wf: Workflow) {
    if (JSON.stringify(wf.execute) === JSON.stringify(workflow.execute)) return;
    void window.electronAPI.schema
      .saveFixedJob({ projectId, workflowId: wf.id, execute: wf.execute })
      .catch(() => undefined);
  }

  /** Ask the AI for a fix. The fixed job is only shown; the person runs it with "Try again". */
  async function findFix(manual: boolean) {
    setFixStatus('thinking');
    setFixMsg('');
    try {
      const cfg = await window.electronAPI.config.get();
      const ready = cfg.hasApiKey || !!cfg.config.mockMode;
      setAiReady(ready);
      if (!ready) {
        setFixStatus('idle');
        if (manual) onNeedKey();
        return;
      }
      const res = await window.electronAPI.exec.autofix({
        workflow: currentWorkflow,
        failedCommand: buildCommand(currentWorkflow, values),
        errorOutput: errorOutputRef.current,
        inputValues: values,
      });
      if (!res.ok || !res.execute) {
        if (KEY_ERROR.test(res.error ?? '')) { setAiReady(false); setFixStatus('idle'); if (manual) onNeedKey(); return; }
        setFixStatus('done');
        setFixMsg("CLUI couldn't find a fix this time.");
        return;
      }
      setCurrentWorkflow(applyFix(currentWorkflow, res.execute));
      setFixedJob(true);
      setFixStatus('done');
      setFixMsg('CLUI changed how this runs. Try again.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (KEY_ERROR.test(msg)) { setAiReady(false); setFixStatus('idle'); if (manual) onNeedKey(); return; }
      setFixStatus('done');
      setFixMsg("CLUI couldn't find a fix this time.");
    }
  }

  // A failed run (not the person's own Stop) starts a fix on its own when AI is connected.
  useEffect(() => {
    if (runState !== 'error' || fixStatus !== 'idle' || !aiReady || repairFailed || autoFixes.current >= MAX_AUTO_FIXES) return;
    autoFixes.current += 1;
    void findFix(false);
    // findFix reads the current form state on purpose; it runs once per failure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runState, fixStatus, aiReady, repairFailed]);

  function backToForm() {
    setRunState('idle');
    setRunError('');
    setFixMsg('');
    setStopNotice('');
    errorOutputRef.current = '';
  }

  function stop() {
    if (stopping) return;
    stoppedRef.current = true;
    setStopping(true);
    void window.electronAPI.exec.cancel().catch(() => undefined);
    stopTimeoutRef.current = setTimeout(() => {
      // No confirmation: give the form back rather than leave the screen stuck.
      stopTimer();
      detach();
      setRunState('idle');
      setStopNotice("CLUI couldn't confirm it stopped.");
    }, STOP_CONFIRM_MS);
  }

  if (runState === 'running') {
    return (
      <div className="ui-page ui-page--narrow">
        <RunningPanel title={title} status={repairMsg} logs={logs} elapsed={elapsed} stopping={stopping} onStop={stop} />
      </div>
    );
  }

  const failed = runState === 'error';

  return (
    <div className="ui-page ui-page--narrow" ref={formRef}>
      <BackButton onClick={onBack} />

      <header className="gf-head">
        <h1 className="ui-h1">{title}</h1>
        {workflow.description && <p className="ui-lead">{workflow.description}</p>}
        <div className="gf-uses">Uses {schema.projectName}{tested ? ' · Tested on a sample file' : ''}</div>
      </header>

      {stopNotice && <Notice>{stopNotice}</Notice>}

      {contextHint && (
        <Notice>
          <strong>{contextHint.title}</strong>
          <div className="ui-muted">{contextHint.description}</div>
        </Notice>
      )}

      <form
        noValidate
        className="gf-form"
        onSubmit={(e) => { e.preventDefault(); if (!disabledReason && !failed) void handleRun(); }}
      >
        {primarySteps.map((s) => (
          <StepField key={s.id} step={s} value={values[s.id]} onChange={(v) => setValues((p) => ({ ...p, [s.id]: v }))} />
        ))}

        {moreSteps.length > 0 && (
          <Disclosure label="More options">
            <div className="gf-more">
              {moreSteps.map((s) => (
                <StepField key={s.id} step={s} value={values[s.id]} onChange={(v) => setValues((p) => ({ ...p, [s.id]: v }))} />
              ))}
            </div>
          </Disclosure>
        )}

        <div className="gf-actions">
          {failed && (
            <>
              <div ref={errorRef} tabIndex={-1} className="gf-error">
                <Notice tone="danger">
                  <div>{repairFailed || `Couldn't finish “${title}”. Your choices are still here, so you can try again.`}</div>
                </Notice>
              </div>
              <LogDetails logs={logs} extra={runError} />
            </>
          )}

          {failed ? (
            <div className="gf-btn-row">
              <Button variant="primary" size="lg" disabled={fixStatus === 'thinking'} onClick={() => { backToForm(); void handleRun(); }}>Try again</Button>
              {!repairFailed && fixStatus === 'idle' && !aiReady && (
                <Button variant="secondary" size="lg" icon="sparkle" onClick={onNeedKey}>Connect AI to fix it</Button>
              )}
              {!repairFailed && fixStatus === 'done' && !fixedJob && (
                <Button variant="secondary" size="lg" icon="sparkle" onClick={() => { setFixStatus('idle'); void findFix(true); }}>Look for a fix again</Button>
              )}
            </div>
          ) : (
            <div className="gf-primary-row">
              <Button type="submit" variant="primary" size="lg" disabled={!!disabledReason}>{title}</Button>
              {disabledReason && <span className="gf-reason" role="status">{disabledReason}</span>}
            </div>
          )}
          {failed && fixStatus === 'thinking' && <div className="gf-reason" role="status">CLUI is looking for a fix…</div>}
          {failed && fixStatus === 'done' && fixMsg && <div className="gf-reason" role="status">{fixMsg}</div>}
          {!failed && (
            <RunDetails
              workflow={currentWorkflow}
              values={values}
              dockerImage={schema.dockerImage}
              dockerfilePath={schema.dockerfilePath}
              projectId={projectId}
              ready={!disabledReason}
            />
          )}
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
