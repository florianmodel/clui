import {
  IPCChannel,
  type ErrorLogGetResponse,
  type DockerBuildRequest,
  type DockerBuildResponse,
  type DockerHealthResponse,
  type ExecLogEvent,
  type AppConfirmRequest,
  type AppConfirmResponse,
  type AppNotifyRequest,
  type NativeCapabilities,
} from '@gui-bridge/shared';

import { shell, dialog, app, clipboard } from 'electron';
import { NativeInstallManager } from '../native/index.js';
import { errorLogger } from '../ErrorLogger.js';
import { managedToolStore } from '../tools/index.js';
import { assertMainFrameSender, sendToWindow } from './security.js';
import { docker, notify, resolveBuildPath, type IpcContext } from './context.js';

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

/** The app and this computer: paths, Docker, dialogs, clipboard, links and the error log. */
export function registerAppHandlers(ctx: IpcContext): void {
  const { ipcMain, getWindow } = ctx;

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
        sendToWindow(win, IPCChannel.EXEC_LOG, event);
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
          sendToWindow(win, IPCChannel.EXEC_LOG, event);
        },
      );
      return result.ok
        ? { ok: true, imageId: req.tag }
        : { ok: false, error: result.error };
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

  // ── errorLog:get ──────────────────────────────────────────────────────
  // Returns all logged error records (newest first), plus the log file path.
  ipcMain.handle(IPCChannel.ERROR_LOG_GET, async (_event): Promise<ErrorLogGetResponse> => {
    const records = await errorLogger.getAll();
    return {
      records,
      runtime: { version: app.getVersion(), platform: process.platform, arch: process.arch },
      logPath: errorLogger.getLogPath(),
      total: records.length,
    };
  });

  // ── errorLog:clear ────────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.ERROR_LOG_CLEAR, async (_event): Promise<void> => {
    await errorLogger.clear();
  });
}
