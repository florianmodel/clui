import * as fs from 'fs';
import * as path from 'path';
import { isDeepStrictEqual } from 'node:util';
import { CATALOG_JOBS, type Workflow } from '@gui-bridge/shared';
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron';

/** Only the trusted top-level renderer may invoke security-sensitive IPC. */
export function assertMainFrameSender(event: IpcMainInvokeEvent, win: BrowserWindow | null): void {
  if (!win || win.isDestroyed() || event.sender !== win.webContents ||
      !event.senderFrame || event.senderFrame !== win.webContents.mainFrame) {
    throw new Error('Requests must come from the CLUI window.');
  }
}

/**
 * ipcMain for channels only the CLUI window may use. Every handler registered
 * through it rejects other senders before its own code runs, so a new channel
 * cannot forget the check. Handlers that wait for something still check again.
 */
export function windowOnlyIpc(ipc: Pick<IpcMain, 'handle'>, getWindow: () => BrowserWindow | null): Pick<IpcMain, 'handle'> {
  return {
    handle: (channel, listener) => ipc.handle(channel, (event, ...args) => {
      assertMainFrameSender(event, getWindow());
      return listener(event, ...args);
    }),
  };
}

/** Send to a window that may have closed since the work started: then there is no one to tell. */
export function sendToWindow(win: BrowserWindow | null | undefined, channel: string, payload: unknown): void {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, payload);
}

/** Whether this is one of CLUI's own jobs, with its command unchanged. */
export function isBuiltInJob(workflow: Pick<Workflow, 'id' | 'execute'>): boolean {
  return CATALOG_JOBS.some((job) => job.workflow.id === workflow.id && isDeepStrictEqual(job.workflow.execute, workflow.execute));
}

/**
 * Which runs need the consent sheet on top of the click on the job's button.
 * The click is enough when a sandbox or container limits the job. Without one
 * (native runs on Linux and Windows) a job a model or the registry wrote asks.
 */
export function runNeedsConsent(run: { dangerous: boolean; executorName: string; sandboxed: boolean; builtIn: boolean }): boolean {
  return run.dangerous || (run.executorName === 'Native' && !run.sandboxed && !run.builtIn);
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

function baseName(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '');
  return trimmed.split(/[\\/]/).pop() || trimmed;
}

function joinNames(names: string[]): string {
  const unique = Array.from(new Set(names));
  if (unique.length <= 2) return unique.join(' and ');
  return `${unique[0]}, ${unique[1]} and ${unique.length - 2} more`;
}

/** Plain-language summary of what a run reads and writes ("CLUI will read a.mp4 and save the result to Desktop."). */
export function summarizeRunPaths(reads: string[], writes: string[]): string | null {
  return summarizePaths([...reads.map((p) => `  • Read: ${p}`), ...writes.map((p) => `  • Write: ${p}`)]);
}

/** Plain-language summary derived from the "  • Read: x" / "  • Write: y" lines. */
function summarizePaths(pathLines: string[]): string | null {
  const reads: string[] = [];
  const writes: string[] = [];
  for (const line of pathLines) {
    const match = /^\s*•\s*(Read|Write):\s*(.+)$/.exec(line);
    if (!match) return null;
    (match[1] === 'Read' ? reads : writes).push(baseName(match[2].trim()));
  }
  if (reads.length === 0 && writes.length === 0) return null;
  const parts: string[] = [];
  if (reads.length > 0) parts.push(`read ${joinNames(reads)}`);
  if (writes.length > 0) parts.push(`${reads.length > 0 ? 'save the result to' : 'write to'} ${joinNames(writes)}`);
  return `CLUI will ${parts.join(' and ')}.`;
}

/**
 * The job name comes from an untrusted schema: drop control and bidi
 * characters (they can reorder or hide text) and cap the length.
 */
export function displayJobName(name: string): string {
  const clean = Array.from(name).filter((character) => {
    const codePoint = character.codePointAt(0)!;
    return !(codePoint <= 0x1f || codePoint === 0x7f || codePoint === 0x200e || codePoint === 0x200f ||
      (codePoint >= 0x202a && codePoint <= 0x202e) || (codePoint >= 0x2066 && codePoint <= 0x2069));
  }).join('').replace(/\s+/g, ' ').trim();
  const chars = Array.from(clean);
  return chars.length > 60 ? `${chars.slice(0, 59).join('').trimEnd()}\u2026` : clean;
}

