import { app, shell, WebContentsView, type BrowserWindow, type Session } from 'electron';
import * as path from 'path';
import { pathToFileURL } from 'url';
import type { WebViewBounds } from '@gui-bridge/shared';

/**
 * Shows one made page inside the CLUI window. The page is model output, so it
 * runs in its own sandboxed view and session: no preload, no Node, no device
 * permissions, no navigation away, and every request other than the page
 * itself, inline data and blobs is cancelled (on top of the page's own
 * network lock-down, CREATION_CSP). File pickers and downloads work through
 * the system's own dialogs, so files never leave the computer.
 */
export class CreationView {
  private active: { id: string; view: WebContentsView } | null = null;

  constructor(private readonly getWindow: () => BrowserWindow | null) {}

  /** Clamp renderer-supplied bounds to the window's content area. */
  private clamp(bounds: WebViewBounds): Electron.Rectangle {
    const content = this.getWindow()?.getContentBounds() ?? { width: 0, height: 0 };
    const n = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0);
    const x = Math.max(0, n(bounds?.x));
    const y = Math.max(0, n(bounds?.y));
    return {
      x,
      y,
      width: Math.max(1, Math.min(n(bounds?.width), Math.max(1, content.width - x))),
      height: Math.max(1, Math.min(n(bounds?.height), Math.max(1, content.height - y))),
    };
  }

  /** `id` must already be checked (CREATION_ID_PATTERN) and `pagePath` derived from it in main. */
  async attach(id: string, pagePath: string, bounds: WebViewBounds): Promise<void> {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) throw new Error('The CLUI window is not available.');
    if (this.active?.id === id) {
      this.active.view.setBounds(this.clamp(bounds));
      return;
    }
    this.detach();

    const pageUrl = pathToFileURL(pagePath).toString();
    const view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
        // Each page keeps its own storage, apart from every other page and the app.
        partition: `persist:clui-creation-${id}`,
      },
    });
    lockDown(view.webContents.session, pageUrl);

    const openOutside = (target: string) => {
      if (/^https?:\/\//i.test(target)) void shell.openExternal(target);
    };
    view.webContents.setWindowOpenHandler(({ url }) => {
      openOutside(url);
      return { action: 'deny' };
    });
    const stayOnPage = (event: Electron.Event, target: string) => {
      if (target.split('#')[0] === pageUrl) return;
      event.preventDefault();
      openOutside(target);
    };
    view.webContents.on('will-navigate', stayOnPage);
    view.webContents.on('will-redirect', stayOnPage);

    view.setBackgroundColor('#ffffff');
    view.setBounds(this.clamp(bounds));
    win.contentView.addChildView(view);
    this.active = { id, view };
    try {
      await view.webContents.loadURL(pageUrl);
    } catch (error) {
      if (this.active?.view === view) this.detach();
      throw error;
    }
  }

  setBounds(id: string, bounds: WebViewBounds): boolean {
    if (this.active?.id !== id) return false;
    this.active.view.setBounds(this.clamp(bounds));
    return true;
  }

  detach(id?: string): void {
    if (!this.active || (id !== undefined && this.active.id !== id)) return;
    const { view } = this.active;
    this.active = null;
    try { this.getWindow()?.contentView.removeChildView(view); } catch { /* window already gone */ }
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }
}

/** A made page may load only itself, inline data and its own blobs. */
export function isAllowedPageRequest(url: string, pageUrl: string): boolean {
  return url.split('#')[0] === pageUrl || url.startsWith('data:') || url.startsWith('blob:');
}

const lockedSessions = new WeakSet<Session>();

function lockDown(session: Session, pageUrl: string): void {
  if (lockedSessions.has(session)) return;
  lockedSessions.add(session);
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isAllowedPageRequest(details.url, pageUrl) });
  });
  // "Save" in a page downloads a file: ask where, starting in Downloads.
  session.on('will-download', (_event, item) => {
    item.setSaveDialogOptions({
      title: 'Save',
      defaultPath: path.join(app.getPath('downloads'), path.basename(item.getFilename() || 'download')),
    });
  });
}
