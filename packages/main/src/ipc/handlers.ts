import { ipcMain, BrowserWindow, WebContentsView, shell, dialog, app, clipboard, Notification } from 'electron';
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
  workflowNeedsNetwork,
} from '@gui-bridge/shared';

import { DockerManager } from '../docker/index.js';
import {
  buildCommand,
  describeExecution,
  resolveExecution,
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
import { buildRepoRecommendationPrompt } from '../analyzer/prompts/recommend-repos.js';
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
    return new OpenAIClient(config.openaiApiKey);
  }
  if (config.llmProvider === 'openrouter' && config.openrouterApiKey) {
    return OpenAIClient.forOpenRouter(config.openrouterApiKey, config.openrouterModel);
  }
  if (config.anthropicApiKey) return new LLMClient(config.anthropicApiKey);
  if (config.openaiApiKey) return new OpenAIClient(config.openaiApiKey);
  if (config.openrouterApiKey) {
    return OpenAIClient.forOpenRouter(config.openrouterApiKey, config.openrouterModel);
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
  if (Notification.isSupported()) {
    new Notification({ title, body }).show();
  }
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

function resolveProjectDataPath(projectId: string, ...segments: string[]): string {
  const root = path.resolve(getProjectsDir());
  const resolved = path.resolve(root, projectId, ...segments);
  if (resolved !== root && resolved.startsWith(root + path.sep)) {
    return resolved;
  }
  throw new Error('Invalid project id.');
}

export function registerIpcHandlers(getWindow: () => BrowserWindow | null): void {

  const scriptsDir = getScriptsDir();
  // Tools CLUI downloaded itself are searched before any system location.
  setManagedBinDirProvider(() => [...managedToolStore().binDirs(), ...pythonToolInstaller().binDirs(), ...nodeToolInstaller().binDirs()]);
  setManagedToolRootProvider(() => [getToolsDir()]);
  const projectManager = new ProjectManager(docker, scriptsDir, {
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

  // Track the currently running executor so exec:cancel works regardless of mode
  let activeExecutor: import('../executor/IExecutor.js').IExecutor | null = null;
  let activeRunId: string | null = null;
  // True while a run is being prepared (tool check or repair), before an executor exists.
  let preparingRun = false;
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
    if (activeExecutor) {
      await activeExecutor.cancel();
    } else {
      await docker.cancelRunning(); // fallback for exec:run (low-level)
    }
  });

  // ── file:pick ──────────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.FILE_PICK,
    async (_event, req: FilePickRequest): Promise<FilePickResponse> => {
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
    async (_event, req: FileSavePickRequest): Promise<FileSavePickResponse> => {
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
        const schema = JSON.parse(content) as SchemaLoadResponse['schema'];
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
        const resolved = resolveExecution(req.workflow, req.inputs);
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
      const win = getWindow();
      const startedAt = Date.now();
      if (activeExecutor || preparingRun) {
        return {
          ok: false,
          error: `A run is already in progress${activeRunId ? ` (${activeRunId})` : ''}.`,
        };
      }
      const runId = randomUUID();
      // Claim the run slot before the first await, so a second request that
      // arrives while this one is preparing is turned away.
      preparingRun = true;
      try {
        return await startSchemaRun(event, req, runId, win, startedAt);
      } finally {
        preparingRun = false;
      }
    },
  );

  const startSchemaRun = async (
    event: Electron.IpcMainInvokeEvent,
    req: ExecSchemaRunRequest,
    runId: string,
    win: BrowserWindow | null,
    startedAt: number,
  ): Promise<ExecRunResponse> => {
      // Self-healing: if the tool stopped working (for example a shared library
      // changed under it), put it back with the recipe that installed it, before
      // anything else. The repair never uses a command from the renderer.
      if (req.projectId) {
        const doctorMeta = projectManager.getMeta(req.projectId);
        if (doctorMeta) {
          const toolName = projectManager.getSchema(doctorMeta.projectId)?.projectName || doctorMeta.repo;
          const health = await toolDoctor.ensureHealthy(doctorMeta, toolName, (notice) => {
            win?.webContents.send(IPCChannel.TOOL_REPAIR_PROGRESS, { projectId: doctorMeta.projectId, ...notice });
          });
          if (!health.ok) return { ok: false, error: health.error };
        }
      }

      const sendLog = (stream: 'stdout' | 'stderr' | 'system', line: string) => {
        const event: ExecLogEvent = { runId, stream, line, timestamp: Date.now() };
        win?.webContents.send(IPCChannel.EXEC_LOG, event);
      };

      // Resolve executor: use project meta if available, otherwise fall back to DockerExecutor
      let executor;
      if (req.projectId) {
        const meta = projectManager.getMeta(req.projectId);
        executor = meta
          ? await executorRouter.forProject(meta)
          : new DockerExecutor(docker, req.dockerImage);
      } else {
        executor = new DockerExecutor(docker, req.dockerImage);
      }

      activeExecutor = executor;
      activeRunId = runId;
      sendLog('system', `Executor: ${executor.name}`);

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
        activeExecutor = null;
        activeRunId = null;
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: `Workflow rejected: ${msg}` };
      }

      let resolvedExecution: ReturnType<typeof resolveExecution>;
      let builtCommand: string;
      let selectedPaths: string[];
      let selectedPathLines: string[];
      try {
        resolvedExecution = resolveExecution(req.workflow, req.inputs);
        builtCommand = resolvedExecution.preview || buildCommand(req.workflow, req.inputs) || describeExecution(req.workflow);
        selectedPaths = [
          ...resolvedExecution.inputBindings.flatMap((binding) => binding.sourcePaths),
          ...(req.outputDir ? [req.outputDir] : []),
        ];
        selectedPathLines = [
          ...resolvedExecution.inputBindings.flatMap((binding) => binding.sourcePaths.map((value) => `  • Read: ${value}`)),
          ...(req.outputDir ? [`  • Write: ${req.outputDir}`] : []),
        ];
        sendLog('system', `Command: ${builtCommand}`);
      } catch (error: unknown) {
        activeExecutor = null;
        activeRunId = null;
        return { ok: false, error: `Workflow could not be resolved: ${error instanceof Error ? error.message : String(error)}` };
      }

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
          activeExecutor = null;
          activeRunId = null;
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
          }));
          if (!confirmed) {
            activeExecutor = null;
            activeRunId = null;
            return { ok: false, canceled: true, error: 'Run canceled.' };
          }
        } catch (error: unknown) {
          activeExecutor = null;
          activeRunId = null;
          return { ok: false, error: error instanceof Error ? error.message : 'Run could not be confirmed.' };
        }
      }

      void (async () => {
        try {
          // For Docker executor: build image if needed (native skips this)
          if (executor.name === 'Docker' && req.dockerfilePath) {
            const exists = await docker.imageExists(req.dockerImage);
            if (!exists) {
              const dockerfilePath = resolveBuildPath(req.dockerfilePath);
              const contextPath = resolveBuildPath('.');
              const buildResult = await docker.buildImage(req.dockerImage, dockerfilePath, contextPath, sendLog);
              if (!buildResult.ok) {
                const complete: ExecCompleteEvent = {
                  runId,
                  exitCode: 1,
                  outputFiles: [],
                  error: buildResult.error,
                };
                win?.webContents.send(IPCChannel.EXEC_COMPLETE, complete);
                return;
              }
            } else {
              sendLog('system', `Image "${req.dockerImage}" already exists — skipping build.`);
            }
          }

          const result = await executor.run(
            resolvedExecution,
            { inputBindings: resolvedExecution.inputBindings, outputDir: req.outputDir, allowNetwork },
            sendLog,
          );

          const complete: ExecCompleteEvent = {
            runId,
            exitCode: result.exitCode,
            outputFiles: result.outputFiles,
            error: result.error,
          };
          win?.webContents.send(IPCChannel.EXEC_COMPLETE, complete);

          if (result.exitCode === 0) {
            notify(`${req.workflow.name} complete`, `Finished successfully — ${result.outputFiles.length} output file(s).`);
          } else {
            notify(`${req.workflow.name} failed`, `Exited with code ${result.exitCode}.`);
            errorLogger.logRunFailure({
              projectId: req.projectId,
              workflowId: req.workflow.id,
              workflowName: req.workflow.name,
              exitCode: result.exitCode,
              command: builtCommand,
              stderrTail: result.error,
            });
          }

          if (req.projectId) {
            historyStore.append(req.projectId, {
              id: runId,
              workflowId: req.workflow.id,
              workflowName: req.workflow.name,
              startedAt: new Date(startedAt).toISOString(),
              durationMs: Date.now() - startedAt,
              success: result.exitCode === 0,
              exitCode: result.exitCode,
              outputFiles: result.outputFiles,
              inputs: req.inputs as RunRecord['inputs'],
            });
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          sendLog('system', `Error: ${msg}`);
          const complete: ExecCompleteEvent = { runId, exitCode: -1, outputFiles: [], error: msg };
          win?.webContents.send(IPCChannel.EXEC_COMPLETE, complete);
          notify(`${req.workflow.name} failed`, msg.slice(0, 100));
          errorLogger.logRunCrash({
            projectId: req.projectId,
            workflowId: req.workflow.id,
            error: msg,
          });

          if (req.projectId) {
            historyStore.append(req.projectId, {
              id: runId,
              workflowId: req.workflow.id,
              workflowName: req.workflow.name,
              startedAt: new Date(startedAt).toISOString(),
              durationMs: Date.now() - startedAt,
              success: false,
              exitCode: -1,
              outputFiles: [],
              error: msg,
              inputs: req.inputs as RunRecord['inputs'],
            });
          }
        } finally {
          activeExecutor = null;
          activeRunId = null;
        }
      })();

      return { ok: true, runId };
  };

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
      if (req.provider === 'openai') return OpenAIClient.validateKey(req.apiKey);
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
    async (_event, req: ExecAutofixRequest): Promise<ExecAutofixResponse> => {
      const config = configManager.getConfig();

      if (config.mockMode || !hasLLMKey(config)) {
        return { ok: false, error: 'Auto-fix requires an API key. Add one in Settings.' };
      }

      try {
        const llm = makeLLMClient(config) as LLMClient | OpenAIClient;
        const result = await repairWorkflow(llm, {
          workflow: req.workflow,
          failedCommand: req.failedCommand,
          errorOutput: req.errorOutput,
          inputValues: req.inputValues,
        });
        if (!result.ok || !result.execute) {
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
        return { ok: true, saved: projectManager.saveSchema(req.projectId, result.schema) };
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

        notify(
          `${req.owner}/${req.repo} ${meta.supportTier === 'unsupported' ? 'needs attention' : 'ready'}`,
          meta.supportTier === 'unsupported' ? (meta.supportReason ?? 'Compatibility checks failed.') : `Installed as ${meta.supportTier ?? 'experimental'}.`,
        );
        return { ok: true, meta };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        notify(`${req.owner}/${req.repo} install failed`, msg.slice(0, 100));
        errorLogger.logInstallError({ owner: req.owner, repo: req.repo, error: msg });
        return { ok: false, error: msg };
      }
    },
  );

  ipcMain.handle(
    IPCChannel.PROJECT_INSTALL_CANCEL,
    (_event, req: ProjectInstallCancelRequest): ProjectInstallCancelResponse => {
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
    async (_event, req: ProjectLaunchRequest): Promise<ProjectLaunchResponse> => {
      try {
        const url = await projectManager.launch(req.projectId);
        return { ok: true, url };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, error: message };
      }
    },
  );

  ipcMain.handle(
    IPCChannel.PROJECT_WEB_ATTACH,
    async (_event, req: ProjectWebAttachRequest): Promise<ProjectWebViewResponse> => {
      try {
        const win = getWindow();
        if (!win || win.isDestroyed()) throw new Error('The CLUI window is not available.');
        if (activeWebView && activeWebView.projectId !== req.projectId) {
          detachWebView(activeWebView.projectId);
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
        return { ok: true };
      } catch (err: unknown) {
        if (activeWebView?.projectId === req.projectId) detachWebView(req.projectId);
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  );

  ipcMain.handle(
    IPCChannel.PROJECT_WEB_BOUNDS,
    (_event, req: ProjectWebBoundsRequest): ProjectWebViewResponse => {
      if (!activeWebView || activeWebView.projectId !== req.projectId) {
        return { ok: false, error: 'The embedded web application is not attached.' };
      }
      activeWebView.view.setBounds(safeWebBounds(req.bounds));
      return { ok: true };
    },
  );

  ipcMain.handle(
    IPCChannel.PROJECT_WEB_DETACH,
    (_event, req: ProjectWebDetachRequest): ProjectWebViewResponse => {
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
    (_event, req: FileGetInfoRequest): FileGetInfoResponse => {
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
    (_event, req: FolderRunRequest): FolderRunResponse => {
      const win = getWindow();

      if (activeExecutor || activeFolderRunner) {
        const activeId = activeRunId ?? activeFolderRunId;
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
  ipcMain.handle(IPCChannel.FOLDER_CANCEL, async (): Promise<void> => {
    if (!activeFolderRunner) return;
    await activeFolderRunner.cancel();
  });

  // ── project:improve ────────────────────────────────────────────────────
  // Refines an installed project's schema with user feedback via the LLM.
  ipcMain.handle(
    IPCChannel.PROJECT_IMPROVE,
    async (_event, req: ProjectImproveRequest): Promise<ProjectImproveResponse> => {
      const config = configManager.getConfig();

      if (!hasLLMKey(config) && !config.mockMode) {
        return { ok: false, error: 'No API key configured. Add one in Settings.' };
      }

      const meta = projectManager.getMeta(req.projectId);
      if (!meta) {
        return { ok: false, error: `Project "${req.projectId}" not found` };
      }

      try {
        const llmClient = makeLLMClient(config);
        const analyzer = new Analyzer(docker, scriptsDir);
        const refined = await analyzer.refineSchema(
          meta.repoDir,
          meta.dockerImage,
          req.currentSchema,
          llmClient,
          () => {},
          req.feedback,
          meta.analyzerCommand,
        );

        // Persist the improved schema so it loads correctly next time
        const schemaPath = resolveProjectDataPath(req.projectId, 'schema.json');
        fs.mkdirSync(path.dirname(schemaPath), { recursive: true });
        fs.writeFileSync(schemaPath, JSON.stringify(refined, null, 2), 'utf8');

        return { ok: true, schema: refined };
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
    async (_event, req: WorkflowAddRequest): Promise<WorkflowAddResponse> => {
      const config = configManager.getConfig();

      if (!hasLLMKey(config) && !config.mockMode) {
        return { ok: false, error: 'No API key configured. Add one in Settings.' };
      }

      try {
        const llmClient = makeLLMClient(config);
        if (!('rawComplete' in llmClient)) {
          return { ok: false, error: 'Mock mode does not support workflow generation.' };
        }
        const raw = await (llmClient as LLMClient | OpenAIClient).rawComplete(buildAddWorkflowPrompt(req.description, req.currentSchema));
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

        if (!parsed.feasible || !parsed.workflow) {
          return { ok: false, error: 'Unexpected response from AI.' };
        }

        const updatedSchema = {
          ...req.currentSchema,
          workflows: [...req.currentSchema.workflows, parsed.workflow as Workflow],
        };

        const warnings = validateSchemaWarnings(updatedSchema);
        if (warnings.length > 0) {
          return { ok: false, error: `AI returned an invalid workflow: ${warnings.join('; ')}` };
        }

        // Persist updated schema
        const schemaPath = resolveProjectDataPath(req.projectId, 'schema.json');
        fs.mkdirSync(path.dirname(schemaPath), { recursive: true });
        fs.writeFileSync(schemaPath, JSON.stringify(updatedSchema, null, 2), 'utf8');

        return { ok: true, schema: updatedSchema };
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
    async (_event, req: GithubRecommendRequest): Promise<GithubRecommendResponse> => {
      const config = configManager.getConfig();

      if (!hasLLMKey(config) && !config.mockMode) {
        return { ok: false, error: 'No API key configured. Add one in Settings.' };
      }

      try {
        const llmClient = makeLLMClient(config);
        if (!('rawComplete' in llmClient)) {
          return { ok: false, error: 'Mock mode does not support AI recommendations.' };
        }
        const raw = await (llmClient as LLMClient | OpenAIClient).rawComplete(buildRepoRecommendationPrompt(req.description));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let parsed: any;
        try {
          const trimmed = raw.trim();
          parsed = JSON.parse(trimmed || '[]');
        } catch {
          return { ok: false, error: 'AI returned malformed JSON for recommendations. Please try again.' };
        }

        if (!Array.isArray(parsed)) {
          return { ok: false, error: 'Unexpected response from AI.' };
        }

        return { ok: true, repos: parsed };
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
  ipcMain.handle(IPCChannel.ERROR_LOG_GET, (): ErrorLogGetResponse => {
    const records = errorLogger.getAll();
    return {
      records,
      logPath: errorLogger.getLogPath(),
      total: records.length,
    };
  });

  // ── errorLog:clear ────────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.ERROR_LOG_CLEAR, (): void => {
    errorLogger.clear();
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
