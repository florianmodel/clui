import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExecCompleteEvent, ExecLogEvent, UISchema } from '@gui-bridge/shared';
import { GuidedForm } from '../src/components/SimpleMode/screens/GuidedForm.js';
import { ResultScreen } from '../src/components/SimpleMode/screens/ResultScreen.js';

const schema: UISchema = {
  projectId: 'convert',
  projectName: 'Converter',
  description: '',
  version: '1',
  dockerImage: '',
  workflows: [{
    id: 'convert',
    name: 'Convert files',
    description: '',
    steps: [{ id: 'files', type: 'file_input', label: 'Files', required: true, multiple: true }],
    execute: { executable: 'convert', args: ['{files}'], outputDir: '/output' },
  }],
};
const values = { files: ['/input/a.png', '/input/b.png'] };
const success = { runId: 'run', exitCode: 0, outputFiles: ['/results/a.jpg'] };
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

function makeApi(autoRepair = false) {
  const logListeners = new Set<(event: ExecLogEvent) => void>();
  const completeListeners = new Set<(event: ExecCompleteEvent) => void>();
  const api = {
    app: { getDesktopPath: vi.fn<() => Promise<string>>().mockResolvedValue('/desktop') },
    config: { get: vi.fn().mockResolvedValue({ hasApiKey: true, config: { autoRepair } }) },
    exec: {
      schemaRun: vi.fn().mockResolvedValue({ ok: true, runId: 'run' }),
      cancel: vi.fn().mockResolvedValue(undefined),
      autofix: vi.fn().mockResolvedValue({ ok: false }),
      preview: vi.fn().mockResolvedValue({ ok: true, command: 'convert' }),
      retrySave: vi.fn().mockResolvedValue(success),
      discardSave: vi.fn().mockResolvedValue(undefined),
    },
    dialog: { confirm: vi.fn().mockResolvedValue({ confirmed: true }) },
    files: {
      pick: vi.fn().mockResolvedValue({ canceled: false, filePaths: ['/results'] }),
      showInFinder: vi.fn().mockResolvedValue(undefined),
      getInfo: vi.fn().mockResolvedValue({ ok: false }),
    },
    on: {
      toolRepair: vi.fn(() => () => {}),
      log: (cb: (event: ExecLogEvent) => void) => {
        logListeners.add(cb);
        return () => logListeners.delete(cb);
      },
      complete: (cb: (event: ExecCompleteEvent) => void) => {
        completeListeners.add(cb);
        return () => completeListeners.delete(cb);
      },
    },
    projects: {
      get: vi.fn().mockResolvedValue({ ok: false }),
      getHistory: vi.fn().mockResolvedValue({ ok: true, records: [] }),
    },
  };
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: api });
  return {
    api,
    log: (event: ExecLogEvent) => { logListeners.forEach((cb) => cb(event)); },
    complete: (event: ExecCompleteEvent) => { for (const cb of completeListeners) cb(event); },
  };
}

function mountForm() {
  const onResult = vi.fn();
  const onRunningChange = vi.fn();
  const view = render(<GuidedForm schema={schema} projectId="convert" initialValues={values}
    onResult={onResult} onBack={vi.fn()} onNeedKey={vi.fn()} onRunningChange={onRunningChange} />);
  return { ...view, onResult, onRunningChange };
}

