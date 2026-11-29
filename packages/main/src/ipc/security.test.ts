import { describe, expect, it } from 'vitest';
import type { BrowserWindow } from 'electron';
import { assertMainFrameSender, confirmExecutionConsent, rejectLegacyLowLevelExecution, rejectUnmanagedFileCopy, requiresExecutionConsent } from './security.js';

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
});
