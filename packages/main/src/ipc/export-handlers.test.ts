import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { IPCChannel, type ExportJob } from '@gui-bridge/shared';

const mocks = vi.hoisted(() => ({ handlers: new Map<string, (event: unknown, request?: unknown) => Promise<unknown>>(), saveDialog: vi.fn() }));
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (event: unknown, req: unknown) => Promise<unknown>) => mocks.handlers.set(channel, handler) },
  dialog: { showSaveDialog: mocks.saveDialog },
}));
import { registerExportHandlers } from './export-handlers.js';

describe('export IPC authorization', () => {
  const mainFrame = {};
  const webContents = { mainFrame };
  const win = { isDestroyed: () => false, webContents } as unknown as BrowserWindow;
  const event = { sender: webContents, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  const job = { jobId: 'job', state: 'complete', candidate: { assetName: 'tool.exe', format: 'exe' } } as ExportJob;
  const service = { inspect: vi.fn(), start: vi.fn(), get: vi.fn(() => job), list: vi.fn(() => []), cancel: vi.fn(), save: vi.fn() };
  const invoke = (channel: IPCChannel, req?: unknown, sender: unknown = event) => mocks.handlers.get(channel)!(sender, req);
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    registerExportHandlers(() => win, service);
  });

  it('rejects guest views and child frames before touching the service', async () => {
    expect(await invoke(IPCChannel.EXPORT_START, { candidateId: 'x' }, { sender: {}, senderFrame: mainFrame })).toMatchObject({ ok: false });
    expect(await invoke(IPCChannel.EXPORT_START, { candidateId: 'x' }, { sender: webContents, senderFrame: {} })).toMatchObject({ ok: false });
    expect(service.start).not.toHaveBeenCalled();
  });

  it('rejects malformed runtime input despite TypeScript types', async () => {
    for (const request of [null, [], {}, { candidateId: '../bad' + 'a'.repeat(512) }, { candidateId: 12 }]) {
      expect(await invoke(IPCChannel.EXPORT_START, request)).toMatchObject({ ok: false });
    }
    expect(service.start).not.toHaveBeenCalled();
  });

  it('does not accept a renderer-selected save destination', async () => {
    mocks.saveDialog.mockResolvedValue({ canceled: false, filePath: '/approved/tool.exe' });
    expect(await invoke(IPCChannel.EXPORT_SAVE, { jobId: 'job', destination: '/unapproved/overwrite' })).toMatchObject({ ok: true });
    expect(service.save).toHaveBeenCalledExactlyOnceWith('job', '/approved/tool.exe');
  });

  it('does not save after a canceled dialog', async () => {
    mocks.saveDialog.mockResolvedValue({ canceled: true });
    expect(await invoke(IPCChannel.EXPORT_SAVE, { jobId: 'job' })).toEqual({ ok: true, canceled: true });
    expect(service.save).not.toHaveBeenCalled();
  });

  it('prevents overlapping save dialogs for the same job', async () => {
    let finish!: (result: { canceled: boolean }) => void;
    mocks.saveDialog.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const first = invoke(IPCChannel.EXPORT_SAVE, { jobId: 'job' });
    expect(await invoke(IPCChannel.EXPORT_SAVE, { jobId: 'job' })).toMatchObject({ ok: false });
    finish({ canceled: true });
    await first;
    expect(mocks.saveDialog).toHaveBeenCalledTimes(1);
  });
});
