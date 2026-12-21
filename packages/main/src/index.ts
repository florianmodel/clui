import { app, BrowserWindow, shell } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { registerIpcHandlers } from './ipc/index.js';
import { registerAssistantHandlers } from './ipc/assistant-handlers.js';
import { registerOpenRouterAuthHandlers } from './ipc/openrouter-auth-handlers.js';
import { isMicrophoneRequestFromApp } from './ipc/security.js';
import { buildAppMenu } from './menu.js';
import { configManager } from './config/ConfigManager.js';
import { IPCChannel } from '@gui-bridge/shared';
import type { DockerStatusEvent } from '@gui-bridge/shared';
import { DockerHealthMonitor } from './docker/DockerHealthMonitor.js';
import { getUserDataDir } from './paths.js';
import { errorLogger } from './ErrorLogger.js';

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

// The packaged app is named by electron-builder (productName). In development
// Electron's own bundle runs, so name the app here: menus, About, and the
// userData folder ("CLUI", the same folder the packaged app uses).
app.setName('CLUI');
// Development runs Electron's own bundle: keep its version out of About.
app.setAboutPanelOptions({ applicationName: 'CLUI', applicationVersion: app.getVersion(), version: '' });
const healthMonitor = new DockerHealthMonitor();

let mainWindow: BrowserWindow | null = null;
/** Stops runs, folder tasks, installs and web apps. Set once the handlers exist. */
let stopEverything: (() => Promise<void>) | null = null;

function getWindow(): BrowserWindow | null {
  return mainWindow;
}

function canOpenExternally(url: string): boolean {
  return url.startsWith('https://') || url.startsWith('http://') || url.startsWith('mailto:');
}

function createWindow(): void {
  const savedWindow = configManager.getConfig().window;

  mainWindow = new BrowserWindow({
    width: savedWindow?.width ?? 1200,
    height: savedWindow?.height ?? 820,
    x: savedWindow?.x,
    y: savedWindow?.y,
    minWidth: 900,
    minHeight: 640,
    title: 'CLUI',
    backgroundColor: '#111213',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // Modern Electron sandboxes support both ipcRenderer and the
      // webUtils.getPathForFile call used in the preload script.
      sandbox: true,
    },
  });

  // Deny-by-default permission prompts (geolocation, notifications, camera…).
  // The one exception is the microphone, for the voice assistant: audio only,
  // and only for the app's own top-level page (never embedded web views).
  mainWindow.webContents.session.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(
      permission === 'clipboard-sanitized-write' ||
      isMicrophoneRequestFromApp(permission, details, wc === mainWindow?.webContents),
    );
  });

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
    // DevTools stay closed unless asked for (View → Toggle Developer Tools,
    // or start with CLUI_DEVTOOLS=1).
    if (process.env.CLUI_DEVTOOLS === '1') mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(
      path.join(__dirname, '../../renderer/dist/index.html'),
    );
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (canOpenExternally(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const currentUrl = mainWindow?.webContents.getURL();
    if (url === currentUrl) return;
    event.preventDefault();
    if (canOpenExternally(url)) {
      void shell.openExternal(url);
    }
  });

  // Save window bounds on close
  mainWindow.on('close', () => {
    if (mainWindow) {
      const { width, height, x, y } = mainWindow.getBounds();
      // Not worth keeping the window open for: the settings file may be unreadable.
      try { configManager.setConfig({ window: { width, height, x, y } }); } catch { /* keep the old size */ }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/** Tell the window whether Docker runs, for as long as there is a window. */
function watchDocker(): void {
  healthMonitor.start((running, version) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      const event: DockerStatusEvent = { running, version };
      win.webContents.send(IPCChannel.DOCKER_STATUS, event);
    }
  });
}

/**
 * One-time migration: copy ~/.gui-bridge/ → app userData dir if userData is empty.
 * Runs silently — any failure is ignored to avoid blocking app startup.
 *
 * The legacy directory predates API-key encryption, so its config.json may
 * contain plaintext keys. After copying, the legacy config is deleted and the
 * migrated copy is restricted to owner-only permissions immediately (it would
 * otherwise stay world-readable until the user's next settings change).
 */
function migrateOldDataIfNeeded(): void {
  try {
    const oldDir = path.join(os.homedir(), '.gui-bridge');
    const newDir = getUserDataDir();

    if (!fs.existsSync(oldDir)) return;
    if (fs.existsSync(path.join(newDir, 'projects')) || fs.existsSync(path.join(newDir, 'config.json'))) {
      // Migration already happened — make sure no plaintext copy lingers.
      removeLegacyConfig(oldDir);
      return;
    }

    fs.mkdirSync(newDir, { recursive: true });
    fs.cpSync(oldDir, newDir, { recursive: true });
    try {
      fs.chmodSync(path.join(newDir, 'config.json'), 0o600);
    } catch {
      // Non-POSIX filesystem — best effort.
    }
    removeLegacyConfig(oldDir);
  } catch {
    // Migration failure is non-fatal — app continues with fresh data dir
  }
}

function removeLegacyConfig(oldDir: string): void {
  try {
    fs.rmSync(path.join(oldDir, 'config.json'), { force: true });
  } catch {
    // Best effort.
  }
}

// One CLUI at a time: opening it again brings the existing window forward.
// (The lock is per data folder, so a test copy with its own folder still runs.)
const isFirstInstance = app.requestSingleInstanceLock();
if (!isFirstInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
}

app.whenReady().then(() => {
  if (!isFirstInstance) return;
  // Development only: show CLUI's icon in the Dock instead of Electron's.
  if (isDev && process.platform === 'darwin') {
    const devIcon = path.join(app.getAppPath(), 'build', 'icon.png');
    if (fs.existsSync(devIcon)) app.dock?.setIcon(devIcon);
  }

  migrateOldDataIfNeeded();
  void errorLogger.getAll();
  stopEverything = registerIpcHandlers(getWindow);
  registerAssistantHandlers(getWindow);
  registerOpenRouterAuthHandlers(getWindow);
  buildAppMenu(getWindow);
  createWindow();

  watchDocker();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length > 0) return;
    createWindow();
    watchDocker();
  });
});

app.on('window-all-closed', () => {
  healthMonitor.stop();
  if (process.platform !== 'darwin') app.quit();
});

// Programs CLUI started must not outlive it. Give them a moment to stop, then
// quit in any case.
const QUIT_GRACE_MS = 3_000;
app.on('will-quit', (event) => {
  const stop = stopEverything;
  if (!stop) return;
  stopEverything = null;
  event.preventDefault();
  // exit(), not quit(): the windows are closed and saved by now, and a second
  // quit() after holding this event back is ignored, so CLUI would never end.
  void Promise.race([
    stop().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, QUIT_GRACE_MS)),
  ]).finally(() => app.exit());
});