async function startRun() {
  await act(async () => { fireEvent.click(button('Convert files')); });
}

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('guided jobs', () => {
  it('remembers a chosen destination across visits and uses it for the run', async () => {
    const { api, complete } = makeApi();
    const first = mountForm();
    expect(screen.getByText('Selected inputs (2)')).toBeTruthy();
    await act(async () => { fireEvent.click(button('Change folder…')); });
    expect(api.files.pick).toHaveBeenCalledWith(expect.objectContaining({ properties: ['openDirectory'] }));
    first.unmount();

    const { onResult } = mountForm();
    expect(screen.getByText('Save in /results')).toBeTruthy();
    await waitFor(() => expect(api.exec.preview).toHaveBeenCalledWith(expect.objectContaining({ outputDir: '/results' })));
    await startRun();
    expect(api.exec.schemaRun).toHaveBeenCalledWith(expect.objectContaining({ outputDir: '/results' }));
    expect(api.app.getDesktopPath).not.toHaveBeenCalled();
    act(() => complete(success));
    expect(onResult).toHaveBeenCalledWith(success.outputFiles, [], values, '/results');
  });

  it('stops locally if the Desktop path is still being looked up', async () => {
    const { api } = makeApi();
    let desktopReady: (dir: string) => void = () => {};
    api.app.getDesktopPath.mockReturnValue(new Promise((resolve) => { desktopReady = resolve; }));
    const { onRunningChange } = mountForm();
    await startRun();
    expect(onRunningChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(button('Stop'));
    expect(button('Convert files')).toBeTruthy();
    expect(onRunningChange).toHaveBeenLastCalledWith(false);
    await act(async () => desktopReady('/desktop'));
    expect(api.exec.schemaRun).not.toHaveBeenCalled();
    expect(api.exec.cancel).not.toHaveBeenCalled();
  });

  it('waits for completion after Stop, including when confirmation takes several seconds', async () => {
    vi.useFakeTimers();
    const { api, complete } = makeApi();
    const { onResult, onRunningChange } = mountForm();
    await startRun();
    fireEvent.click(button('Stop'));
    expect(api.exec.cancel).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    expect(button('Stopping…').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Convert files' })).toBeNull();
    expect(onRunningChange).toHaveBeenLastCalledWith(true);
    act(() => complete({ runId: 'run', exitCode: 1, outputFiles: [], canceled: true }));
    expect(button('Convert files')).toBeTruthy();
    expect(onRunningChange).toHaveBeenLastCalledWith(false);
    expect(onResult).not.toHaveBeenCalled();
    expect(api.exec.autofix).not.toHaveBeenCalled();
  });

  it('shows stages and counts and retains the most recent 1000 log events', async () => {
    const { log, complete } = makeApi();
    const { onResult } = mountForm();
    await startRun();
    expect(screen.getByRole('progressbar', { name: 'Preparing inputs…' })).toBeTruthy();
    act(() => log({ runId: 'run', stream: 'system', stage: 'processing', completed: 1, total: 2, line: '', timestamp: 0 }));
    expect(screen.getByRole('progressbar', { name: 'Processing…' }).getAttribute('aria-valuenow')).toBe('50');
    expect(screen.getByText('1 of 2')).toBeTruthy();
    act(() => {
      for (let n = -1; n < 1000; n += 1) log({ runId: 'run', stream: 'stdout', line: `line ${n}`, timestamp: n });
      log({ runId: 'run', stream: 'system', stage: 'saving', line: '', timestamp: 1000 });
    });
    expect(screen.getByRole('progressbar', { name: 'Saving results…' })).toBeTruthy();
    act(() => complete(success));
    const retained = onResult.mock.calls[0][1] as ExecLogEvent[];
    expect(retained).toHaveLength(1000);
    expect(retained[0].line).toBe('line 0');
    expect(retained.at(-1)?.line).toBe('line 999');
  });

  it('retries delivery without rerunning the command and lets you reveal already saved files', async () => {
    const { api, complete } = makeApi(true);
    const { onResult } = mountForm();
    await startRun();
    const partial = { runId: 'run', exitCode: 1, recoverable: true, outputFiles: ['/desktop/a.jpg'] };
    act(() => complete({ ...partial, canceled: true }));
    fireEvent.click(button('Show partial results'));
    fireEvent.click(button('Show in Finder'));
    expect(api.files.showInFinder).toHaveBeenCalledWith('/desktop/a.jpg');

    api.exec.retrySave.mockResolvedValueOnce(partial);
    await act(async () => { fireEvent.click(button('Retry saving')); });
    expect(api.exec.retrySave).toHaveBeenCalledWith({ runId: 'run', outputDir: '/desktop' });

    const delivered = ['/desktop/a.jpg', '/results/b.jpg'];
    api.exec.retrySave.mockResolvedValueOnce({ ...success, outputFiles: delivered });
    await act(async () => { fireEvent.click(button('Save somewhere else…')); });
    expect(api.exec.retrySave).toHaveBeenLastCalledWith({ runId: 'run', outputDir: '/results' });
    expect(api.exec.schemaRun).toHaveBeenCalledOnce();
    expect(api.exec.autofix).not.toHaveBeenCalled();
    expect(onResult).toHaveBeenCalledWith(delivered, [], values, '/results');
  });

  it('allows Stop during a save retry and leaves recovery available after confirmation', async () => {
    const { api, complete } = makeApi();
    const { onRunningChange } = mountForm();
    await startRun();
    const partial = { runId: 'run', exitCode: 1, recoverable: true, outputFiles: [] };
    act(() => complete(partial));
    let finishSave: (event: ExecCompleteEvent) => void = () => {};
    api.exec.retrySave.mockReturnValue(new Promise((resolve) => { finishSave = resolve; }));
    await act(async () => { fireEvent.click(button('Retry saving')); });
    expect(screen.getByRole('progressbar', { name: 'Saving results…' })).toBeTruthy();
    fireEvent.click(button('Stop'));
    expect(api.exec.cancel).toHaveBeenCalledOnce();
    expect(button('Stopping…').disabled).toBe(true);
    expect(onRunningChange).toHaveBeenLastCalledWith(true);
    await act(async () => finishSave({ ...partial, canceled: true }));
    expect(button('Retry saving').disabled).toBe(false);
    expect(onRunningChange).toHaveBeenLastCalledWith(false);
  });

  it('cancels a save retry when leaving the form and ignores the late result', async () => {
    const { api, complete } = makeApi();
    const { unmount, onResult } = mountForm();
    await startRun();
    act(() => complete({ runId: 'run', exitCode: 1, recoverable: true, outputFiles: [] }));
    let finishSave: (event: ExecCompleteEvent) => void = () => {};
    api.exec.retrySave.mockReturnValue(new Promise((resolve) => { finishSave = resolve; }));
    await act(async () => { fireEvent.click(button('Retry saving')); });
    unmount();
    expect(api.exec.cancel).toHaveBeenCalledOnce();
    await act(async () => finishSave(success));
    expect(onResult).not.toHaveBeenCalled();
  });

  it('handles a completion event that arrives before schemaRun returns its id', async () => {
    const { api, complete } = makeApi();
    const { onResult } = mountForm();
    api.exec.schemaRun.mockImplementation(async () => {
      complete(success);
      return { ok: true, runId: 'run' };
    });
    await startRun();
    expect(onResult).toHaveBeenCalledWith(success.outputFiles, [], values, '/desktop');
  });

  it('lets you choose a new destination when preflight rejects the existing one', async () => {
    const { api } = makeApi(true);
    api.exec.schemaRun.mockResolvedValueOnce({ ok: false, destinationError: true });
    mountForm();
    await startRun();
    expect(screen.getByText('This folder is unavailable. Choose another folder or try again.')).toBeTruthy();
    await act(async () => { fireEvent.click(button('Change folder…')); });
    await act(async () => { fireEvent.click(button('Try again')); });
    expect(api.exec.schemaRun).toHaveBeenLastCalledWith(expect.objectContaining({ outputDir: '/results' }));
    expect(api.exec.autofix).not.toHaveBeenCalled();
  });

  it.each([false, true])('honors autoRepair=%s and bounds diagnostics sent for a fix', async (autoRepair) => {
    const { api, log, complete } = makeApi(autoRepair);
    mountForm();
    await startRun();
    await act(async () => {
      log({ runId: 'run', stream: 'stderr', line: 'x'.repeat(16000), timestamp: 0 });
      complete({ runId: 'run', exitCode: 1, outputFiles: [], error: 'Conversion failed' });
    });
    if (!autoRepair) {
      expect(api.exec.autofix).not.toHaveBeenCalled();
      await act(async () => { fireEvent.click(button('Look for a fix')); });
    }
    expect(api.exec.autofix).toHaveBeenCalledOnce();
    const [request] = api.exec.autofix.mock.calls[0];
    expect(request.manual).toBe(!autoRepair);
    expect(request.errorOutput.length).toBeLessThanOrEqual(8000);
    expect(request.errorOutput).toContain('Conversion failed');
  });
});

describe('job results', () => {
  it('reports an empty result without offering to reveal an output folder', () => {
    makeApi();
    render(<ResultScreen outputFiles={[]} outputDir="/desktop" logs={[]} onRunAgain={vi.fn()} onDone={vi.fn()} />);
    expect(screen.getByText('The job finished without creating any files.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show folder' })).toBeNull();
  });

  it('lists file locations when a retry saved to more than one folder', async () => {
    makeApi();
    await act(async () => {
      render(<ResultScreen outputFiles={['/desktop/a.jpg', '/results/b.jpg']} outputDir="/results"
        logs={[]} onRunAgain={vi.fn()} onDone={vi.fn()} />);
    });
    expect(screen.getByText(/Saved in multiple folders/)).toBeTruthy();
    expect(screen.getByText('Saved to desktop')).toBeTruthy();
    expect(screen.getByText('Saved to results')).toBeTruthy();
  });
});

it('combines the command and failure logs under one disclosure and skips futile repair', async () => {
  const { api, complete, log } = makeApi(true);
  const onAlternative = vi.fn();
  render(<GuidedForm schema={schema} projectId="convert" initialValues={{ files: ['/input/a.png'] }}
    onResult={vi.fn()} onBack={vi.fn()} onNeedKey={vi.fn()} onAlternative={onAlternative} />);
  expect(screen.queryByText('Selected inputs (1)')).toBeNull();
  await startRun();
  await act(async () => {
    log({ runId: 'run', stream: 'stderr', line: 'Unknown input format xyz', timestamp: 0 });
    complete({ runId: 'run', exitCode: 21, outputFiles: [] });
  });
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.queryByText('Try again')).toBeNull();
  expect(api.exec.autofix).not.toHaveBeenCalled();
  await waitFor(() => expect(api.exec.preview).toHaveBeenCalled());
  fireEvent.click(button('Details'));
  expect(await screen.findByText('convert')).toBeTruthy();
  expect(screen.getByText(/Unknown input format xyz/)).toBeTruthy();
  fireEvent.click(button('Try another tool'));
  expect(onAlternative).toHaveBeenCalledWith({ files: ['/input/a.png'] }, '');
});

