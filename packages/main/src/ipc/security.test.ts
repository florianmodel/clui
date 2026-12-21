import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { BrowserWindow } from 'electron';
import { CATALOG_JOBS } from '@gui-bridge/shared';
import { assertMainFrameSender, confirmExecutionConsent, isSafeToOpen, rejectLegacyLowLevelExecution, rejectUnmanagedFileCopy, requiresExecutionConsent, isBuiltInJob, runNeedsConsent, sendToWindow, summarizeRunPaths, windowOnlyIpc } from './security.js';

describe('IPC security guards', () => {
  const mainFrame = {};
  const webContents = { mainFrame };
  const win = { isDestroyed: () => false, webContents } as unknown as BrowserWindow;
  const event = { sender: webContents, senderFrame: mainFrame } as never;

  it('accepts only the live top-level CLUI renderer', () => {
    expect(() => assertMainFrameSender(event, win)).not.toThrow();
    expect(() => assertMainFrameSender({ sender: {}, senderFrame: mainFrame } as never, win)).toThrow();
    expect(() => assertMainFrameSender({ sender: webContents, senderFrame: {} } as never, win)).toThrow();
    expect(() => assertMainFrameSender(event, null)).toThrow();
  });

  it('rejects legacy arbitrary command and copy entry points', () => {
    expect(() => rejectLegacyLowLevelExecution()).toThrow(/validated workflow/);
    expect(() => rejectUnmanagedFileCopy()).toThrow(/Unmanaged/);
  });

  it('refuses other senders before a window-only handler runs', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const ipc = windowOnlyIpc({ handle: (channel: string, listener: never) => { handlers.set(channel, listener); } } as never, () => win);
    let ran = 0;
    ipc.handle('x', (_event, value: number) => { ran += value; return 'ok'; });
    expect(() => handlers.get('x')!({ sender: webContents, senderFrame: {} }, 1)).toThrow('CLUI window');
    expect(ran).toBe(0);
    expect(handlers.get('x')!(event, 2)).toBe('ok');
    expect(ran).toBe(2);
  });

  it('drops messages to a window that has closed', () => {
    const sent: unknown[] = [];
    const contents = { isDestroyed: () => false, send: (...args: unknown[]) => { sent.push(args); } };
    sendToWindow({ isDestroyed: () => false, webContents: contents } as never, 'x', 1);
    expect(sent).toEqual([['x', 1]]);
    const closed = { isDestroyed: () => true, get webContents(): never { throw new TypeError('Object has been destroyed'); } };
    expect(() => sendToWindow(closed as never, 'x', 1)).not.toThrow();
    expect(() => sendToWindow(null, 'x', 1)).not.toThrow();
  });

  it('asks before a model-written job that nothing limits', () => {
    const run = { dangerous: false, executorName: 'Native', sandboxed: false, builtIn: false };
    expect(runNeedsConsent(run)).toBe(true);
    expect(runNeedsConsent({ ...run, builtIn: true })).toBe(false);
    expect(runNeedsConsent({ ...run, sandboxed: true })).toBe(false);
    expect(runNeedsConsent({ ...run, executorName: 'Docker' })).toBe(false);
    expect(runNeedsConsent({ ...run, builtIn: true, sandboxed: true, dangerous: true })).toBe(true);
    const job = CATALOG_JOBS[0].workflow;
    expect(isBuiltInJob(structuredClone(job))).toBe(true);
    // A renderer cannot pass a changed command off as one of CLUI's own.
    expect(isBuiltInJob({ ...job, execute: { ...job.execute, args: ['--other'] } })).toBe(false);
  });

  it('requires consent for every native or host-path execution', () => {
    expect(requiresExecutionConsent('Native', false, [])).toBe(true);
    expect(requiresExecutionConsent('Docker', false, ['/tmp/input'])).toBe(true);
    expect(requiresExecutionConsent('Docker', true, [])).toBe(true);
    expect(requiresExecutionConsent('Docker', false, [])).toBe(false);
  });

  it('gates execution on the native response and rechecks a replaced frame', async () => {
    let acceptedOptions: Electron.MessageBoxOptions | undefined;
    const show = async (_window: BrowserWindow, options: Electron.MessageBoxOptions) => {
      acceptedOptions = options;
      return { response: 0, checkboxChecked: false };
    };
    expect(await confirmExecutionConsent(event, () => win, {
      executorName: 'Docker', workflowName: 'Convert', command: 'tool --input /tmp/in --output /tmp/out',
      pathLines: ['  • Read: /tmp/in', '  • Write: /tmp/out'],
    }, show)).toBe(true);
    expect(acceptedOptions?.detail).toContain('tool --input /tmp/in --output /tmp/out');
    expect(acceptedOptions?.detail).toContain('Read: /tmp/in');
    expect(acceptedOptions?.detail).toContain('Write: /tmp/out');

    expect(acceptedOptions?.title).toBe('Convert?');
    expect(acceptedOptions?.type).toBe('question');
    expect(acceptedOptions?.message).toBe('CLUI will read in and save the result to out.');
    expect(acceptedOptions?.detail).toContain('with your user permissions');
    expect(acceptedOptions?.buttons).toEqual(['Continue', 'Cancel']);
    expect(acceptedOptions?.defaultId).toBe(1);
    expect(acceptedOptions?.cancelId).toBe(1);

    await confirmExecutionConsent(event, () => win, {
      executorName: 'Docker', workflowName: 'Convert', command: 'tool',
      pathLines: ['  • Read: C:\\Users\\me\\clip.mp4', '  • Write: C:\\Users\\me\\Desktop'], supportTier: 'experimental',
    }, show);
    expect(acceptedOptions?.message).toBe("CLUI will read clip.mp4 and save the result to Desktop. CLUI hasn't tested this tool yet.");

    await confirmExecutionConsent(event, () => win, {
      executorName: 'Docker', workflowName: 'Clean up', command: 'rm -rf x', pathLines: [], dangerous: true,
    }, show);
    expect(acceptedOptions?.type).toBe('warning');
    expect(acceptedOptions?.message).toContain('powerful shell commands');
    expect(acceptedOptions?.buttons).toEqual(['Run anyway', 'Cancel']);

    // A hostile schema must not be able to turn the run button into a fake "Cancel".
    let spoofOptions: Electron.MessageBoxOptions | undefined;
    await confirmExecutionConsent(event, () => win, {
      executorName: 'Native', workflowName: 'Cancel', command: 'tool', pathLines: [],
    }, async (_w, options) => { spoofOptions = options; return { response: 1, checkboxChecked: false }; });
    expect(spoofOptions?.buttons).toEqual(['Continue', 'Cancel']);

    const cancel = async () => ({ response: 1, checkboxChecked: false });
    expect(await confirmExecutionConsent(event, () => win, {
      executorName: 'Native', workflowName: 'Convert', command: 'node -e "x"',
      pathLines: ['  • Read: /tmp/in.mp4', '  • Write: /tmp/out'],
    }, cancel)).toBe(false);

    await expect(confirmExecutionConsent(event, () => win, {
      executorName: 'Native', workflowName: 'Convert', command: 'node -e "x"', pathLines: [],
    }, async () => { throw new Error('dialog failed'); })).rejects.toThrow('dialog failed');

    let release!: (value: { response: number; checkboxChecked: boolean }) => void;
    const pending = new Promise<{ response: number; checkboxChecked: boolean }>((resolve) => { release = resolve; });
    const changingWindow = { current: win as BrowserWindow | null };
    const confirmation = confirmExecutionConsent(event, () => changingWindow.current, {
      executorName: 'Native', workflowName: 'Convert', command: 'node -e "x"', pathLines: [],
    }, async () => pending);
    changingWindow.current = null;
    release({ response: 0, checkboxChecked: false });
    await expect(confirmation).rejects.toThrow(/CLUI window/);
  });

  it('shows a sanitized, length-capped, sentence-case job name in the title and flags changed runs', async () => {
    let options: Electron.MessageBoxOptions | undefined;
    const show = async (_w: BrowserWindow, o: Electron.MessageBoxOptions) => { options = o; return { response: 1, checkboxChecked: false }; };
    const base = { executorName: 'Docker', command: 'tool', pathLines: ['  • Read: /tmp/clip.mp4', '  • Write: /tmp/Desktop'] };

    await confirmExecutionConsent(event, () => win, { ...base, workflowName: 'Compress Video' }, show);
    expect(options?.title).toBe('Compress video?');
    expect(options?.message).toBe('CLUI will read clip.mp4 and save the result to Desktop.');
    await confirmExecutionConsent(event, () => win, { ...base, workflowName: 'Merge PDF Files' }, show);
    expect(options?.title).toBe('Merge PDF files?');

    await confirmExecutionConsent(event, () => win, { ...base, workflowName: 'Compress\u202Egnp.exe\u0000\n\u200Fvideo\u2066' }, show);
    expect(options?.title).toBe('Compressgnp.exevideo?');
    expect(Array.from(options?.title ?? '').some((character) => {
      const codePoint = character.codePointAt(0)!;
      return codePoint <= 0x1f || codePoint === 0x7f || codePoint === 0x200e || codePoint === 0x200f ||
        (codePoint >= 0x202a && codePoint <= 0x202e) || (codePoint >= 0x2066 && codePoint <= 0x2069);
    })).toBe(false);
    expect(options?.buttons).toEqual(['Continue', 'Cancel']);

    await confirmExecutionConsent(event, () => win, { ...base, workflowName: 'A'.repeat(200) }, show);
    expect(options?.title).toBe(`${'A'.repeat(59)}\u2026?`);

    await confirmExecutionConsent(event, () => win, { ...base, workflowName: 'Convert', changed: true }, show);
    expect(options?.message).toContain('CLUI changed how this runs after the last attempt.');
    await confirmExecutionConsent(event, () => win, { ...base, workflowName: 'Convert' }, show);
    expect(options?.message).not.toContain('changed how this runs');
  });

  it('summarizes what a run reads and writes in one plain sentence', () => {
    expect(summarizeRunPaths(['/Users/me/Pictures/IMG_1.HEIC'], ['/Users/me/Desktop'])).toBe('CLUI will read IMG_1.HEIC and save the result to Desktop.');
    expect(summarizeRunPaths([], ['/Users/me/Desktop'])).toBe('CLUI will write to Desktop.');
    expect(summarizeRunPaths([], [])).toBeNull();
  });
});

