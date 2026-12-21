import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { IPCChannel } from '@gui-bridge/shared';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

const mock = vi.hoisted(() => ({ root: '', registered: [] as Array<[string, Handler]> }));

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, listener: Handler) => { mock.registered.push([channel, listener]); } },
  app: { getPath: () => mock.root, getAppPath: () => mock.root, getVersion: () => '0.0.0', getLocale: () => 'en', isPackaged: false },
  BrowserWindow: class {},
  WebContentsView: class {},
  Notification: class {},
  shell: {},
  dialog: {},
  clipboard: {},
  safeStorage: {},
  session: {},
}));

/** Every channel the handlers answer. A new channel is added here on purpose. */
const CHANNELS = [
  'APP_GET_PATH',
  'DOCKER_HEALTH',
  'NATIVE_CHECK_CAPABILITIES',
  'DOCKER_BUILD',
  'EXEC_RUN',
  'EXEC_CANCEL',
  'EXEC_DISCARD_SAVE',
  'EXEC_RETRY_SAVE',
  'FILE_PICK',
  'FILE_SAVE_PICK',
  'FILE_COPY',
  'FILE_SHOW_IN_FINDER',
  'SCHEMA_LOAD',
  'EXEC_PREVIEW',
  'EXEC_SCHEMA_RUN',
  'ANALYZER_RUN',
  'CONFIG_GET',
  'CONFIG_SET',
  'CONFIG_VALIDATE_KEY',
  'SCHEMA_GENERATE',
  'EXEC_AUTOFIX',
  'SCHEMA_SAVE',
  'SCHEMA_SAVE_FIXED_JOB',
  'GITHUB_SEARCH',
  'PROJECT_INSTALL',
  'PROJECT_INSTALL_CANCEL',
  'PROJECT_LIST',
  'PROJECT_GET',
  'PROJECT_ROLLBACK',
  'PROJECT_REMOVE',
  'PROJECT_OPEN_FOLDER',
  'PROJECT_LAUNCH',
  'PROJECT_WEB_ATTACH',
  'PROJECT_WEB_BOUNDS',
  'PROJECT_WEB_DETACH',
  'FILE_OPEN',
  'FILE_GET_INFO',
  'FILE_SCAN',
  'FILE_LIST_RECENTS',
  'FILE_APPLY_CHANGES',
  'APP_CONFIRM',
  'APP_CLIPBOARD_WRITE',
  'APP_NOTIFY',
  'APP_OPEN_EXTERNAL',
  'FOLDER_SCAN',
  'FOLDER_LIST_RECENTS',
  'FOLDER_RUN',
  'FOLDER_CANCEL',
  'PROJECT_IMPROVE',
  'PROJECT_GENERATE_UI',
  'WORKFLOW_ADD',
  'GITHUB_RECOMMEND',
  'PROJECT_GET_HISTORY',
  'PROJECT_CLEAR_HISTORY',
  'WORKFLOW_FILL',
  'PROJECT_CHECK_UPDATE',
  'ERROR_LOG_GET',
  'ERROR_LOG_CLEAR',
  'PROJECT_APPLY_UPDATE',
] as const;

beforeAll(async () => {
  mock.root = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-handlers-'));
  const { registerIpcHandlers } = await import('./handlers.js');
  const webContents = { mainFrame: {} };
  const window = { isDestroyed: () => false, webContents };
  registerIpcHandlers(() => window as never);
});

afterAll(() => {
  fs.rmSync(mock.root, { recursive: true, force: true });
});

describe('registerIpcHandlers', () => {
  it('registers each channel exactly once', () => {
    const channels = mock.registered.map(([channel]) => channel);
    expect(new Set(channels).size).toBe(channels.length);
    expect([...channels].sort()).toEqual(CHANNELS.map((name) => IPCChannel[name]).sort());
  });

  it('rejects a foreign sender on every channel', async () => {
    const foreign = { sender: {}, senderFrame: {} };
    for (const [channel, handler] of mock.registered) {
      await expect(async () => handler(foreign, {}), channel).rejects.toThrow('Requests must come from the CLUI window.');
    }
  });
});
