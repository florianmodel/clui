import { describe, expect, it, vi } from 'vitest';
import { catalogSchema } from '@gui-bridge/shared';
import type { IExecutor } from '../../executor/IExecutor.js';
import { NativeInstallManager } from '../../native/NativeInstallManager.js';
import { WorkflowVerifier } from '../WorkflowVerifier.js';

describe('preflight cancellation', () => {
  it('cancels the active executor capture and rejects even if capture reports success', async () => {
    const controller = new AbortController();
    let finish!: () => void;
    const capture = vi.fn(() => new Promise<{ exitCode: number; stdout: string; stderr: string }>(resolve => {
      finish = () => resolve({ exitCode: 0, stdout: 'Usage', stderr: '' });
    }));
    const cancel = vi.fn(async () => { finish(); });
    const executor = { name: 'Test', capture, cancel } as unknown as IExecutor;
    const add = vi.spyOn(controller.signal, 'addEventListener');
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const pending = new WorkflowVerifier().verify(catalogSchema('jgm--pandoc')!, executor, ['pandoc'], false, controller.signal);
    expect(capture).toHaveBeenCalledOnce();
    controller.abort(new Error('Stopped'));
    await expect(pending).rejects.toThrow('Stopped');
    expect(cancel).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0][1]);
  });

  it('does not start capture when already canceled', async () => {
    const controller = new AbortController();
    controller.abort(new Error('Stopped'));
    const capture = vi.fn();
    const cancel = vi.fn();
    await expect(new WorkflowVerifier().verify(catalogSchema('jgm--pandoc')!,
      { capture, cancel } as unknown as IExecutor, ['pandoc'], false, controller.signal)).rejects.toThrow('Stopped');
    expect(capture).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });

  it('aborts an in-progress native version check without treating the binary as installed', async () => {
    const manager = new NativeInstallManager();
    vi.spyOn(manager as unknown as { which: () => Promise<string> }, 'which').mockResolvedValue(process.execPath);
    const controller = new AbortController();
    const pending = manager.isInstalled('node', ['-e', 'setTimeout(() => {}, 30000)'], controller.signal);
    await new Promise(resolve => setTimeout(resolve, 50));
    controller.abort(new Error('Stopped'));
    await expect(pending).rejects.toThrow('Stopped');
    vi.restoreAllMocks();
  });

  it('does not probe the filesystem for an already canceled native check', async () => {
    const manager = new NativeInstallManager();
    const which = vi.spyOn(manager as unknown as { which: () => Promise<string> }, 'which');
    const controller = new AbortController();
    controller.abort(new Error('Stopped'));
    await expect(manager.isInstalled('node', [], controller.signal)).rejects.toThrow('Stopped');
    expect(which).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
