import {
  IPCChannel,
  type ExecRunRequest,
  type ExecRunResponse,
  type ExecCompleteEvent,
  type ExecAutofixRequest,
  type ExecAutofixResponse,
} from '@gui-bridge/shared';

import type { LLMClient } from '../analyzer/LLMClient.js';
import type { OpenAIClient } from '../analyzer/OpenAIClient.js';
import { repairWorkflow } from '../analyzer/WorkflowRepair.js';
import { configManager } from '../config/ConfigManager.js';
import { hasLLMKey } from '../config/llm-config.js';
import { errorLogger } from '../ErrorLogger.js';
import { rejectLegacyLowLevelExecution } from './security.js';
import { historyStore, makeLLMClient, type IpcContext } from './context.js';

/** Cancelling a run, saving or discarding its results, and repairing a failed job. */
export function registerRunControlHandlers(ctx: IpcContext): void {
  const { ipcMain, metrics, state, saves, claimRun } = ctx;

  // ── exec:run ───────────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.EXEC_RUN,
    async (_event, _req: ExecRunRequest): Promise<ExecRunResponse> => {
      rejectLegacyLowLevelExecution();
    },
  );

  // ── exec:cancel ────────────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.EXEC_CANCEL, async (_event): Promise<void> => {
    state.activeRun?.cancel();
  });

  ipcMain.handle(IPCChannel.EXEC_DISCARD_SAVE, async (event, runId: string) => {
    const pending = saves.get(event.senderFrame!);
    if (typeof runId === 'string' && pending?.has(runId)) {
      await pending.discard(runId);
      void metrics.record('save.discard');
    }
  });

  ipcMain.handle(IPCChannel.EXEC_RETRY_SAVE, async (event, req: import('@gui-bridge/shared').RetrySaveRequest): Promise<ExecCompleteEvent> => {
    if (!req || typeof req.runId !== 'string' || typeof req.outputDir !== 'string') {
      return { runId: '', exitCode: -1, outputFiles: [], error: 'Invalid save request.' };
    }
    if (state.activeRun || state.activeFolderRunner) {
      return { runId: req.runId, exitCode: -1, outputFiles: [], recoverable: true, error: 'Wait for the current job to finish.' };
    }
    const { run, pending, finish } = claimRun(event, req.runId);
    try {
      const projectId = pending.projectId(req.runId);
      const hadResults = pending.has(req.runId);
      const saved = await pending.retry(req, run);
      if (hadResults) void metrics.record(saved.exitCode === 0 ? 'save.retrySuccess' : 'save.retryFailed');
      if (projectId && saved.exitCode === 0) {
        try { historyStore.markSaved(projectId, saved.runId, saved.outputFiles); } catch { /* Saving already succeeded. */ }
      }
      return saved;
    } finally { finish(); }
  });

  // ── exec:autofix ───────────────────────────────────────────────────────
  // Two-turn: (1) diagnose the error class, (2) fix the command with diagnosis context.
  ipcMain.handle(
    IPCChannel.EXEC_AUTOFIX,
    async (event, req: ExecAutofixRequest): Promise<ExecAutofixResponse> => {
      const config = configManager.getConfig();

      if (req.manual !== true && config.autoRepair !== true) {
        return { ok: false, error: 'Automatic AI repair is turned off in Settings.' };
      }

      if (config.mockMode || !hasLLMKey(config)) {
        return { ok: false, error: 'Auto-fix requires an API key. Add one in Settings.' };
      }

      try {
        const llm = makeLLMClient(config) as LLMClient | OpenAIClient;
        const result = await repairWorkflow(llm, {
          workflow: req.workflow,
          errorOutput: req.errorOutput,
        });
        if (!result.ok || !result.execute) {
          errorLogger.logAutofix({ ok: false });
          return { ok: false, error: result.error ?? 'Auto-fix failed.' };
        }

        errorLogger.logAutofix({
          workflowId: req.workflow.id,
          ok: true,
          errorClass: result.diagnosis?.errorClass,
          shortReason: result.diagnosis?.shortReason,
          explanation: result.explanation,
        });

        return {
          ok: true,
          execute: result.execute,
          explanation: result.explanation,
          diagnosis: result.diagnosis,
        };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        errorLogger.logAutofix({ workflowId: req.workflow.id, ok: false, error: msg });
        return { ok: false, error: msg };
      }
    },
  );
}
