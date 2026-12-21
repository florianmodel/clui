import { ReliabilityMetrics } from '../ReliabilityMetrics.js';
import { appLanguage } from '../language.js';
import { PendingSaves, RunSession, writableDestination } from './RunSession.js';
import { ipcMain, BrowserWindow, WebContentsView, shell, dialog, app, clipboard, Notification } from 'electron';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  IPCChannel,
  type ErrorLogGetResponse,
  type FolderScanRequest,
  type FolderScanResponse,
  type FolderListRecentsResponse,
  type FolderRunRequest,
  type FolderRunResponse,
  type FolderRunLogEvent,
  type FolderRunCompleteEvent,
  type FolderRunUrlEvent,
  type DockerBuildRequest,
  type DockerBuildResponse,
  type DockerHealthResponse,
  type ExecRunRequest,
  type ExecRunResponse,
  type ExecCompleteEvent,
  type ExecLogEvent,
  type FilePickRequest,
  type FilePickResponse,
  type FileSavePickRequest,
  type FileSavePickResponse,
  type FileCopyRequest,
  type SchemaLoadRequest,
  type SchemaLoadResponse,
  type ExecSchemaRunRequest,
  type ExecPreviewResponse,
  type AnalyzerRunRequest,
  type AnalyzerRunResponse,
  type SchemaGenerateRequest,
  type SchemaGenerateResponse,
  type ConfigGetResponse,
  type ConfigSetRequest,
  type ValidateKeyRequest,
  type ValidateKeyResponse,
  type AnalysisProgressEvent,
  type ExecAutofixRequest,
  type ExecAutofixResponse,
  type SchemaSaveRequest,
  type SchemaSaveFixedJobRequest,
  type SchemaSaveResponse,
  type GithubSearchRequest,
  type GithubSearchResponse,
  type ProjectInstallRequest,
  type ProjectInstallResponse,
  type ProjectInstallCancelRequest,
  type ProjectInstallCancelResponse,
  type ProjectListResponse,
  type ProjectGetRequest,
  type ProjectGetResponse,
  type ProjectLaunchRequest,
  type ProjectLaunchResponse,
  type ProjectWebAttachRequest,
  type ProjectWebViewResponse,
  type ProjectWebBoundsRequest,
  type ProjectWebDetachRequest,
  type WebViewBounds,
  type ProjectRemoveRequest,
  type ProjectGenerateUiRequest,
  type ProjectGenerateUiResponse,
  type ProjectImproveRequest,
  type ProjectImproveResponse,
  type WorkflowAddRequest,
  type WorkflowAddResponse,
  type GithubRecommendRequest,
  type GithubRecommendResponse,
  type ProjectGetHistoryRequest,
  type ProjectGetHistoryResponse,
  type WorkflowFillRequest,
  type WorkflowFillResponse,
  type ProjectCheckUpdateRequest,
  type ProjectCheckUpdateResponse,
  type ProjectApplyUpdateRequest,
  type ProjectApplyUpdateResponse,
  type FileGetInfoRequest,
  type FileGetInfoResponse,
  type FileInfo,
  type FileType,
  type FileScanRequest,
  type FileScanResponse,
  type FileListRecentsResponse,
  type FileApplyChangesRequest,
  type FileApplyChangesResponse,
  type AppConfirmRequest,
  type AppConfirmResponse,
  type AppNotifyRequest,
  type InstallProgressEvent,
  type Workflow,
  workflowNeedsNetwork, compileExecution, matchCatalogJob,
} from '@gui-bridge/shared';

import { DockerManager } from '../docker/index.js';
import {
  buildCommand,
  describeExecution,
  ExecutorRouter,
  DockerExecutor,
} from '../executor/index.js';
import { Analyzer } from '../analyzer/index.js';
import { LLMClient, MockLLMClient, type ILLMClient } from '../analyzer/LLMClient.js';
import { OpenAIClient } from '../analyzer/OpenAIClient.js';
import type { AppConfig, NativeCapabilities, RunRecord } from '@gui-bridge/shared';
import { SchemaCache } from '../analyzer/SchemaCache.js';
import { configManager } from '../config/ConfigManager.js';
import { NativeInstallManager } from '../native/index.js';
import { getScriptsDir, getProjectsDir, getToolsDir } from '../paths.js';
import { repairWorkflow } from '../analyzer/WorkflowRepair.js';
import { buildAddWorkflowPrompt } from '../analyzer/prompts/add-workflow.js';
import { validateCodexKey } from '../analyzer/CodexResponses.js';
import { planRecommendations } from '../analyzer/ToolPlanner.js';
import { buildFormFillPrompt } from '../analyzer/prompts/fill-form.js';
import { SchemaValidator } from '../analyzer/SchemaValidator.js';
import { GitHubClient } from '../github/GitHubClient.js';
import { ProjectManager } from '../projects/ProjectManager.js';
import { HistoryStore } from '../projects/HistoryStore.js';
import { createToolDoctor } from '../projects/ToolDoctorRuntime.js';
import { applyFixedJob } from '../projects/FixedJob.js';
import {
  FileContextService,
  FolderActionRunner,
  FolderContextService,
  RecentFilesStore,
  RecentFoldersStore,
} from '../finder/index.js';
import { errorLogger } from '../ErrorLogger.js';
import { managedToolStore, nodeToolInstaller, pythonToolInstaller } from '../tools/index.js';
import { setManagedBinDirProvider, setManagedToolRootProvider } from '../runtime/SystemPath.js';
import { hasLLMKey, maskConfigSecrets, sanitizeConfigUpdate } from '../config/llm-config.js';
import { showConsentSheet } from './ConsentSheet.js';
import { assertMainFrameSender, confirmExecutionConsent, isSafeToOpen, rejectLegacyLowLevelExecution, rejectUnmanagedFileCopy, summarizeRunPaths } from './security.js';

