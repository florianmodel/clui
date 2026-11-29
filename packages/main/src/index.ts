import { app, BrowserWindow, shell } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { registerIpcHandlers } from './ipc/index.js';
import { registerExportHandlers } from './ipc/export-handlers.js';
import { registerSourceBuildHandlers } from './ipc/source-build-handlers.js';
import { registerAssistantHandlers } from './ipc/assistant-handlers.js';
import { isMicrophoneRequestFromApp } from './ipc/security.js';
import { WindowsBuildService } from './builds/WindowsBuildService.js';
import { BuildSettingsStore } from './builds/BuildSettingsStore.js';
import { ArtifactExportService } from './artifacts/ArtifactExportService.js';
import { buildAppMenu } from './menu.js';
import { configManager } from './config/ConfigManager.js';
import { IPCChannel } from '@gui-bridge/shared';
import type { DockerStatusEvent } from '@gui-bridge/shared';
import { DockerHealthMonitor } from './docker/DockerHealthMonitor.js';
import { getUserDataDir, getExportsDir } from './paths.js';

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;
const healthMonitor = new DockerHealthMonitor();

let mainWindow: BrowserWindow | null = null;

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
    mainWindow.webContents.openDevTools();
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
      const bounds = mainWindow.getBounds();
      configManager.setConfig({
        window: {
          width: bounds.width,
          height: bounds.height,
          x: bounds.x,
          y: bounds.y,
        },
      });
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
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

app.whenReady().then(() => {
  migrateOldDataIfNeeded();
  registerIpcHandlers(getWindow);
  registerAssistantHandlers(getWindow);
  const exportService = new ArtifactExportService(getExportsDir(), undefined, (job) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send(IPCChannel.EXPORT_PROGRESS, job);
  });
  registerExportHandlers(getWindow, exportService);
  registerSourceBuildHandlers(getWindow, new WindowsBuildService(
    path.join(getUserDataDir(), 'source-build-jobs'),
    new BuildSettingsStore(path.join(getUserDataDir(), 'source-build-settings.json')),
  ));
  app.once('before-quit', () => exportService.shutdown());
  buildAppMenu(getWindow);
  createWindow();

  // Start continuous Docker health monitoring
  healthMonitor.start((running, version) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      const event: DockerStatusEvent = { running, version };
      win.webContents.send(IPCChannel.DOCKER_STATUS, event);
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  healthMonitor.stop();
  if (process.platform !== 'darwin') app.quit();
});