/** "Convert Video" → "Convert video"; acronyms and mixed case stay ("PDF", "yt-dlp"). */
export function sentenceCaseName(name: string): string {
  return name.split(' ').map((word, i) => (i > 0 && /^[A-Z][a-z]+$/.test(word) ? word.toLowerCase() : word)).join(' ');
}

export async function confirmExecutionConsent(
  event: IpcMainInvokeEvent,
  getWindow: () => BrowserWindow | null,
  details: {
    executorName: string;
    workflowName: string;
    command: string;
    pathLines: string[];
    /** Support tier of the project, when known. */
    supportTier?: string;
    /** True when the workflow matched the dangerous-shell heuristic. */
    dangerous?: boolean;
    /** True when CLUI changed how this job runs after an earlier attempt. */
    changed?: boolean;
    /** True when neither a sandbox nor a container limits the run. */
    unsealed?: boolean;
  },
  /** Presents the consent: the main-owned consent sheet in the app, a stub in tests. */
  showMessageBox: (window: BrowserWindow, options: Electron.MessageBoxOptions) => Promise<{ response: number }>,
): Promise<boolean> {
  const win = getWindow();
  assertMainFrameSender(event, win);
  if (!win) throw new Error('Workflow execution could not be confirmed.');
  const pathText = details.pathLines.length > 0 ? `\n\nSelected paths:\n${details.pathLines.join('\n')}` : '';
  const native = details.executorName === 'Native';
  const dangerous = details.dangerous === true;
  const summary = summarizePaths(details.pathLines);
  const name = sentenceCaseName(displayJobName(details.workflowName));
  const untested = details.supportTier === 'experimental' || details.supportTier === 'unsupported';

  let message: string;
  if (dangerous) {
    message = `“${name}” contains powerful shell commands (for example file deletion or network access).`;
  } else if (summary) {
    message = summary;
  } else if (native) {
    message = 'It will run directly on your Mac.';
  } else if (details.pathLines.length > 0) {
    message = 'It will access the selected files and folders.';
  } else {
    message = 'It will run on your computer.';
  }
  if (details.unsealed) message += ' No sandbox limits it here, so it can reach your other files.';
  if (untested) message += " CLUI hasn't tested this tool yet.";
  if (details.changed) message += ' CLUI changed how this runs after the last attempt.';

  const where = details.unsealed ? 'directly on your computer' : native ? 'directly on your Mac' : 'inside its local container';
  const result = await showMessageBox(win, {
    type: dangerous ? 'warning' : 'question',
    title: dangerous ? 'Powerful shell command' : `${name}?`,
    message,
    detail: `It will run with your user permissions ${where}:\n\n${details.command}${pathText}`,
    // Button labels are fixed: the workflow name comes from an untrusted schema
    // and must never be able to impersonate "Cancel".
    buttons: [dangerous ? 'Run anyway' : 'Continue', 'Cancel'], defaultId: 1, cancelId: 1,
  });
  assertMainFrameSender(event, getWindow());
  return result.response === 0;
}

/**
 * Extensions macOS would run, install, or hand to an interpreter when the item
 * is opened with its default app, plus link files that can point at one.
 */
const LAUNCHING_EXTENSIONS = new Set([
  '.app', '.appex', '.bundle', '.plugin', '.prefpane', '.saver', '.kext', '.action', '.workflow',
  '.command', '.tool', '.terminal', '.sh', '.bash', '.zsh', '.csh', '.ksh', '.fish',
  '.py', '.pyw', '.pl', '.rb', '.php', '.js', '.jar', '.scpt', '.scptd', '.applescript',
  '.pkg', '.mpkg', '.fileloc', '.webloc', '.inetloc', '.url', '.desktop', '.exe', '.bat', '.cmd', '.msi',
]);

/**
 * Whether a renderer-supplied path may be handed to the system's "open":
 * documents and plain folders yes; apps, scripts, installers, link files and
 * anything marked executable no. Symlinks are judged by what they point to.
 */
export function isSafeToOpen(target: unknown): boolean {
  if (typeof target !== 'string' || target.includes('\0') || !path.isAbsolute(target)) return false;
  let real: string;
  let stats: fs.Stats;
  try {
    real = fs.realpathSync(target);
    stats = fs.statSync(real);
  } catch {
    return false;
  }
  for (const name of [target, real]) {
    if (LAUNCHING_EXTENSIONS.has(path.extname(name).toLowerCase())) return false;
  }
  if (stats.isDirectory()) return true;
  return stats.isFile() && (stats.mode & 0o111) === 0;
}