/** Instantiate the correct LLM client based on config. Returns MockLLMClient if no key. */
function makeLLMClient(config: AppConfig): ILLMClient {
  if (config.mockMode) return new MockLLMClient();
  if (config.llmProvider === 'openai' && config.openaiApiKey) {
    return OpenAIClient.forPlanning(config.openaiApiKey, appLanguage());
  }
  if (config.llmProvider === 'openrouter' && config.openrouterApiKey) {
    return OpenAIClient.forPlanning(config.openrouterApiKey, appLanguage(), { model: config.openrouterModel });
  }
  if (config.anthropicApiKey) return new LLMClient(config.anthropicApiKey, appLanguage());
  if (config.openaiApiKey) return OpenAIClient.forPlanning(config.openaiApiKey, appLanguage());
  if (config.openrouterApiKey) {
    return OpenAIClient.forPlanning(config.openrouterApiKey, appLanguage(), { model: config.openrouterModel });
  }
  return new MockLLMClient();
}

const docker = new DockerManager();
const executorRouter = new ExecutorRouter(docker);
const schemaCache = new SchemaCache();
const schemaValidator = new SchemaValidator();
const githubClient = new GitHubClient();

const historyStore = new HistoryStore();
const recentFoldersStore = new RecentFoldersStore();
const recentFilesStore = new RecentFilesStore();

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function categorizeFile(ext: string): FileType {
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico'].includes(ext)) return 'image';
  if (['.mp4', '.avi', '.mov', '.mkv', '.webm', '.m4v'].includes(ext)) return 'video';
  if (['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a'].includes(ext)) return 'audio';
  if (['.pdf', '.doc', '.docx', '.txt', '.md', '.rtf'].includes(ext)) return 'document';
  if (['.json', '.csv', '.tsv', '.xml', '.yaml', '.yml'].includes(ext)) return 'data';
  if (['.js', '.ts', '.py', '.rb', '.go', '.rs', '.sh'].includes(ext)) return 'data';
  return 'other';
}

/** Resolve a path that may be relative (from renderer) to an absolute host path. */
function resolveAppPath(p: string): string {
  if (path.isAbsolute(p)) return p;
  // app.getAppPath() returns the project root (where root package.json lives)
  return path.resolve(app.getAppPath(), p);
}

/**
 * Resolve a renderer-supplied build path, confining it to the app root or the
 * installed-projects directory. Prevents a compromised renderer from pointing
 * image builds at arbitrary host files.
 */
function resolveBuildPath(p: string): string {
  const resolved = path.resolve(resolveAppPath(p));
  const roots = [path.resolve(app.getAppPath()), path.resolve(getProjectsDir())];
  for (const root of roots) {
    if (resolved === root || resolved.startsWith(root + path.sep)) return resolved;
  }
  throw new Error('Build paths must live inside the CLUI application or its projects folder.');
}

/**
 * Validate the URL for an embedded web-app view. Only loopback http(s) URLs are
 * accepted — WebAppRuntime always serves on 127.0.0.1, and file:// or remote
 * content must never be loaded into the window.
 */
function assertLoopbackWebAppUrl(value: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Invalid web application URL.');
  }
  const isLoopback =
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]' || parsed.hostname === '::1');
  if (!isLoopback) {
    throw new Error('Embedded applications must be served from this machine (localhost).');
  }
  return parsed;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function validateSchemaWarnings(schema: { projectId: string; projectName: string; description: string; version: string; dockerImage: string; workflows: Workflow[] }): string[] {
  const cloned = cloneJson(schema);
  return schemaValidator.validate(cloned);
}

/** Fire a system notification if the platform supports it. */
function notify(title: string, body: string): void {
  try {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  } catch { /* Notification availability cannot change a successful result. */ }
}

function assertSafeExternalUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Invalid URL.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:' && parsed.protocol !== 'mailto:') {
    throw new Error('Only http, https, and email links can be opened externally.');
  }

  return parsed.toString();
}

