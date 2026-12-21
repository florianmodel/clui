import {
  IPCChannel,
  type FilePickRequest,
  type FilePickResponse,
  type FileSavePickRequest,
  type FileSavePickResponse,
  type FileCopyRequest,
  type FileGetInfoRequest,
  type FileGetInfoResponse,
  type FileInfo,
  type FileType,
  type FileScanRequest,
  type FileScanResponse,
  type FileListRecentsResponse,
  type FileApplyChangesRequest,
  type FileApplyChangesResponse,
} from '@gui-bridge/shared';

import { shell, dialog } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { FileContextService } from '../finder/index.js';
import { isSafeToOpen, rejectUnmanagedFileCopy } from './security.js';
import { recentFilesStore, resolveAppPath, type IpcContext } from './context.js';

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function categorizeFile(ext: string): FileType {
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico'].includes(ext)) return 'image';
  if (['.mp4', '.avi', '.mov', '.mkv', '.webm', '.m4v'].includes(ext)) return 'video';
  if (['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a'].includes(ext)) return 'audio';
  if (['.pdf', '.doc', '.docx', '.txt', '.md', '.rtf'].includes(ext)) return 'document';
  if (['.json', '.csv', '.tsv', '.xml', '.yaml', '.yml'].includes(ext)) return 'data';
  if (['.js', '.ts', '.py', '.rb', '.go', '.rs', '.sh'].includes(ext)) return 'data';
  return 'other';
}

/** Picking, showing, opening and looking at files. */
export function registerFileHandlers(ctx: IpcContext): void {
  const { ipcMain, getWindow, projectManager } = ctx;

  const fileContextService = new FileContextService({
    recentStore: recentFilesStore,
    listInstalledProjects: () => projectManager.listInstalled(),
  });

  // ── file:pick ──────────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.FILE_PICK,
    async (event, req: FilePickRequest): Promise<FilePickResponse> => {
      const win = getWindow();
      const options = {
        title: req.title,
        filters: req.filters,
        properties: req.properties ?? ['openFile'],
      };
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options);
      return { canceled: result.canceled, filePaths: result.filePaths };
    },
  );

  // ── file:savePick ──────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.FILE_SAVE_PICK,
    async (event, req: FileSavePickRequest): Promise<FileSavePickResponse> => {
      const win = getWindow();
      const options = {
        title: req.title,
        defaultPath: req.defaultPath,
        filters: req.filters,
      };
      const result = win
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showSaveDialog(options);
      return { canceled: result.canceled, filePath: result.filePath };
    },
  );

  // ── file:copy ──────────────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.FILE_COPY, async (_event, _req: FileCopyRequest): Promise<void> => {
    rejectUnmanagedFileCopy();
  });

  // ── file:showInFinder ──────────────────────────────────────────────────
  ipcMain.handle(IPCChannel.FILE_SHOW_IN_FINDER, async (event, filePath: string) => {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) return;
    if (fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
    } else if (isSafeToOpen(path.dirname(filePath))) {
      await shell.openPath(path.dirname(filePath));
    }
  });

  // ── file:open ──────────────────────────────────────────────────────────
  // Opens a document with its usual app. Anything that would launch code
  // (apps, scripts, executables) is refused: running things goes through
  // schema execution only.
  ipcMain.handle(IPCChannel.FILE_OPEN, async (event, filePath: string): Promise<void> => {
    // The one app CLUI starts on request: Docker Desktop, from Settings.
    const isDockerApp = process.platform === 'darwin' && filePath === '/Applications/Docker.app';
    if (!isDockerApp && !isSafeToOpen(filePath)) throw new Error('CLUI only opens documents and folders, not programs.');
    await shell.openPath(filePath);
  });

  // ── file:getInfo ───────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.FILE_GET_INFO,
    (event, req: FileGetInfoRequest): FileGetInfoResponse => {
      try {
        const stats = fs.statSync(req.filePath);
        const ext = path.extname(req.filePath).toLowerCase();
        const type = categorizeFile(ext);
        const previewable = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'].includes(ext);
        return {
          ok: true,
          info: {
            name: path.basename(req.filePath),
            path: req.filePath,
            size: stats.size,
            sizeLabel: formatFileSize(stats.size),
            extension: ext,
            type,
            previewable,
          } satisfies FileInfo,
        };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── file:scan ─────────────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.FILE_SCAN,
    (_event, req: FileScanRequest): FileScanResponse => {
      try {
        const filePath = resolveAppPath(req.filePath);
        const context = fileContextService.scan(filePath);
        return { ok: true, context };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );

  // ── file:listRecents ──────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.FILE_LIST_RECENTS,
    (): FileListRecentsResponse => {
      return { recents: fileContextService.listRecents() };
    },
  );

  // ── file:applyChanges ────────────────────────────────────────────────
  ipcMain.handle(
    IPCChannel.FILE_APPLY_CHANGES,
    (_event, req: FileApplyChangesRequest): FileApplyChangesResponse => {
      try {
        const filePath = resolveAppPath(req.filePath);
        const context = fileContextService.applyChanges(filePath, req.changes);
        return { ok: true, context };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, error: msg };
      }
    },
  );
}
