import { ipcMain, dialog, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { IPCChannel, type ExportJob } from '@gui-bridge/shared';
import type { ArtifactExportService } from '../artifacts/ArtifactExportService.js';

type ExportService = Pick<ArtifactExportService, 'inspect' | 'start' | 'get' | 'list' | 'cancel' | 'save'>;

function field(request: unknown, key: string): string {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('Invalid export request.');
  const value = (request as Record<string, unknown>)[key];
  if (typeof value !== 'string' || !value.trim() || value.length > 512) throw new Error(`Invalid ${key}.`);
  return value;
}

/** Only the trusted app's top-level renderer may access export jobs. */
export function assertExportSender(event: IpcMainInvokeEvent, win: BrowserWindow | null): void {
  if (!win || win.isDestroyed() || event.sender !== win.webContents ||
      !event.senderFrame || event.senderFrame !== win.webContents.mainFrame) {
    throw new Error('Export requests must come from the CLUI window.');
  }
}

export function registerExportHandlers(getWindow: () => BrowserWindow | null, service: ExportService): void {
  const pendingSaves = new Set<string>();
  const register = (channel: IPCChannel, action: (request: unknown, win: BrowserWindow) => unknown) => {
    ipcMain.handle(channel, async (event, request: unknown) => {
      try {
        const win = getWindow();
        assertExportSender(event, win);
        return await action(request, win!);
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : 'Export failed.',
          ...(channel === IPCChannel.EXPORT_LIST ? { jobs: [] } : {}) };
      }
    });
  };
  register(IPCChannel.EXPORT_INSPECT, async (req) => ({ ok: true, candidate: await service.inspect(field(req, 'repository')) }));
  register(IPCChannel.EXPORT_START, (req) => ({ ok: true, job: service.start(field(req, 'candidateId')) }));
  register(IPCChannel.EXPORT_GET, (req) => ({ ok: true, job: service.get(field(req, 'jobId')) }));
  register(IPCChannel.EXPORT_LIST, () => ({ ok: true, jobs: service.list() }));
  register(IPCChannel.EXPORT_CANCEL, (req) => ({ ok: true, job: service.cancel(field(req, 'jobId')) }));
  register(IPCChannel.EXPORT_SAVE, async (req, win) => {
    const jobId = field(req, 'jobId');
    if (pendingSaves.has(jobId)) throw new Error('A save dialog is already open for this export.');
    const job: ExportJob = service.get(jobId);
    if (job.state !== 'complete') throw new Error('Wait for the export to complete before saving it.');
    pendingSaves.add(jobId);
    try {
      const result = await dialog.showSaveDialog(win, {
        title: 'Save Windows executable',
        defaultPath: job.candidate.assetName,
        filters: [{ name: job.candidate.format === 'zip' ? 'Portable Windows bundle' : 'Windows executable', extensions: [job.candidate.format] }],
      });
      if (result.canceled || !result.filePath) return { ok: true, canceled: true };
      await service.save(jobId, result.filePath);
      return { ok: true, filePath: result.filePath };
    } finally {
      pendingSaves.delete(jobId);
    }
  });
}