export function registerIpcHandlers(getWindow: () => BrowserWindow | null): void {

  const scriptsDir = getScriptsDir();
  const metrics = new ReliabilityMetrics(path.join(app.getPath('userData'), 'reliability.json'));
  // Tools CLUI downloaded itself are searched before any system location.
  setManagedBinDirProvider(() => [...managedToolStore().binDirs(), ...pythonToolInstaller().binDirs(), ...nodeToolInstaller().binDirs()]);
  setManagedToolRootProvider(() => [getToolsDir()]);
  const projectManager = new ProjectManager(docker, scriptsDir, {
    canAutoRepair: () => configManager.getConfig().autoRepair === true,
    confirmWebAppScripts: async ({ repo, scripts }) => {
      const win = getWindow();
      if (!win || win.isDestroyed()) return false;
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        title: 'Run this repository\u2019s setup scripts?',
        message: `${repo} is a local web application.`,
        detail:
          'Installing it will run repository-provided npm scripts on your machine with your user permissions:\n\n' +
          scripts.map((script) => `  \u2022 ${script}`).join('\n') +
          '\n\nOnly continue if you trust this repository.',
        buttons: ['Install and run scripts', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
      });
      return response === 0;
    },
  });
  let activeWebView: { projectId: string; view: WebContentsView; url: string } | null = null;
  const safeWebBounds = (bounds: WebViewBounds): Electron.Rectangle => {
    const win = getWindow();
    const content = win?.getContentBounds() ?? { width: 0, height: 0 };
    const x = Math.max(0, Math.round(bounds.x));
    const y = Math.max(0, Math.round(bounds.y));
    return {
      x,
      y,
      width: Math.max(1, Math.min(Math.round(bounds.width), Math.max(1, content.width - x))),
      height: Math.max(1, Math.min(Math.round(bounds.height), Math.max(1, content.height - y))),
    };
  };

  const detachWebView = (projectId: string, stopServer = true): boolean => {
    if (!activeWebView || activeWebView.projectId !== projectId) return false;
    const win = getWindow();
    try { win?.contentView.removeChildView(activeWebView.view); } catch { /* already detached */ }
    if (!activeWebView.view.webContents.isDestroyed()) activeWebView.view.webContents.close();
    activeWebView = null;
    if (stopServer) projectManager.stopWebApp(projectId);
    return true;
  };
  app.once('before-quit', () => projectManager.stopAllWebApps());
  const folderContextService = new FolderContextService({
    recentStore: recentFoldersStore,
    listInstalledProjects: () => projectManager.listInstalled(),
  });
  const fileContextService = new FileContextService({
    recentStore: recentFilesStore,
    listInstalledProjects: () => projectManager.listInstalled(),
  });

  let activeRun: RunSession | undefined;
  const saves = new WeakMap<Electron.WebFrameMain, PendingSaves>();
  function claimRun(event: Electron.IpcMainInvokeEvent, id?: string) {
    const frame = event.senderFrame!;
    const pending = saves.get(frame) ?? new PendingSaves();
    if (!saves.has(frame)) {
      saves.set(frame, pending);
      const navigation = (details: Electron.WebContentsDidStartNavigationEventParams) => {
        if (details.isMainFrame && !details.isSameDocument) dispose();
      };
      const dispose = () => {
        saves.delete(frame);
        event.sender.removeListener('destroyed', dispose);
        event.sender.removeListener('render-process-gone', dispose);
        event.sender.removeListener('did-start-navigation', navigation);
        void pending.dispose();
      };
      event.sender.once('destroyed', dispose);
      event.sender.once('render-process-gone', dispose);
      event.sender.on('did-start-navigation', navigation);
    }
    const run = new RunSession(
      () => assertMainFrameSender(event, getWindow()),
      (batch) => event.sender.send(IPCChannel.EXEC_LOG, batch), id,
    );
    activeRun = run;
    event.sender.once('destroyed', run.cancel);
    event.sender.once('render-process-gone', run.cancel);
    event.sender.on('did-start-navigation', onNavigation);
    function onNavigation(details: Electron.WebContentsDidStartNavigationEventParams) {
      if (details.isMainFrame && !details.isSameDocument) run.cancel();
    }
    const finish = () => {
      event.sender.removeListener('destroyed', run.cancel);
      event.sender.removeListener('render-process-gone', run.cancel);
      event.sender.removeListener('did-start-navigation', onNavigation);
      run.finish();
      if (activeRun === run) activeRun = undefined;
    };
    return { run, pending, finish };
  }
  app.once('before-quit', () => activeRun?.cancel());
  const toolDoctor = createToolDoctor({
    nativeInstall: new NativeInstallManager(),
    managedTools: managedToolStore(),
    pythonTools: pythonToolInstaller(),
    nodeTools: nodeToolInstaller(),
  });
  let activeFolderRunner: FolderActionRunner | null = null;
  let activeFolderRunId: string | null = null;

  // ── app:getPath ────────────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.APP_GET_PATH, (_event, name: string): string => {
    return app.getPath(name as Parameters<typeof app.getPath>[0]);
  });

  // ── docker:health ──────────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.DOCKER_HEALTH, async (): Promise<DockerHealthResponse> => {
    return docker.checkHealth();
  });

  // ── native:checkCapabilities ────────────────────────────────────────────
  ipcMain.handle(IPCChannel.NATIVE_CHECK_CAPABILITIES, async (): Promise<NativeCapabilities> => {
    const nativeMgr = new NativeInstallManager();
    return { ...(await nativeMgr.detectCapabilities()), hasManagedTools: managedToolStore().isSupportedPlatform() };
  });

  // ── docker:build ───────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.DOCKER_BUILD,
    async (event, req: DockerBuildRequest): Promise<DockerBuildResponse> => {
      assertMainFrameSender(event, getWindow());
      const runId = `build:${req.tag}`;
      // Check if image already exists — skip build if so
      const exists = await docker.imageExists(req.tag);
      assertMainFrameSender(event, getWindow());
      if (exists) {
        const win = getWindow();
        const event: ExecLogEvent = {
          runId,
          stream: 'system',
          line: `Image "${req.tag}" already exists — skipping build.`,
          timestamp: Date.now(),
        };
        win?.webContents.send(IPCChannel.EXEC_LOG, event);
        return { ok: true, imageId: req.tag };
      }

      const win = getWindow();
      const dockerfilePath = resolveBuildPath(req.dockerfilePath);
      const contextPath = resolveBuildPath(req.contextPath);

      const result = await docker.buildImage(
        req.tag,
        dockerfilePath,
        contextPath,
        (stream, line) => {
          const event: ExecLogEvent = { runId, stream, line, timestamp: Date.now() };
          win?.webContents.send(IPCChannel.EXEC_LOG, event);
        },
      );
      return result.ok
        ? { ok: true, imageId: req.tag }
        : { ok: false, error: result.error };
    },
  );

  // ── exec:run ───────────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.EXEC_RUN,
    async (event, _req: ExecRunRequest): Promise<ExecRunResponse> => {
      assertMainFrameSender(event, getWindow());
      rejectLegacyLowLevelExecution();
    },
  );

  // ── exec:cancel ────────────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.EXEC_CANCEL, async (event): Promise<void> => {
    assertMainFrameSender(event, getWindow());
    activeRun?.cancel();
  });

  ipcMain.handle(IPCChannel.EXEC_DISCARD_SAVE, async (event, runId: string) => {
    assertMainFrameSender(event, getWindow());
    const pending = saves.get(event.senderFrame!);
    if (typeof runId === 'string' && pending?.has(runId)) {
      await pending.discard(runId);
      void metrics.record('save.discard');
    }
  });

  ipcMain.handle(IPCChannel.EXEC_RETRY_SAVE, async (event, req: import('@gui-bridge/shared').RetrySaveRequest): Promise<ExecCompleteEvent> => {
    assertMainFrameSender(event, getWindow());
    if (!req || typeof req.runId !== 'string' || typeof req.outputDir !== 'string') {
      return { runId: '', exitCode: -1, outputFiles: [], error: 'Invalid save request.' };
    }
    if (activeRun || activeFolderRunner) {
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

  // ── file:pick ──────────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.FILE_PICK,
    async (event, req: FilePickRequest): Promise<FilePickResponse> => {
      assertMainFrameSender(event, getWindow());
      const win = getWindow();
      const options = {
        title: req.title,
        filters: req.filters,
        properties: req.properties ?? ['openFile'],
      };
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options);
      return { canceled: result.canceled, filePaths: result.filePaths };
    },
  );

  // ── file:savePick ──────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.FILE_SAVE_PICK,
    async (event, req: FileSavePickRequest): Promise<FileSavePickResponse> => {
      assertMainFrameSender(event, getWindow());
      const win = getWindow();
      const options = {
        title: req.title,
        defaultPath: req.defaultPath,
        filters: req.filters,
      };
      const result = win
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showSaveDialog(options);
      return { canceled: result.canceled, filePath: result.filePath };
    },
  );

  // ── file:copy ──────────────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.FILE_COPY, async (event, _req: FileCopyRequest): Promise<void> => {
    assertMainFrameSender(event, getWindow());
    rejectUnmanagedFileCopy();
  });

  // ── file:showInFinder ──────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.FILE_SHOW_IN_FINDER, async (event, filePath: string) => {
    assertMainFrameSender(event, getWindow());
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) return;
    if (fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
    } else if (isSafeToOpen(path.dirname(filePath))) {
      await shell.openPath(path.dirname(filePath));
    }
  });

  // ── schema:load ────────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.SCHEMA_LOAD,
    async (_event, req: SchemaLoadRequest): Promise<SchemaLoadResponse> => {
      try {
        const filePath = resolveAppPath(req.filePath);
        const content = fs.readFileSync(filePath, 'utf8');
        const schema = JSON.parse(content) as NonNullable<SchemaLoadResponse['schema']>;
        schemaValidator.validateForStorage(schema);
        return { ok: true, schema };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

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

  // ── exec:schema-run ────────────────────────────────────────────────────
  // High-level execution: receives workflow + inputs, builds command,
  // routes to the right executor (Docker or Native), streams logs.
  // ── exec:preview ───────────────────────────────────────────────────────
  // What a run would do, resolved by main exactly as EXEC_SCHEMA_RUN resolves
  // it: shown under the job's button as "Details" before the person clicks.
  ipcMain.handle(
    IPCChannel.EXEC_PREVIEW,
    async (event, req: ExecSchemaRunRequest): Promise<ExecPreviewResponse> => {
      assertMainFrameSender(event, getWindow());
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
          needsConfirm: schemaValidator.findDangerousWorkflowIds({ workflows: [req.workflow] }).includes(req.workflow.id),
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
      assertMainFrameSender(event, getWindow());
      if (activeRun || activeFolderRunner) return { ok: false, error: 'A job is already in progress.' };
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
        const setup = req.projectId ? projectManager.getMeta(req.projectId) : null;
        const executor = setup ? await executorRouter.forProject(setup) : new DockerExecutor(docker, req.dockerImage);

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
        // consent for an ordinary run. Only workflows that match the powerful-
        // shell heuristic still need a separate main-process confirmation.
        if (dangerousIds.includes(req.workflow.id)) {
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
            allowNetwork, signal: run.signal, onStage: run.stage,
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

  // ── analyzer:run ───────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.ANALYZER_RUN,
    async (_event, req: AnalyzerRunRequest): Promise<AnalyzerRunResponse> => {
      try {
        const analyzer = new Analyzer(docker, scriptsDir);
        const repoDir = resolveAppPath(req.repoDir);
        const dump = await analyzer.analyze(repoDir, req.dockerImage);
        return { ok: true, dump };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── config:get ─────────────────────────────────────────────────────────
  // API keys are masked before crossing the IPC boundary — the renderer only
  // ever needs existence/tail info, never plaintext key material.
  ipcMain.handle(IPCChannel.CONFIG_GET, (): ConfigGetResponse => {
    const config = configManager.getConfig();
    return { config: maskConfigSecrets(config), hasApiKey: configManager.hasApiKey() };
  });

  // ── config:set ─────────────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.CONFIG_SET, (_event, req: ConfigSetRequest): void => {
    configManager.setConfig(sanitizeConfigUpdate(req));
  });

  // ── config:validateKey ─────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.CONFIG_VALIDATE_KEY,
    async (_event, req: ValidateKeyRequest): Promise<ValidateKeyResponse> => {
      if (req.provider === 'openai') return validateCodexKey(req.apiKey);
      if (req.provider === 'openrouter') return OpenAIClient.validateOpenRouterKey(req.apiKey);
      return LLMClient.validateKey(req.apiKey);
    },
  );

  // ── schema:generate ────────────────────────────────────────────────────
  // Generates a UISchema from a CapabilityDump via the LLM.
  // Sends ANALYSIS_PROGRESS push events during processing.
  ipcMain.handle(
    IPCChannel.SCHEMA_GENERATE,
    async (_event, req: SchemaGenerateRequest): Promise<SchemaGenerateResponse> => {
      const win = getWindow();

      const sendProgress = (event: AnalysisProgressEvent) => {
        win?.webContents.send(IPCChannel.ANALYSIS_PROGRESS, event);
      };

      try {
        const config = configManager.getConfig();

        if (!hasLLMKey(config) && !config.mockMode) {
          return { ok: false, error: 'No API key configured. Please add your API key in settings.' };
        }

        const llmClient = makeLLMClient(config);

        const analyzer = new Analyzer(docker, scriptsDir);

        let schema;
        let warnings: string[] = [];

        if (req.currentSchema && req.feedback) {
          // Refinement with feedback
          schema = await analyzer.refineSchema(
            req.dump.repoDir,
            req.dockerImage,
            req.currentSchema,
            llmClient,
            sendProgress,
            req.feedback,
            req.dump.stack.analyzerCommand,
          );
        } else {
          // Fresh generation
          const result = await analyzer.analyzeAndGenerate(
            req.dump.repoDir,
            req.dockerImage,
            llmClient,
            sendProgress,
            { forceRegenerate: req.forceRegenerate },
            req.dump.stack.analyzerCommand,
          );
          schema = result.schema;
          warnings = result.warnings;
        }

        if (warnings.length > 0) {
          errorLogger.logSchemaWarnings({
            dockerImage: req.dockerImage,
            warnings,
            repaired: true, // two-turn repair already attempted
          });
        }

        return { ok: true, schema, warnings: warnings.length > 0 ? warnings : undefined };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        sendProgress({ stage: 'error', message: msg });
        errorLogger.logSchemaError({ dockerImage: req.dockerImage, error: msg });
        return { ok: false, error: msg };
      }
    },
  );

  // ── exec:autofix ───────────────────────────────────────────────────────
  // Two-turn: (1) diagnose the error class, (2) fix the command with diagnosis context.
  ipcMain.handle(
    IPCChannel.EXEC_AUTOFIX,
    async (event, req: ExecAutofixRequest): Promise<ExecAutofixResponse> => {
      assertMainFrameSender(event, getWindow());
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

  // ── schema:save ────────────────────────────────────────────────────────
  // Persists a (possibly fixed) schema to the project's cache directory.
  ipcMain.handle(
    IPCChannel.SCHEMA_SAVE,
    async (event, req: SchemaSaveRequest): Promise<SchemaSaveResponse> => {
      assertMainFrameSender(event, getWindow());
      try {
        const warnings = validateSchemaWarnings(req.schema);
        if (warnings.length > 0) {
          return { ok: false, saved: false, error: `Schema is invalid: ${warnings.join('; ')}` };
        }
        if (schemaValidator.findDangerousWorkflowIds(cloneJson(req.schema)).length > 0) {
          return { ok: false, saved: false, error: 'This setup uses commands CLUI will not save.' };
        }
        const meta = projectManager.getMeta(req.schema.projectId);
        if (meta) {
          const stored = projectManager.getSchema(meta.projectId);
          if (!stored || stored.dockerImage !== req.schema.dockerImage) throw new Error('The saved setup changed. Reopen this project.');
          await projectManager.saveEditedSchema(meta, stored, req.schema);
          return { ok: true, saved: true };
        }
        const saved = schemaCache.saveByDockerImage(req.schema);
        return { ok: true, saved };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, saved: false, error: msg };
      }
    },
  );

  // ── schema:saveFixedJob ────────────────────────────────────────────────
  // Keeps a fix that worked: replaces one existing job's command in the
  // project's saved setup. Re-validated here; the renderer's job is not trusted.
  ipcMain.handle(
    IPCChannel.SCHEMA_SAVE_FIXED_JOB,
    async (event, req: SchemaSaveFixedJobRequest): Promise<SchemaSaveResponse> => {
      assertMainFrameSender(event, getWindow());
      try {
        if (!req || typeof req.projectId !== 'string') return { ok: false, saved: false, error: 'Missing project.' };
        const stored = projectManager.getSchema(req.projectId);
        if (!stored) return { ok: false, saved: false, error: 'This tool has no saved setup.' };
        const result = applyFixedJob(stored, req.workflowId, req.execute, schemaValidator);
        if (!result.ok) return { ok: false, saved: false, error: result.error };
        const meta = projectManager.getMeta(req.projectId);
        if (!meta) return { ok: false, saved: false, error: 'This tool has no saved setup.' };
        await projectManager.saveEditedSchema(meta, stored, result.schema);
        return { ok: true, saved: true };
      } catch (err: unknown) {
        return { ok: false, saved: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  );

  // ── github:search ──────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.GITHUB_SEARCH,
    async (_event, req: GithubSearchRequest): Promise<GithubSearchResponse> => {
      return githubClient.search(req.query);
    },
  );

  // ── project:install ────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.PROJECT_INSTALL,
    async (event, req: ProjectInstallRequest): Promise<ProjectInstallResponse> => {
      assertMainFrameSender(event, getWindow());
      const win = getWindow();

      const sendProgress = (event: InstallProgressEvent) => {
        win?.webContents.send(IPCChannel.PROJECT_INSTALL_PROGRESS, event);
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
      assertMainFrameSender(event, getWindow());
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
    assertMainFrameSender(event, getWindow());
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

  ipcMain.handle(
    IPCChannel.PROJECT_LAUNCH,
    async (event, req: ProjectLaunchRequest): Promise<ProjectLaunchResponse> => {
      assertMainFrameSender(event, getWindow());
      try {
        const url = await projectManager.launch(req.projectId);
        assertMainFrameSender(event, getWindow());
        return { ok: true, url };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, error: message };
      }
    },
  );

  ipcMain.handle(
    IPCChannel.PROJECT_WEB_ATTACH,
    async (event, req: ProjectWebAttachRequest): Promise<ProjectWebViewResponse> => {
      assertMainFrameSender(event, getWindow());
      if (!projectManager.ownsWebAppUrl(req.projectId, req.url)) {
        return { ok: false, error: 'The web app is no longer running at that address.' };
      }
      let pending: WebContentsView | undefined;
      try {
        const win = getWindow();
        if (!win || win.isDestroyed()) throw new Error('The CLUI window is not available.');
        if (activeWebView && (activeWebView.projectId !== req.projectId || activeWebView.url !== req.url)) {
          detachWebView(activeWebView.projectId, activeWebView.projectId !== req.projectId);
        }
        if (activeWebView?.projectId === req.projectId) {
          activeWebView.view.setBounds(safeWebBounds(req.bounds));
          return { ok: true };
        }

        const allowedUrl = assertLoopbackWebAppUrl(req.url);
        const allowedOrigin = allowedUrl.origin;
        const view = new WebContentsView({
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            partition: `persist:clui-web-${req.projectId.replace(/[^a-z0-9_-]/gi, '-')}`,
          },
        });
        pending = view;
        // Deny-by-default permission prompts for embedded third-party content.
        view.webContents.session.setPermissionRequestHandler((_contents, permission, callback) => {
          callback(permission === 'clipboard-sanitized-write');
        });
        view.setBackgroundColor('#ffffff');
        view.setBounds(safeWebBounds(req.bounds));
        view.webContents.setWindowOpenHandler(({ url: target }) => {
          try {
            if (new URL(target).origin === allowedOrigin) void view.webContents.loadURL(target);
            else if (/^https?:\/\//i.test(target)) void shell.openExternal(target);
          } catch { /* ignore malformed links */ }
          return { action: 'deny' };
        });
        const keepOnLoopback = (event: Electron.Event, target: string) => {
          try {
            if (new URL(target).origin === allowedOrigin) return;
          } catch { /* treat malformed navigation as external */ }
          event.preventDefault();
          if (/^https?:\/\//i.test(target)) void shell.openExternal(target);
        };
        view.webContents.on('will-navigate', keepOnLoopback);
        // Server-side redirects do not fire will-navigate.
        view.webContents.on('will-redirect', keepOnLoopback);
        win.contentView.addChildView(view);
        activeWebView = { projectId: req.projectId, view, url: req.url };
        await view.webContents.loadURL(allowedUrl.toString());
        assertMainFrameSender(event, getWindow());
        if (activeWebView?.view !== view || !projectManager.ownsWebAppUrl(req.projectId, req.url)) {
          throw new Error('The web app was closed.');
        }
        return { ok: true };
      } catch (err: unknown) {
        if (pending && activeWebView?.view === pending) detachWebView(req.projectId);
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  );

  ipcMain.handle(
    IPCChannel.PROJECT_WEB_BOUNDS,
    (event, req: ProjectWebBoundsRequest): ProjectWebViewResponse => {
      assertMainFrameSender(event, getWindow());
      if (!activeWebView || activeWebView.projectId !== req.projectId) {
        return { ok: false, error: 'The embedded web application is not attached.' };
      }
      activeWebView.view.setBounds(safeWebBounds(req.bounds));
      return { ok: true };
    },
  );

  ipcMain.handle(
    IPCChannel.PROJECT_WEB_DETACH,
    (event, req: ProjectWebDetachRequest): ProjectWebViewResponse => {
      assertMainFrameSender(event, getWindow());
      detachWebView(req.projectId);
      return { ok: true };
    },
  );

  // ── file:open ──────────────────────────────────────────────────────────
  // Opens a document with its usual app. Anything that would launch code
  // (apps, scripts, executables) is refused: running things goes through
  // schema execution only.
  ipcMain.handle(IPCChannel.FILE_OPEN, async (event, filePath: string): Promise<void> => {
    assertMainFrameSender(event, getWindow());
    // The one app CLUI starts on request: Docker Desktop, from Settings.
    const isDockerApp = process.platform === 'darwin' && filePath === '/Applications/Docker.app';
    if (!isDockerApp && !isSafeToOpen(filePath)) throw new Error('CLUI only opens documents and folders, not programs.');
    await shell.openPath(filePath);
  });

  // ── file:getInfo ───────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.FILE_GET_INFO,
    (event, req: FileGetInfoRequest): FileGetInfoResponse => {
      assertMainFrameSender(event, getWindow());
      try {
        const stats = fs.statSync(req.filePath);
        const ext = path.extname(req.filePath).toLowerCase();
        const type = categorizeFile(ext);
        const previewable = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'].includes(ext);
        return {
          ok: true,
          info: {
            name: path.basename(req.filePath),
            path: req.filePath,
            size: stats.size,
            sizeLabel: formatFileSize(stats.size),
            extension: ext,
            type,
            previewable,
          } satisfies FileInfo,
        };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── file:scan ─────────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.FILE_SCAN,
    (_event, req: FileScanRequest): FileScanResponse => {
      try {
        const filePath = resolveAppPath(req.filePath);
        const context = fileContextService.scan(filePath);
        return { ok: true, context };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── file:listRecents ──────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.FILE_LIST_RECENTS,
    (): FileListRecentsResponse => {
      return { recents: fileContextService.listRecents() };
    },
  );

  // ── file:applyChanges ────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.FILE_APPLY_CHANGES,
    (_event, req: FileApplyChangesRequest): FileApplyChangesResponse => {
      try {
        const filePath = resolveAppPath(req.filePath);
        const context = fileContextService.applyChanges(filePath, req.changes);
        return { ok: true, context };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── app:confirm ────────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.APP_CONFIRM,
    async (_event, req: AppConfirmRequest): Promise<AppConfirmResponse> => {
      const win = getWindow();
      const options: Electron.MessageBoxOptions = {
        type: 'question',
        buttons: [req.confirmLabel ?? 'Confirm', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
        title: req.title,
        message: req.message,
        detail: req.detail,
      };
      const result = win
        ? await dialog.showMessageBox(win, options)
        : await dialog.showMessageBox(options);
      return { confirmed: result.response === 0 };
    },
  );

  // ── app:clipboardWrite ─────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.APP_CLIPBOARD_WRITE, (_event, text: string): void => {
    clipboard.writeText(text);
  });

  // ── app:notify ─────────────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.APP_NOTIFY, (_event, req: AppNotifyRequest): void => {
    notify(req.title, req.body);
  });

  // ── app:openExternal ──────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.APP_OPEN_EXTERNAL, async (_event, url: string): Promise<void> => {
    await shell.openExternal(assertSafeExternalUrl(url));
  });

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
    (event, req: FolderRunRequest): FolderRunResponse => {
      assertMainFrameSender(event, getWindow());
      const win = getWindow();

      if (activeRun || activeFolderRunner) {
        const activeId = activeRun?.id ?? activeFolderRunId;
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

        const runId = randomUUID();
        const runner = new FolderActionRunner();
        activeFolderRunner = runner;
        activeFolderRunId = runId;

        const sendLog = (stream: FolderRunLogEvent['stream'], line: string) => {
          const event: FolderRunLogEvent = {
            runId,
            stream,
            line,
            timestamp: Date.now(),
          };
          win?.webContents.send(IPCChannel.FOLDER_RUN_LOG, event);
        };

        runner.run(action.commandPreview, folderPath, {
          onLog: sendLog,
          onUrl: (url) => {
            const event: FolderRunUrlEvent = {
              runId,
              url,
              timestamp: Date.now(),
            };
            win?.webContents.send(IPCChannel.FOLDER_RUN_URL, event);
          },
          onComplete: (result) => {
            const event: FolderRunCompleteEvent = {
              runId,
              exitCode: result.exitCode,
              error: result.error,
              canceled: result.canceled,
            };
            win?.webContents.send(IPCChannel.FOLDER_RUN_COMPLETE, event);
            activeFolderRunner = null;
            activeFolderRunId = null;
          },
        });

        return { ok: true, runId, action };
      } catch (err: unknown) {
        activeFolderRunner = null;
        activeFolderRunId = null;
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── folder:cancel ─────────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.FOLDER_CANCEL, async (event): Promise<void> => {
    assertMainFrameSender(event, getWindow());
    if (!activeFolderRunner) return;
    await activeFolderRunner.cancel();
  });

  // ── project:improve ────────────────────────────────────────────────────
  // Refines an installed project's schema with user feedback via the LLM.
  ipcMain.handle(
    IPCChannel.PROJECT_IMPROVE,
    async (event, req: ProjectImproveRequest): Promise<ProjectImproveResponse> => {
      assertMainFrameSender(event, getWindow());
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
        win?.webContents.send(IPCChannel.PROJECT_INSTALL_PROGRESS, event);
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

  // ── workflow:add ────────────────────────────────────────────────────────
  // LLM checks feasibility and generates a new Workflow for an installed project.
  ipcMain.handle(
    IPCChannel.WORKFLOW_ADD,
    async (event, req: WorkflowAddRequest): Promise<WorkflowAddResponse> => {
      assertMainFrameSender(event, getWindow());
      try {
        const meta = projectManager.getMeta(req.projectId);
        const original = projectManager.getSchema(req.projectId);
        if (!meta || !original) return { ok: false, error: 'This tool has no saved setup.' };
        const match = matchCatalogJob(req.description);
        if (match?.projectId === meta.projectId.toLowerCase()) {
          const existing = original.workflows.find(job => job.id === match.workflow.id);
          if (existing) {
            if (!isDeepStrictEqual({ network: false, ...existing.execute }, { network: false, ...match.workflow.execute }) ||
                !isDeepStrictEqual(existing.steps, match.workflow.steps)) {
              return { ok: false, error: 'A different job already has this name. Reinstall this tool to restore its built-in jobs.' };
            }
            return { ok: true, schema: original, workflowId: existing.id };
          }
          const schema = await projectManager.saveEditedSchema(meta, original, {
            ...original, workflows: [...original.workflows, match.workflow],
          });
          return { ok: true, schema, workflowId: match.workflow.id };
        }
        const config = configManager.getConfig();
        if (!hasLLMKey(config) && !config.mockMode) {
          return { ok: false, error: 'No API key configured. Add one in Settings.' };
        }
        const llmClient = makeLLMClient(config);
        if (!('rawComplete' in llmClient)) {
          return { ok: false, error: 'Mock mode does not support workflow generation.' };
        }
        const raw = await (llmClient as LLMClient | OpenAIClient).rawComplete(buildAddWorkflowPrompt(req.description, original, appLanguage()));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let parsed: any;
        try {
          const trimmed = raw.replace(/^```json\s*/m, '').replace(/```\s*$/m, '').trim();
          const firstBrace = trimmed.indexOf('{');
          const lastBrace = trimmed.lastIndexOf('}');
          parsed = JSON.parse(firstBrace === -1 || lastBrace === -1 ? '{}' : trimmed.slice(firstBrace, lastBrace + 1));
        } catch {
          return { ok: false, error: 'AI returned malformed JSON for workflow generation. Please try again.' };
        }

        if (parsed.feasible === false) {
          return { ok: true, infeasible: (parsed.reason as string) ?? 'Not feasible for this tool.' };
        }

        if (parsed.feasible === true && typeof parsed.existingId === 'string' &&
            original.workflows.some(w => w.id === parsed.existingId)) {
          return { ok: true, schema: original, workflowId: parsed.existingId };
        }
        if (parsed.feasible !== true || !parsed.workflow || original.workflows.some(w => w.id === parsed.workflow.id)) {
          return { ok: false, error: 'Unexpected response from AI.' };
        }

        const updatedSchema = {
          ...original,
          workflows: [...original.workflows, parsed.workflow as Workflow],
        };

        const warnings = validateSchemaWarnings(updatedSchema);
        if (warnings.length > 0) {
          return { ok: false, error: `AI returned an invalid workflow: ${warnings.join('; ')}` };
        }

        const schema = await projectManager.saveEditedSchema(meta, original, updatedSchema);
        return { ok: true, schema, workflowId: parsed.workflow.id };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── github:recommend ────────────────────────────────────────────────────
  // LLM suggests GitHub repos matching a natural-language description.
  ipcMain.handle(
    IPCChannel.GITHUB_RECOMMEND,
    async (event, req: GithubRecommendRequest): Promise<GithubRecommendResponse> => {
      assertMainFrameSender(event, getWindow());
      const config = configManager.getConfig();

      if (!hasLLMKey(config) && !config.mockMode) {
        return { ok: false, error: 'No API key configured. Add one in Settings.' };
      }

      try {
        const llmClient = makeLLMClient(config);
        if (!('rawComplete' in llmClient)) {
          return { ok: false, error: 'Mock mode does not support AI recommendations.' };
        }
        const excluded = projectManager.listInstalled().filter(p => p.status === 'unsupported' ||
          p.verification?.checks.some(c => c.id.startsWith('smoke:') && c.status === 'failed')).map(p => p.projectId);
        const repos = await planRecommendations(llmClient as LLMClient | OpenAIClient, req.description, appLanguage(), excluded,
          () => assertMainFrameSender(event, getWindow()));
        return { ok: true, repos };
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

  // ── workflow:fill ──────────────────────────────────────────────────────
  // LLM maps a natural-language description to form field values.
  ipcMain.handle(
    IPCChannel.WORKFLOW_FILL,
    async (_event, req: WorkflowFillRequest): Promise<WorkflowFillResponse> => {
      const config = configManager.getConfig();

      if (!hasLLMKey(config) && !config.mockMode) {
        return { ok: false, error: 'No API key configured. Add one in Settings.' };
      }

      try {
        const llmClient = makeLLMClient(config);
        if (!('rawComplete' in llmClient)) {
          return { ok: false, error: 'Mock mode does not support form fill.' };
        }
        const raw = await (llmClient as LLMClient | OpenAIClient).rawComplete(buildFormFillPrompt(req.description, req.workflow));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let parsed: any;
        try {
          const trimmed = raw.trim();
          parsed = JSON.parse(trimmed || '{}');
        } catch {
          return { ok: false, error: 'AI returned malformed JSON for form fill. Please try again.' };
        }
        return { ok: true, values: parsed as Record<string, unknown> };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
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

  // ── errorLog:get ──────────────────────────────────────────────────────
  // Returns all logged error records (newest first), plus the log file path.
  ipcMain.handle(IPCChannel.ERROR_LOG_GET, async (event): Promise<ErrorLogGetResponse> => {
    assertMainFrameSender(event, getWindow());
    const records = await errorLogger.getAll();
    return {
      records,
      runtime: { version: app.getVersion(), platform: process.platform, arch: process.arch },
      logPath: errorLogger.getLogPath(),
      total: records.length,
    };
  });

  // ── errorLog:clear ────────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.ERROR_LOG_CLEAR, async (event): Promise<void> => {
    assertMainFrameSender(event, getWindow());
    await errorLogger.clear();
  });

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
        win?.webContents.send(IPCChannel.PROJECT_INSTALL_PROGRESS, event);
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
