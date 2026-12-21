import { ipcMain as electronIpc, type BrowserWindow } from 'electron';
import { createIpcContext } from './context.js';
import { registerAppHandlers } from './app-handlers.js';
import { registerConfigHandlers } from './config-handlers.js';
import { registerDiscoveryHandlers } from './discovery-handlers.js';
import { registerFileHandlers } from './file-handlers.js';
import { registerFolderHandlers } from './folder-handlers.js';
import { registerProjectHandlers } from './project-handlers.js';
import { registerRunControlHandlers } from './run-control-handlers.js';
import { registerRunHandlers } from './run-handlers.js';
import { registerSchemaHandlers } from './schema-handlers.js';
import { registerWebViewHandlers } from './web-view-handlers.js';
import { windowOnlyIpc } from './security.js';

/** Registers the handlers. Call the result when quitting: it stops what CLUI started. */
export function registerIpcHandlers(getWindow: () => BrowserWindow | null): () => Promise<void> {
  const ipcMain = windowOnlyIpc(electronIpc, getWindow);
  const context = createIpcContext(ipcMain, getWindow);
  const { projectManager, repairInstall, state } = context;

  registerAppHandlers(context);
  registerConfigHandlers(context);
  registerSchemaHandlers(context);
  registerRunControlHandlers(context);
  registerRunHandlers(context);
  registerFileHandlers(context);
  registerFolderHandlers(context);
  const { detachWebView } = registerWebViewHandlers(context);
  registerProjectHandlers(context, detachWebView);
  registerDiscoveryHandlers(context);

  return async () => {
    projectManager.stopAllWebApps();
    projectManager.cancelAllInstallations();
    repairInstall.cancelAll();
    const run = state.activeRun;
    run?.cancel();
    await Promise.all([state.activeFolderRunner?.cancel(), run && runEnded(() => state.activeRun === run)]);
  };
}

/** Waits until a cancelled run has stopped its tool and cleaned up. */
async function runEnded(active: () => boolean): Promise<void> {
  while (active()) await new Promise((resolve) => setTimeout(resolve, 25));
}