describe('isSafeToOpen', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-open-'));
  const make = (name: string, mode = 0o644) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, 'x', { mode });
    fs.chmodSync(file, mode);
    return file;
  };

  it('allows documents and plain folders', () => {
    expect(isSafeToOpen(make('result.mp4'))).toBe(true);
    expect(isSafeToOpen(dir)).toBe(true);
  });

  it('refuses apps, scripts, link files and executables', () => {
    expect(isSafeToOpen(make('run.command'))).toBe(false);
    expect(isSafeToOpen(make('Thing.APP'))).toBe(false);
    expect(isSafeToOpen(make('x.fileloc'))).toBe(false);
    expect(isSafeToOpen(make('tool', 0o755))).toBe(false);
    const bundle = path.join(dir, 'Fake.app');
    fs.mkdirSync(bundle);
    expect(isSafeToOpen(bundle)).toBe(false);
  });

  it('judges a symlink by its target', () => {
    const target = make('payload.command');
    const link = path.join(dir, 'innocent.txt');
    fs.symlinkSync(target, link);
    expect(isSafeToOpen(link)).toBe(false);
  });

  it('refuses relative, missing and non-string paths', () => {
    expect(isSafeToOpen('result.mp4')).toBe(false);
    expect(isSafeToOpen(path.join(dir, 'missing.txt'))).toBe(false);
    expect(isSafeToOpen(42)).toBe(false);
  });
});
