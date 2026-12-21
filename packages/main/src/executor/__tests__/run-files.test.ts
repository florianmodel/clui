import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InputBinding, ResolvedExecution } from '@gui-bridge/shared';
import type { DockerManager } from '../../docker/DockerManager.js';
import { DockerExecutor } from '../DockerExecutor.js';
import { NativeExecutor } from '../NativeExecutor.js';
import { listFilesAsync } from '../output-delivery.js';

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof os>();
  return { ...actual, tmpdir: vi.fn(actual.tmpdir) };
});

// Keep these file lifecycle tests independent of the macOS sandbox; its
// profile and integration behavior are covered in sandbox.test.ts.
vi.mock('../sandbox-profile.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../sandbox-profile.js')>(),
  sandboxAvailable: () => false,
}));

let root: string;

const shell = (shellScript: string): ResolvedExecution => ({
  mode: 'shell', shellScript, preview: '', inputBindings: [],
});

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-run-files-test-'));
  vi.mocked(os.tmpdir).mockReturnValue(root);
});

afterEach(() => {
  vi.mocked(os.tmpdir).mockReset();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('run file handling', () => {
  it('stages same-name inputs separately and reports file counts without Docker', async () => {
    const sources = ['first', 'second'].map((name) => {
      const dir = path.join(root, name);
      fs.mkdirSync(dir);
      const source = path.join(dir, 'clip.txt');
      fs.writeFileSync(source, name);
      return source;
    });
    const inputBinding: InputBinding = {
      stepId: 'files',
      type: 'file_input',
      sourcePaths: sources,
      containerDir: '/input/files',
      containerValue: '/input/files',
      multiple: true,
    };
    const onStage = vi.fn();
    const result = await new NativeExecutor().run(
      shell("cat '/input/files/clip.txt' '/input/files/clip 2.txt' > /output/combined.txt"),
      { inputBindings: [inputBinding], onStage },
      () => {},
    );

    expect(result.exitCode).toBe(0);
    expect(fs.readFileSync(result.outputFiles[0], 'utf8')).toBe('firstsecond');
    expect(onStage.mock.calls).toEqual([
      ['preparing'], ['preparing', 0, 2], ['preparing', 1, 2], ['preparing', 2, 2], ['processing'],
    ]);
  });

  it('cleans private folders if staging fails', async () => {
    const binding: InputBinding = {
      stepId: 'file', type: 'file_input', sourcePaths: [path.join(root, 'missing.txt')],
      containerDir: '/input/file', containerValue: '/input/file/missing.txt', multiple: false,
    };
    const executor = new NativeExecutor();
    await expect(executor.run(shell('true'), { inputBindings: [binding] }, () => {})).rejects.toMatchObject({ code: 'ENOENT' });
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('retains the private results after a delivery error and reports a failed save', async () => {
    const destination = path.join(root, 'destination');
    fs.writeFileSync(destination, 'existing file');
    const onStage = vi.fn();
    const result = await new NativeExecutor().run(
      shell('printf finished > /output/result.txt'), { outputDir: destination, onStage }, () => {},
    );

    expect(result.exitCode).toBe(-1);
    expect(result.error).toBeDefined();
    expect(result.outputFiles).toEqual([]);
    expect(result.recovery?.remaining).toEqual([path.join(result.recovery!.directory, 'result.txt')]);
    expect(fs.readFileSync(result.recovery!.remaining[0], 'utf8')).toBe('finished');
    expect(fs.readFileSync(destination, 'utf8')).toBe('existing file');
    expect(onStage).toHaveBeenLastCalledWith('saving', 0, 1);
  });

  it('discards partial output from a process that fails', async () => {
    const destination = path.join(root, 'delivery');
    const result = await new NativeExecutor().run(
      shell('printf partial > /output/result.txt; exit 3'), { outputDir: destination }, () => {},
    );

    expect(result.exitCode).toBe(3);
    expect(result.outputFiles).toEqual([]);
    expect(result.recovery).toBeUndefined();
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('cancels a process group even when a child ignores TERM', async () => {
    const controller = new AbortController();
    const result = await new NativeExecutor().run(
      shell(`printf partial > /output/result.txt; sh -c 'trap "" TERM; echo ready; exec sleep 15' & wait`),
      { signal: controller.signal, timeoutMs: 3500 },
      (stream, line) => { if (stream === 'stdout' && line === 'ready') controller.abort(); },
    );

    expect(result.canceled).toBe(true);
    expect(result.exitCode).toBe(-1);
    expect(result.outputFiles).toEqual([]);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('rejects outputs from a timed-out command even if it handles TERM and exits successfully', async () => {
    const result = await new NativeExecutor().run(
      shell(`trap 'exit 0' TERM; printf partial > /output/result.txt; sleep 15`),
      { timeoutMs: 300 },
      () => {},
    );

    expect(result.exitCode).toBe(-1);
    expect(result.canceled).toBeUndefined();
    expect(result.outputFiles).toEqual([]);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it.each([0, 3])('retains Docker outputs only for successful processing (exit %i)', async (exitCode) => {
    const runCommand: DockerManager['runCommand'] = async (_image, _command, opts) => {
      fs.writeFileSync(path.join(opts.outputDir!, 'result.txt'), 'result');
      return { exitCode, stdout: '', stderr: '', outputFiles: await listFilesAsync(opts.outputDir!) };
    };
    const executor = new DockerExecutor({ runCommand } as DockerManager, 'example:latest');
    const result = await executor.run(shell('true'), {}, () => {});

    expect(result.exitCode).toBe(exitCode);
    if (exitCode === 0) {
      expect(fs.readFileSync(result.outputFiles[0], 'utf8')).toBe('result');
    } else {
      expect(result.outputFiles).toEqual([]);
      expect(fs.readdirSync(root)).toEqual([]);
    }
  });
});
