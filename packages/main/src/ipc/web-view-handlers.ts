import {
  IPCChannel,
  type ProjectLaunchRequest,
  type ProjectLaunchResponse,
  type ProjectWebAttachRequest,
  type ProjectWebViewResponse,
  type ProjectWebBoundsRequest,
  type ProjectWebDetachRequest,
  type WebViewBounds,
} from '@gui-bridge/shared';

import { WebContentsView, shell } from 'electron';
import { assertMainFrameSender } from './security.js';
import type { IpcContext } from './context.js';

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

/** Launching installed web apps and their embedded view. Returns the detach used when a project is removed. */
export function registerWebViewHandlers(ctx: IpcContext) {
  const { ipcMain, getWindow, projectManager } = ctx;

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

  ipcMain.handle(
    IPCChannel.PROJECT_LAUNCH,
    async (event, req: ProjectLaunchRequest): Promise<ProjectLaunchResponse> => {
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
      detachWebView(req.projectId);
      return { ok: true };
    },
  );

  return { detachWebView };
}
