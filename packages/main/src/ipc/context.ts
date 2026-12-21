import { ReliabilityMetrics } from '../ReliabilityMetrics.js';
import { appLanguage } from '../language.js';
import { PendingSaves, RunSession } from './RunSession.js';
import { BrowserWindow, dialog, app, Notification, type IpcMain } from 'electron';
import * as path from 'path';
import { IPCChannel, type AppConfig, type Workflow } from '@gui-bridge/shared';

import { DockerManager } from '../docker/index.js';
import { ExecutorRouter } from '../executor/index.js';
import { LLMClient, MockLLMClient, type ILLMClient } from '../analyzer/LLMClient.js';
import { OpenAIClient } from '../analyzer/OpenAIClient.js';
import { SchemaCache } from '../analyzer/SchemaCache.js';
import { configManager } from '../config/ConfigManager.js';
import { NativeInstallManager } from '../native/index.js';
import { getScriptsDir, getProjectsDir, getToolsDir } from '../paths.js';
import { SchemaValidator } from '../analyzer/SchemaValidator.js';
import { GitHubClient } from '../github/GitHubClient.js';
import { ProjectManager } from '../projects/ProjectManager.js';
import { HistoryStore } from '../projects/HistoryStore.js';
import { createToolDoctor } from '../projects/ToolDoctorRuntime.js';
import { FolderActionRunner, RecentFilesStore, RecentFoldersStore } from '../finder/index.js';
import { managedToolStore, nodeToolInstaller, pythonToolInstaller } from '../tools/index.js';
import { setManagedBinDirProvider, setManagedToolRootProvider } from '../runtime/SystemPath.js';
import { assertMainFrameSender } from './security.js';

/** Instantiate the correct LLM client based on config. Returns MockLLMClient if no key. */
export function makeLLMClient(config: AppConfig): ILLMClient {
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

export const docker = new DockerManager();
export const executorRouter = new ExecutorRouter(docker);
export const schemaCache = new SchemaCache();
export const schemaValidator = new SchemaValidator();
export const githubClient = new GitHubClient();

export const historyStore = new HistoryStore();
export const recentFoldersStore = new RecentFoldersStore();
export const recentFilesStore = new RecentFilesStore();

/** Resolve a path that may be relative (from renderer) to an absolute host path. */
export function resolveAppPath(p: string): string {
  if (path.isAbsolute(p)) return p;
  // app.getAppPath() returns the project root (where root package.json lives)
  return path.resolve(app.getAppPath(), p);
}

/**
 * Resolve a renderer-supplied build path, confining it to the app root or the
 * installed-projects directory. Prevents a compromised renderer from pointing
 * image builds at arbitrary host files.
 */
export function resolveBuildPath(p: string): string {
  const resolved = path.resolve(resolveAppPath(p));
  const roots = [path.resolve(app.getAppPath()), path.resolve(getProjectsDir())];
  for (const root of roots) {
    if (resolved === root || resolved.startsWith(root + path.sep)) return resolved;
  }
  throw new Error('Build paths must live inside the CLUI application or its projects folder.');
}

export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function validateSchemaWarnings(schema: { projectId: string; projectName: string; description: string; version: string; dockerImage: string; workflows: Workflow[] }): string[] {
  const cloned = cloneJson(schema);
  return schemaValidator.validate(cloned);
}

/** Fire a system notification if the platform supports it. */
export function notify(title: string, body: string): void {
  try {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  } catch { /* Notification availability cannot change a successful result. */ }
}

/**
 * The one copy of what is running now. A job and a folder task exclude each
 * other and shutdown stops both, so every area reads and writes this object.
 */
export interface RunState {
  activeRun: RunSession | undefined;
  activeFolderRunner: FolderActionRunner | null;
  activeFolderRunId: string | null;
}

/** What the handler areas share. `ipcMain` only accepts the CLUI window (see windowOnlyIpc). */
export function createIpcContext(ipcMain: Pick<IpcMain, 'handle'>, getWindow: () => BrowserWindow | null) {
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

  const state: RunState = { activeRun: undefined, activeFolderRunner: null, activeFolderRunId: null };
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
    state.activeRun = run;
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
      if (state.activeRun === run) state.activeRun = undefined;
    };
    return { run, pending, finish };
  }
  const repairInstall = new NativeInstallManager();
  const toolDoctor = createToolDoctor({
    nativeInstall: repairInstall,
    managedTools: managedToolStore(),
    pythonTools: pythonToolInstaller(),
    nodeTools: nodeToolInstaller(),
  });

  return { ipcMain, getWindow, scriptsDir, metrics, projectManager, state, saves, claimRun, repairInstall, toolDoctor };
}

export type IpcContext = ReturnType<typeof createIpcContext>;