it('leaves retry usable when a repair service hangs and ignores late answers', async () => {
  const { api, complete } = makeApi(true);
  let resolve!: (value: unknown) => void;
  api.exec.autofix.mockImplementation(() => new Promise(done => { resolve = done; }));
  mountForm();
  await startRun();
  vi.useFakeTimers();
  await act(async () => complete({ runId: 'run', exitCode: 1, outputFiles: [], error: 'failed' }));
  expect(button('Try again').disabled).toBe(false);
  await act(async () => vi.advanceTimersByTimeAsync(21000));
  await act(async () => resolve({ ok: true, execute: { executable: 'stale' } }));
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.queryByText(/CLUI changed/)).toBeNull();
});

it('confirms discarding only pending results and preserves recovery after a rejected request', async () => {
  const { api, complete } = makeApi();
  api.dialog.confirm.mockResolvedValueOnce({ confirmed: false });
  api.exec.discardSave.mockRejectedValueOnce(new Error('IPC unavailable'));
  const { onResult } = mountForm();
  await startRun();
  act(() => complete({ runId: 'run', exitCode: 1, recoverable: true, outputFiles: ['/desktop/a.jpg'] }));
  expect(screen.getByText('Unsaved files are kept privately for up to 30 minutes. Files already saved are kept.')).toBeTruthy();
  await act(async () => fireEvent.click(button('Discard unsaved results')));
  expect(api.exec.discardSave).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(button('Discard unsaved results')));
  expect(api.exec.discardSave).toHaveBeenCalledWith('run');
  expect(screen.getByText('Could not discard the unsaved results. Try again.')).toBeTruthy();
  expect(button('Retry saving')).toBeTruthy();
  await act(async () => fireEvent.click(button('Discard unsaved results')));
  expect(button('Convert files')).toBeTruthy();
  expect(api.exec.discardSave).toHaveBeenCalledTimes(2);
  expect(onResult).not.toHaveBeenCalled();
});
