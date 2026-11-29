import { ipcMain, dialog, shell, type BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { IPCChannel, type SourceBuildConfigureRequest, type SourceBuildRequest } from '@gui-bridge/shared';
import type { WindowsBuildService } from '../builds/WindowsBuildService.js';
import { WINDOWS_BUILD_WORKFLOW } from '../builds/workflow-template.js';
import { assertExportSender } from './export-handlers.js';

function request(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid build request.');
  return value as Record<string, unknown>;
}

function jobId(value: unknown): string {
  const id = request(value).jobId;
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid build job.');
  return id;
}

export function registerSourceBuildHandlers(getWindow: () => BrowserWindow | null, service: WindowsBuildService): void {
  let savingWorkflow = false;
  const register = (channel: IPCChannel, action: (req: unknown, win: BrowserWindow) => unknown) => {
    ipcMain.handle(channel, async (event, req: unknown) => {
      try {
        const win = getWindow();
        assertExportSender(event, win);
        return await action(req, win!);
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : 'Build request failed.',
          ...(channel === IPCChannel.SOURCE_BUILD_LIST ? { jobs: [] } : {}) };
      }
    });
  };
  register(IPCChannel.SOURCE_BUILD_SETTINGS, () => ({ ok: true, settings: service.settings() ?? { repository: '', ref: 'main', hasToken: false } }));
  register(IPCChannel.SOURCE_BUILD_CONFIGURE, (req) => {
    const input = request(req);
    if (typeof input.repository !== 'string' || typeof input.ref !== 'string' ||
        (input.token !== undefined && (typeof input.token !== 'string' || input.token.length > 1024))) throw new Error('Invalid build settings.');
    return { ok: true, settings: service.configure(input as unknown as SourceBuildConfigureRequest) };
  });
  register(IPCChannel.SOURCE_BUILD_START, async (req, win) => {
    const input = request(req);
    if (!['yt-dlp', 'fzf'].includes(String(input.recipe)) || typeof input.commit !== 'string' || !/^[a-f0-9]{40}$/i.test(input.commit)) throw new Error('Select a supported recipe and exact source commit.');
    const config = service.settings();
    if (!config?.hasToken) throw new Error('Configure your build repository and token first.');
    const confirmation = await dialog.showMessageBox(win, {
      type: 'warning', title: 'Build on GitHub',
      message: `Build ${input.recipe} using ${config.repository}?`,
      detail: `This runs third-party source code on a GitHub-hosted Windows runner and uses your account’s Actions allowance.\n\nSource commit: ${input.commit}\nWorkflow ref: ${config.ref}\n\nUse a dedicated build repository without secrets or signing credentials.`,
      buttons: ['Build on GitHub', 'Cancel'], defaultId: 1, cancelId: 1,
    });
    if (confirmation.response !== 0) return { ok: false, error: 'Build canceled before dispatch.' };
    // Settings may have changed while the native dialog was open.
    const current = service.settings();
    if (current?.repository !== config.repository || current.ref !== config.ref) throw new Error('Build settings changed; start the build again.');
    return { ok: true, job: await service.start(input as unknown as SourceBuildRequest) };
  });
  register(IPCChannel.SOURCE_BUILD_LIST, () => ({ ok: true, jobs: service.list() }));
  register(IPCChannel.SOURCE_BUILD_REFRESH, async (req) => ({ ok: true, job: await service.refresh(jobId(req)) }));
  register(IPCChannel.SOURCE_BUILD_CANCEL, async (req) => ({ ok: true, job: await service.cancel(jobId(req)) }));
  register(IPCChannel.SOURCE_BUILD_OPEN_RUN, async (req) => { await shell.openExternal(service.getRunUrl(jobId(req))); return { ok: true }; });
  register(IPCChannel.SOURCE_BUILD_SAVE_WORKFLOW, async (_req, win) => {
    if (savingWorkflow) throw new Error('A workflow save dialog is already open.');
    savingWorkflow = true;
    let temporary: string | undefined;
    try {
      const result = await dialog.showSaveDialog(win, { title: 'Save build workflow', defaultPath: 'clui-windows-build.yml', filters: [{ name: 'GitHub Actions workflow', extensions: ['yml'] }] });
      if (result.canceled || !result.filePath) return { ok: true, canceled: true };
      const stat = await fs.lstat(result.filePath).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return null; });
      if (stat && !stat.isFile()) throw new Error('Choose a regular file for the workflow.');
      temporary = `${result.filePath}.${randomUUID()}.tmp`;
      await fs.writeFile(temporary, WINDOWS_BUILD_WORKFLOW, { flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, result.filePath);
      return { ok: true, filePath: result.filePath };
    } finally {
      if (temporary) await fs.unlink(temporary).catch(() => {});
      savingWorkflow = false;
    }
  });
}
