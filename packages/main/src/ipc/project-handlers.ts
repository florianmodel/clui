import {
  IPCChannel,
  type ProjectInstallRequest,
  type ProjectInstallResponse,
  type ProjectInstallCancelRequest,
  type ProjectInstallCancelResponse,
  type ProjectListResponse,
  type ProjectGetRequest,
  type ProjectGetResponse,
  type ProjectRemoveRequest,
  type ProjectGenerateUiRequest,
  type ProjectGenerateUiResponse,
  type ProjectImproveRequest,
  type ProjectImproveResponse,
  type ProjectGetHistoryRequest,
  type ProjectGetHistoryResponse,
  type ProjectCheckUpdateRequest,
  type ProjectCheckUpdateResponse,
  type ProjectApplyUpdateRequest,
  type ProjectApplyUpdateResponse,
  type InstallProgressEvent,
} from '@gui-bridge/shared';

import { shell } from 'electron';
import { Analyzer } from '../analyzer/index.js';
import { configManager } from '../config/ConfigManager.js';
import { hasLLMKey } from '../config/llm-config.js';
import { errorLogger } from '../ErrorLogger.js';
import { docker, historyStore, makeLLMClient, notify, type IpcContext } from './context.js';
import { sendToWindow } from './security.js';

/** Installed projects: install, list, remove, improve, update and run history. */
export function registerProjectHandlers(ctx: IpcContext, detachWebView: (projectId: string) => boolean): void {
  const { ipcMain, getWindow, scriptsDir, metrics, projectManager } = ctx;

  // ── project:install ────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.PROJECT_INSTALL,
    async (event, req: ProjectInstallRequest): Promise<ProjectInstallResponse> => {
      const win = getWindow();

      const sendProgress = (event: InstallProgressEvent) => {
        sendToWindow(win, IPCChannel.PROJECT_INSTALL_PROGRESS, event);
      };

      try {
        const config = configManager.getConfig();
        const llmClient = makeLLMClient(config);

        const meta = await projectManager.install(
          req.owner,
          req.repo,
          req.searchResult,
          llmClient,
          sendProgress,
          {
            intent: typeof req.intent === 'string' ? req.intent : undefined,
            // Sample runs are sealed (no network, temp folders only), so setup
            // tries them without asking; see ProjectManager confirmIfSandboxed.
          },
        );

        void metrics.record(meta.status === 'ready' ? 'install.ready' : meta.status === 'no-schema' ? 'install.noSchema' : 'install.failed');
        notify(
          `${req.owner}/${req.repo} ${meta.status !== 'ready' ? 'needs attention' : 'ready'}`,
          meta.status !== 'ready' ? (meta.error ?? meta.supportReason ?? 'Compatibility checks failed.') : `Installed as ${meta.supportTier ?? 'experimental'}.`,
        );
        return { ok: true, meta };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg === 'Installation canceled.' || msg === 'Installation canceled — repository scripts were not approved.') {
          void metrics.record('install.canceled');
          return { ok: false, error: msg };
        }
        void metrics.record('install.failed');
        notify(`${req.owner}/${req.repo} install failed`, 'Open CLUI for details and retry options.');
        errorLogger.logInstallError({ owner: req.owner, repo: req.repo, error: msg });
        return { ok: false, error: msg };
      }
    },
  );

  ipcMain.handle(
    IPCChannel.PROJECT_INSTALL_CANCEL,
    (event, req: ProjectInstallCancelRequest): ProjectInstallCancelResponse => {
      try {
        return { ok: true, canceled: projectManager.cancelInstallation(req.projectId) };
      } catch (err: unknown) {
        return { ok: false, canceled: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  );

  // ── project:list ───────────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.PROJECT_LIST, (): ProjectListResponse => {
    return { projects: projectManager.listInstalled() };
  });

  // ── project:get ────────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.PROJECT_GET,
    (_event, req: ProjectGetRequest): ProjectGetResponse => {
      const meta = projectManager.getMeta(req.projectId);
      if (!meta) return { ok: false, error: `Project "${req.projectId}" not found` };

      const schema = projectManager.getSchema(req.projectId);
      return { ok: true, meta, schema: schema ?? undefined };
    },
  );

  ipcMain.handle(IPCChannel.PROJECT_ROLLBACK, async (event, req: ProjectGetRequest): Promise<ProjectInstallResponse> => {
    try {
      return { ok: true, meta: await projectManager.rollback(req.projectId) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Could not restore the previous installation.' };
    }
  });

  // ── project:remove ─────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.PROJECT_REMOVE,
    async (_event, req: ProjectRemoveRequest): Promise<{ ok: boolean; error?: string }> => {
      try {
        detachWebView(req.projectId);
        await projectManager.uninstall(req.projectId);
        return { ok: true };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── project:openFolder ─────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.PROJECT_OPEN_FOLDER, (_event, projectId: string): void => {
    const folderPath = projectManager.openFolder(projectId);
    if (folderPath) shell.openPath(folderPath);
  });

  // ── project:improve ────────────────────────────────────────────────────
  // Refines an installed project's schema with user feedback via the LLM.
  ipcMain.handle(
    IPCChannel.PROJECT_IMPROVE,
    async (event, req: ProjectImproveRequest): Promise<ProjectImproveResponse> => {
      const config = configManager.getConfig();

      if (!hasLLMKey(config) && !config.mockMode) {
        return { ok: false, error: 'No API key configured. Add one in Settings.' };
      }

      try {
        const meta = projectManager.getMeta(req.projectId);
        const original = projectManager.getSchema(req.projectId);
        if (!meta || !original) return { ok: false, error: 'This tool has no saved setup.' };
        const llmClient = makeLLMClient(config);
        const analyzer = new Analyzer(docker, scriptsDir);
        const refined = await analyzer.refineSchema(
          meta.repoDir,
          meta.dockerImage,
          original,
          llmClient,
          () => {},
          req.feedback,
          meta.analyzerCommand,
        );

        const schema = await projectManager.saveEditedSchema(meta, original, refined);
        return { ok: true, schema };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── project:generateUi ─────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.PROJECT_GENERATE_UI,
    async (_event, req: ProjectGenerateUiRequest): Promise<ProjectGenerateUiResponse> => {
      const win = getWindow();
      const config = configManager.getConfig();

      if (!hasLLMKey(config) && !config.mockMode) {
        return { ok: false, error: 'No API key configured.' };
      }

      const sendProgress = (event: InstallProgressEvent) => {
        sendToWindow(win, IPCChannel.PROJECT_INSTALL_PROGRESS, event);
      };

      try {
        const llmClient = makeLLMClient(config);
        const schema = await projectManager.generateSchema(req.projectId, llmClient, sendProgress);
        return { ok: true, schema };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── project:getHistory ─────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.PROJECT_GET_HISTORY,
    (_event, req: ProjectGetHistoryRequest): ProjectGetHistoryResponse => {
      const records = historyStore.list(req.projectId);
      return { ok: true, records };
    },
  );

  // ── project:clearHistory ───────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.PROJECT_CLEAR_HISTORY,
    (_event, projectId: string): void => {
      historyStore.clear(projectId);
    },
  );

  // ── project:checkUpdate ────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.PROJECT_CHECK_UPDATE,
    async (_event, req: ProjectCheckUpdateRequest): Promise<ProjectCheckUpdateResponse> => {
      try {
        const result = await projectManager.checkForUpdates(req.projectId);
        return { ok: true, ...result };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── project:applyUpdate ────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.PROJECT_APPLY_UPDATE,
    async (_event, req: ProjectApplyUpdateRequest): Promise<ProjectApplyUpdateResponse> => {
      const win = getWindow();
      const config = configManager.getConfig();

      if (!hasLLMKey(config) && !config.mockMode) {
        return { ok: false, error: 'No API key configured. Add one in Settings.' };
      }

      const sendProgress = (event: InstallProgressEvent) => {
        sendToWindow(win, IPCChannel.PROJECT_INSTALL_PROGRESS, event);
      };

      try {
        const llmClient = makeLLMClient(config);
        const schema = await projectManager.applyUpdate(req.projectId, llmClient, sendProgress);
        return { ok: true, schema };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );
}
