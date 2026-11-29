import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import type { WindowsBuildService } from '../builds/WindowsBuildService.js';
import { IPCChannel } from '@gui-bridge/shared';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, request?: unknown) => Promise<unknown>>(),
  confirm: vi.fn(), open: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, callback: (event: unknown, req?: unknown) => Promise<unknown>) => mocks.handlers.set(channel, callback) },
  dialog: { showMessageBox: mocks.confirm }, shell: { openExternal: mocks.open },
}));
import { registerSourceBuildHandlers } from './source-build-handlers.js';

describe('source build IPC', () => {
  const mainFrame = {};
  const webContents = { mainFrame };
  const win = { isDestroyed: () => false, webContents } as unknown as BrowserWindow;
  const event = { sender: webContents, senderFrame: mainFrame };
  const settings = { repository: 'owner/builds', ref: 'v1', hasToken: true };
  const service = { settings: vi.fn(() => settings), configure: vi.fn(), start: vi.fn(), list: vi.fn(), refresh: vi.fn(), cancel: vi.fn(), getRunUrl: vi.fn() };
  const invoke = (channel: IPCChannel, req?: unknown, sender: unknown = event) => mocks.handlers.get(channel)!(sender, req);
  beforeEach(() => {
    vi.clearAllMocks(); mocks.handlers.clear();
    registerSourceBuildHandlers(() => win, service as unknown as WindowsBuildService);
  });
  it('requires native confirmation before dispatch even from the main renderer', async () => {
    mocks.confirm.mockResolvedValue({ response: 1 });
    expect(await invoke(IPCChannel.SOURCE_BUILD_START, { recipe: 'fzf', commit: 'a'.repeat(40) })).toMatchObject({ ok: false });
    expect(service.start).not.toHaveBeenCalled();
  });
  it('rejects script payloads and guest frames before showing a dialog', async () => {
    expect(await invoke(IPCChannel.SOURCE_BUILD_START, { recipe: 'fzf', commit: 'main; whoami' })).toMatchObject({ ok: false });
    expect(await invoke(IPCChannel.SOURCE_BUILD_START, { recipe: 'fzf', commit: 'a'.repeat(40) }, { sender: {}, senderFrame: mainFrame })).toMatchObject({ ok: false });
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(service.start).not.toHaveBeenCalled();
  });
  it('does not dispatch to changed settings after confirmation', async () => {
    mocks.confirm.mockResolvedValue({ response: 0 });
    service.settings.mockReturnValueOnce(settings).mockReturnValueOnce({ ...settings, repository: 'other/builds' });
    expect(await invoke(IPCChannel.SOURCE_BUILD_START, { recipe: 'fzf', commit: 'a'.repeat(40) })).toMatchObject({ ok: false });
    expect(service.start).not.toHaveBeenCalled();
  });
});
