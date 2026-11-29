import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';

/** Only the trusted top-level renderer may invoke security-sensitive IPC. */
export function assertMainFrameSender(event: IpcMainInvokeEvent, win: BrowserWindow | null): void {
  if (!win || win.isDestroyed() || event.sender !== win.webContents ||
      !event.senderFrame || event.senderFrame !== win.webContents.mainFrame) {
    throw new Error('Requests must come from the CLUI window.');
  }
}

/**
 * The only device permission CLUI grants: microphone audio for the voice
 * assistant, requested by the app window's own top-level page. Camera,
 * screen capture, combined audio+video, sub-frames and embedded web views
 * are all refused.
 */
export function isMicrophoneRequestFromApp(
  permission: string,
  details: { mediaTypes?: readonly string[]; isMainFrame?: boolean } | undefined,
  isAppWindow: boolean,
): boolean {
  if (!isAppWindow || permission !== 'media' || details?.isMainFrame !== true) return false;
  const types = details.mediaTypes ?? [];
  return types.length === 1 && types[0] === 'audio';
}

/** Legacy low-level execution accepts arbitrary commands and host mounts. */
export function rejectLegacyLowLevelExecution(): never {
  throw new Error('Low-level Docker execution is unavailable; run a validated workflow instead.');
}

/** File copying must be performed by a main-owned workflow output operation. */
export function rejectUnmanagedFileCopy(): never {
  throw new Error('Unmanaged file copying is unavailable.');
}

export function requiresExecutionConsent(executorName: string, dangerous: boolean, hostPaths: string[]): boolean {
  return executorName === 'Native' || dangerous || hostPaths.length > 0;
}

export async function confirmExecutionConsent(
  event: IpcMainInvokeEvent,
  getWindow: () => BrowserWindow | null,
  details: { executorName: string; workflowName: string; command: string; pathLines: string[] },
  showMessageBox: (window: BrowserWindow, options: Electron.MessageBoxOptions) => Promise<Electron.MessageBoxReturnValue>,
): Promise<boolean> {
  const win = getWindow();
  assertMainFrameSender(event, win);
  if (!win) throw new Error('Workflow execution could not be confirmed.');
  const pathText = details.pathLines.length > 0 ? `\n\nSelected paths:\n${details.pathLines.join('\n')}` : '';
  const native = details.executorName === 'Native';
  const result = await showMessageBox(win, {
    type: 'warning',
    title: native ? 'Run workflow on this Mac?' : details.pathLines.length > 0 ? 'Allow access to selected paths?' : 'Powerful shell command',
    message: native
      ? `“${details.workflowName}” will run directly on your Mac.`
      : details.pathLines.length > 0
        ? `“${details.workflowName}” will access the selected paths.`
        : `“${details.workflowName}” contains powerful shell commands (for example file deletion or network access).`,
    detail: `It will run with your user permissions${native ? ' directly on your Mac' : ' inside its local container'}:\n\n${details.command}${pathText}`,
    buttons: ['Run anyway', 'Cancel'], defaultId: 1, cancelId: 1,
  });
  assertMainFrameSender(event, getWindow());
  return result.response === 0;
}
