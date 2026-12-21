import {
  IPCChannel,
  type FolderScanRequest,
  type FolderScanResponse,
  type FolderListRecentsResponse,
  type FolderRunRequest,
  type FolderRunResponse,
  type FolderRunLogEvent,
  type FolderRunCompleteEvent,
  type FolderRunUrlEvent,
} from '@gui-bridge/shared';

import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { FolderActionRunner, FolderContextService } from '../finder/index.js';
import { showConsentSheet } from './ConsentSheet.js';
import { assertMainFrameSender, displayJobName, sendToWindow } from './security.js';
import { recentFoldersStore, resolveAppPath, type IpcContext } from './context.js';

/** Folder mode: scanning a folder and running its tasks. */
export function registerFolderHandlers(ctx: IpcContext): void {
  const { ipcMain, getWindow, projectManager, state } = ctx;

  const folderContextService = new FolderContextService({
    recentStore: recentFoldersStore,
    listInstalledProjects: () => projectManager.listInstalled(),
  });

  // Folder tasks the person allowed, until CLUI quits: folder, command and the project's own script.
  const allowedFolderTasks = new Set<string>();

  // ── folder:scan ───────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.FOLDER_SCAN,
    (_event, req: FolderScanRequest): FolderScanResponse => {
      try {
        const folderPath = resolveAppPath(req.folderPath);
        const context = folderContextService.scan(folderPath);
        return { ok: true, context };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── folder:listRecents ────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.FOLDER_LIST_RECENTS,
    (): FolderListRecentsResponse => {
      return { recents: folderContextService.listRecents() };
    },
  );

  // ── folder:run ────────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.FOLDER_RUN,
    async (event, req: FolderRunRequest): Promise<FolderRunResponse> => {
      const win = getWindow();

      if (state.activeRun || state.activeFolderRunner) {
        const activeId = state.activeRun?.id ?? state.activeFolderRunId;
        return {
          ok: false,
          error: `Another run is already in progress${activeId ? ` (${activeId})` : ''}.`,
        };
      }

      try {
        const folderPath = resolveAppPath(req.folderPath);
        const action = folderContextService.findAction(folderPath, req.actionId);
        if (!action) {
          return { ok: false, error: 'That action is no longer available for this folder.' };
        }
        if (action.type !== 'run' || !action.commandPreview) {
          return { ok: false, error: 'This action cannot be run directly.' };
        }

        // The project's own code runs here, outside the sandbox (installing and
        // starting a project needs the internet and the folder itself), so the
        // main process asks. The answer holds for this exact task until quit.
        const task = folderContextService.describeTask(folderPath, action);
        const taskKey = JSON.stringify([fs.realpathSync(folderPath), action.commandPreview, task]);
        if (!allowedFolderTasks.has(taskKey)) {
          if (!win) return { ok: false, error: 'The task could not be confirmed.' };
          const { response } = await showConsentSheet(win, {
            title: `${action.label}?`,
            message: `This runs code from “${displayJobName(path.basename(folderPath))}” directly on your computer. That code can reach your files and the internet, so only continue if you trust this folder.`,
            detail: `It will run with your user permissions, without a sandbox:\n\n${action.commandPreview}${task ? `\n${task}` : ''}\n\nFolder: ${folderPath}`,
            buttons: ['Continue', 'Cancel'],
            cancelId: 1,
            warning: true,
          });
          assertMainFrameSender(event, getWindow());
          if (response !== 0) return { ok: false, canceled: true };
          if (state.activeRun || state.activeFolderRunner) return { ok: false, error: 'Another run is already in progress.' };
          // The folder may have changed while the question was open.
          if (folderContextService.describeTask(folderPath, action) !== task) {
            return { ok: false, error: 'This folder changed. Please try again.' };
          }
          allowedFolderTasks.add(taskKey);
        }

        const runId = randomUUID();
        const runner = new FolderActionRunner();
        state.activeFolderRunner = runner;
        state.activeFolderRunId = runId;

        const sendLog = (stream: FolderRunLogEvent['stream'], line: string) => {
          const event: FolderRunLogEvent = {
            runId,
            stream,
            line,
            timestamp: Date.now(),
          };
          sendToWindow(win, IPCChannel.FOLDER_RUN_LOG, event);
        };

        runner.run(action.commandPreview, folderPath, {
          onLog: sendLog,
          onUrl: (url) => {
            const event: FolderRunUrlEvent = {
              runId,
              url,
              timestamp: Date.now(),
            };
            sendToWindow(win, IPCChannel.FOLDER_RUN_URL, event);
          },
          onComplete: (result) => {
            const event: FolderRunCompleteEvent = {
              runId,
              exitCode: result.exitCode,
              error: result.error,
              canceled: result.canceled,
            };
            state.activeFolderRunner = null;
            state.activeFolderRunId = null;
            sendToWindow(win, IPCChannel.FOLDER_RUN_COMPLETE, event);
          },
        });

        return { ok: true, runId, action };
      } catch (err: unknown) {
        state.activeFolderRunner = null;
        state.activeFolderRunId = null;
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── folder:cancel ─────────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.FOLDER_CANCEL, async (_event): Promise<void> => {
    if (!state.activeFolderRunner) return;
    await state.activeFolderRunner.cancel();
  });
}
