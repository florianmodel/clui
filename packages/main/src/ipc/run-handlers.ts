import { isDeepStrictEqual } from 'node:util';

import {
  IPCChannel,
  type ExecRunResponse,
  type ExecCompleteEvent,
  type ExecSchemaRunRequest,
  type ExecPreviewResponse,
  type RunRecord,
  type Workflow,
  workflowNeedsNetwork, compileExecution,
} from '@gui-bridge/shared';

import { buildCommand, describeExecution, DockerExecutor } from '../executor/index.js';
import { errorLogger } from '../ErrorLogger.js';
import { sandboxAvailable } from '../executor/sandbox-profile.js';
import { RUN_IDLE_TIMEOUT_MS } from '../executor/run-files.js';
import { writableDestination } from './RunSession.js';
import { showConsentSheet } from './ConsentSheet.js';
import { assertMainFrameSender, confirmExecutionConsent, isBuiltInJob, runNeedsConsent, summarizeRunPaths } from './security.js';
import { docker, executorRouter, schemaValidator, historyStore, cloneJson, resolveBuildPath, notify, type IpcContext } from './context.js';

/** Previewing and running a job. */
export function registerRunHandlers(ctx: IpcContext): void {
  const { ipcMain, getWindow, metrics, projectManager, state, claimRun, toolDoctor } = ctx;

  /**
   * Whether this run may use the internet: only when the saved copy of the job
   * allows it (see workflowNeedsNetwork) and the run's command is exactly the
   * saved one. A command the renderer changed, even under a saved job's id,
   * runs offline until it is saved through the checked fix path.
   */
  const savedJobNeedsNetwork = (projectId: string | undefined, workflow: Workflow): boolean => {
    if (!projectId) return false;
    try {
      const stored = projectManager.getSchema(projectId)?.workflows.find((w) => w.id === workflow.id);
      if (!stored || JSON.stringify(stored.execute) !== JSON.stringify(workflow.execute)) return false;
      return workflowNeedsNetwork(stored);
    } catch {
      return false;
    }
  };

  const needsConsent = (workflow: Workflow, executorName: string): boolean => runNeedsConsent({
    dangerous: schemaValidator.findDangerousWorkflowIds({ workflows: [workflow] }).includes(workflow.id),
    executorName, sandboxed: sandboxAvailable(), builtIn: isBuiltInJob(workflow),
  });
  const executorFor = async (projectId: string | undefined, dockerImage: string) => {
    const setup = projectId ? projectManager.getMeta(projectId) : null;
    return { setup, executor: setup ? await executorRouter.forProject(setup) : new DockerExecutor(docker, dockerImage) };
  };

  // ── exec:schema-run ────────────────────────────────────────────────────
  // High-level execution: receives workflow + inputs, builds command,
  // routes to the right executor (Docker or Native), streams logs.
  // ── exec:preview ───────────────────────────────────────────────────────
  // What a run would do, resolved by main exactly as EXEC_SCHEMA_RUN resolves
  // it: shown under the job's button as "Details" before the person clicks.
  ipcMain.handle(
    IPCChannel.EXEC_PREVIEW,
    async (event, req: ExecSchemaRunRequest): Promise<ExecPreviewResponse> => {
      try {
        schemaValidator.validate(cloneJson({
          projectId: req.projectId ?? 'adhoc', projectName: req.workflow.name, description: '',
          version: '1.0.0', dockerImage: req.dockerImage ?? '', workflows: [req.workflow],
        }));
        const resolved = compileExecution(req.workflow, req.inputs);
        const reads = resolved.inputBindings.flatMap((binding) => binding.sourcePaths);
        const writes = req.outputDir ? [req.outputDir] : [];
        return {
          ok: true,
          command: resolved.preview || describeExecution(req.workflow),
          reads,
          writes,
          summary: summarizeRunPaths(reads, writes) ?? undefined,
          needsConfirm: needsConsent(req.workflow, (await executorFor(req.projectId, req.dockerImage)).executor.name),
          network: savedJobNeedsNetwork(req.projectId, req.workflow),
        };
      } catch (err: unknown) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  );

  ipcMain.handle(
    IPCChannel.EXEC_SCHEMA_RUN,
    async (event, req: ExecSchemaRunRequest): Promise<ExecRunResponse> => {
      if (state.activeRun || state.activeFolderRunner) return { ok: false, error: 'A job is already in progress.' };
      const { run, pending, finish } = claimRun(event);
      const startedAt = Date.now();
      const runId = run.id;
      const sendLog = run.log;
      let launched = false;
      try {
        run.stage('preparing');
        // Execution-boundary validation: the workflow is re-checked here even
        // though persistence endpoints validate, because this is the one channel
        // that actually runs code.
        try {
          schemaValidator.validate(cloneJson({
            projectId: req.projectId ?? 'adhoc',
            projectName: req.workflow.name,
            description: '',
            version: '1.0.0',
            dockerImage: req.dockerImage ?? '',
            workflows: [req.workflow],
          }));
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          return { ok: false, error: `Workflow rejected: ${msg}` };
        }

        let resolvedExecution: ReturnType<typeof compileExecution>;
        let builtCommand: string;
        let selectedPathLines: string[];
        try {
          resolvedExecution = compileExecution(req.workflow, req.inputs);
          builtCommand = resolvedExecution.preview || buildCommand(req.workflow, req.inputs) || describeExecution(req.workflow);
          selectedPathLines = [
            ...resolvedExecution.inputBindings.flatMap((binding) => binding.sourcePaths.map((value) => `  • Read: ${value}`)),
            ...(req.outputDir ? [`  • Write: ${req.outputDir}`] : []),
          ];
          sendLog('system', `Command: ${builtCommand}`);
        } catch (error: unknown) {
          return { ok: false, error: `Workflow could not be resolved: ${error instanceof Error ? error.message : String(error)}` };
        }

        if (req.outputDir !== undefined && !await writableDestination(req.outputDir)) {
          return { ok: false, destinationError: true, error: 'Choose a writable output folder.' };
        }
        run.check();
        // Self-healing: if the tool stopped working (for example a shared library
        // changed under it), put it back with the recipe that installed it, before
        // anything else. The repair never uses a command from the renderer.
        if (req.projectId) {
          const doctorMeta = projectManager.getMeta(req.projectId);
          if (doctorMeta) {
            const toolName = projectManager.getSchema(doctorMeta.projectId)?.projectName || doctorMeta.repo;
            const health = await toolDoctor.ensureHealthy(doctorMeta, toolName, (notice) => {
              run.check();
              event.sender.send(IPCChannel.TOOL_REPAIR_PROGRESS, { projectId: doctorMeta.projectId, ...notice });
            }, run.signal);
            run.check();
            if (!health.ok) return { ok: false, error: health.error };
          }
        }

        // Resolve executor: use project meta if available, otherwise fall back to DockerExecutor
        const { setup, executor } = await executorFor(req.projectId, req.dockerImage);

        run.check();
        sendLog('system', `Executor: ${executor.name}`);

        // Dangerous shell constructs (rm/curl|sh, backticks, etc.) require an
        // explicit per-run confirmation in a native dialog — warnings alone are
        // not a security boundary.
        const dangerousIds = schemaValidator.findDangerousWorkflowIds({ workflows: [req.workflow] });
        // When the renderer's workflow differs from the stored one (for example
        // after an automatic fix), the confirmation says so.
        let workflowChangedFromStored = false;
        if (req.projectId) {
          try {
            const stored = projectManager.getSchema(req.projectId)?.workflows.find((w) => w.id === req.workflow.id);
            if (stored) workflowChangedFromStored = JSON.stringify(stored.execute) !== JSON.stringify(req.workflow.execute);
          } catch { /* stored schema unavailable: skip the comparison */ }
        }
        // Internet access comes from the saved job only. The renderer's copy of
        // the workflow can never switch it on.
        const allowNetwork = savedJobNeedsNetwork(req.projectId, req.workflow);
        // The person's click on the job's own button (with the exact command and
        // paths one click away under its Details, see EXEC_PREVIEW) is the
        // consent for an ordinary run. Workflows that match the powerful-shell
        // heuristic, and model-written ones no sandbox limits, still need a
        // separate main-process confirmation.
        if (needsConsent(req.workflow, executor.name)) {
          const winForDialog = getWindow();
          if (!winForDialog || winForDialog.isDestroyed()) {
            return { ok: false, error: 'Workflow execution could not be confirmed.' };
          }
          try {
            const confirmed = await confirmExecutionConsent(event, getWindow, {
              executorName: executor.name,
              workflowName: req.workflow.name,
              command: builtCommand,
              pathLines: selectedPathLines,
              supportTier: req.projectId ? projectManager.getMeta(req.projectId)?.supportTier : undefined,
              dangerous: dangerousIds.includes(req.workflow.id),
              changed: workflowChangedFromStored,
              unsealed: executor.name === 'Native' && !sandboxAvailable(),
            }, (window, options) => showConsentSheet(window, {
              title: options.title ?? '',
              message: options.message,
              detail: options.detail ?? '',
              buttons: options.buttons ?? ['Continue', 'Cancel'],
              cancelId: options.cancelId ?? 1,
              warning: options.type === 'warning',
            }, run.signal));
            if (!confirmed) {
              return { ok: false, canceled: true, error: 'Run canceled.' };
            }
          } catch (error: unknown) {
            return { ok: false, error: error instanceof Error ? error.message : 'Run could not be confirmed.' };
          }
        }

        run.check();
        const execute = async (): Promise<ExecCompleteEvent> => {
          run.check();
          if (req.projectId && (!isDeepStrictEqual(setup, projectManager.getMeta(req.projectId)) ||
              allowNetwork !== savedJobNeedsNetwork(req.projectId, req.workflow))) {
            throw new Error('The saved setup changed. Reopen the job and try again.');
          }
          if (executor.name === 'Docker' && req.dockerfilePath) {
            const exists = await docker.imageExists(req.dockerImage, run.signal);
            run.check();
            if (!exists) {
              const build = await docker.buildImage(req.dockerImage, resolveBuildPath(req.dockerfilePath), resolveBuildPath('.'), sendLog, run.signal);
              run.check();
              if (!build.ok) throw new Error(build.error ?? 'Could not build the image.');
            }
          }
          run.check();
          const result = await executor.run(resolvedExecution, {
            workflow: req.workflow, inputs: req.inputs,
            inputBindings: resolvedExecution.inputBindings, outputDir: req.outputDir,
            allowNetwork, signal: run.signal, onStage: run.stage, idleTimeoutMs: RUN_IDLE_TIMEOUT_MS,
          }, sendLog);
          pending.retain(runId, result, req.projectId);
          return {
            runId, exitCode: result.exitCode, outputFiles: result.outputFiles, error: result.error,
            canceled: result.canceled, recoverable: !!result.recovery, destinationError: !!result.recovery,
          };
        };

        // Release the slot and flush pending logs before delivering exactly one completion.
        // Notification/history errors must never turn a completed run into a second failure.
        launched = true;
        void metrics.record('run.started');
        void (async () => {
          let complete: ExecCompleteEvent;
          try {
            complete = await (req.projectId ? projectManager.withProjectLease(req.projectId, execute, run.signal) : execute());
          } catch (error) {
            const canceled = run.signal.aborted;
            const message = canceled ? 'Run canceled.' : error instanceof Error ? error.message : 'The job failed.';
            complete = { runId, exitCode: -1, outputFiles: [], canceled, error: message };
            if (!canceled) sendLog('system', message);
          } finally {
            finish();
          }
          try {
            assertMainFrameSender(event, getWindow());
            event.sender.send(IPCChannel.EXEC_COMPLETE, complete);
          } catch { /* The original window has gone. */ }
          const { exitCode, outputFiles, canceled } = complete;
          void metrics.record(complete.recoverable ? 'run.savePending' : canceled ? 'run.canceled'
            : exitCode === 0 ? 'run.succeeded' : 'run.failed');
          if (!canceled && exitCode !== 0) {
            errorLogger.logRunFailure({
              projectId: req.projectId, workflowId: req.workflow.id,
              workflowName: req.workflow.name, exitCode,
            });
          }
          if (!canceled) {
            try {
              if (exitCode === 0) notify(`${req.workflow.name} complete`, `Finished successfully — ${outputFiles.length} output file(s).`);
              else notify(`${req.workflow.name} failed`, complete.recoverable ? 'Open CLUI to save your results.' : 'Open CLUI for details.');
            } catch { /* Notifications may be unavailable. */ }
          }
          if (req.projectId) {
            try {
              historyStore.append(req.projectId, {
                id: runId, workflowId: req.workflow.id, workflowName: req.workflow.name,
                startedAt: new Date(startedAt).toISOString(), durationMs: Date.now() - startedAt,
                success: exitCode === 0, exitCode, outputFiles, inputs: req.inputs as RunRecord['inputs'],
              });
            } catch { /* Results are still available if history storage is full. */ }
          }
        })();
        return { ok: true, runId };
      } catch (error) {
        return run.signal.aborted ? { ok: false, canceled: true }
          : { ok: false, error: error instanceof Error ? error.message : 'Could not start the job.' };
      } finally {
        if (!launched) finish();
      }
    },
  );
}
