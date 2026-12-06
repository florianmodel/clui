import { ipcMain, shell, type BrowserWindow } from 'electron';
import { IPCChannel, type OpenRouterSignInResult, type OpenRouterSignInStatus } from '@gui-bridge/shared';
import { configManager } from '../config/ConfigManager.js';
import { OPENROUTER_AUTH_URL, OpenRouterAuth } from '../config/OpenRouterAuth.js';
import { assertMainFrameSender } from './security.js';

/** "Sign in with OpenRouter": the key goes straight from OpenRouter into the encrypted config, never over IPC. */
export function registerOpenRouterAuthHandlers(getWindow: () => BrowserWindow | null): void {
  const auth = new OpenRouterAuth({
    openExternal: async (url) => {
      if (!url.startsWith(`${OPENROUTER_AUTH_URL}?`)) throw new Error('Unexpected sign-in address.');
      await shell.openExternal(url);
    },
    // setConfig merges, so a chosen OpenRouter model is kept.
    saveKey: (key) => configManager.setConfig({ openrouterApiKey: key, llmProvider: 'openrouter', mockMode: false }),
    focusWindow: () => {
      const win = getWindow();
      if (!win || win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    },
  });

  ipcMain.handle(IPCChannel.OPENROUTER_SIGN_IN_START, async (event): Promise<OpenRouterSignInResult> => {
    try {
      assertMainFrameSender(event, getWindow());
      return await auth.start();
    } catch (error: unknown) {
      return { ok: false, error: error instanceof Error ? error.message : 'Sign-in failed. Please try again.' };
    }
  });

  ipcMain.handle(IPCChannel.OPENROUTER_SIGN_IN_CANCEL, (event): OpenRouterSignInStatus => {
    assertMainFrameSender(event, getWindow());
    auth.cancel();
    return { waiting: false };
  });

  ipcMain.handle(IPCChannel.OPENROUTER_SIGN_IN_STATUS, (event): OpenRouterSignInStatus => {
    assertMainFrameSender(event, getWindow());
    return { waiting: auth.isWaiting() };
  });
}
