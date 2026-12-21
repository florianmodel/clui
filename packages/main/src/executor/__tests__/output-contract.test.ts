import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Workflow } from '@gui-bridge/shared';
import { expectsOutputFiles, outputGlob, verifyRunOutputs } from '../run-files.js';
import { deliverFiles, type DeliveryLocation } from '../output-delivery.js';
import { NativeExecutor } from '../NativeExecutor.js';
import { sandboxAvailable } from '../sandbox-profile.js';

const roots: string[] = [];
async function temp(prefix: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});
function job(execute: Workflow['execute']): Workflow {
  return { id: 'test', name: 'Test', description: '', steps: [], execute };
}

describe('output contracts', () => {
  it('requires matching files and checks declared content before delivery', async () => {
    const root = await temp('clui-contract-');
    const file = path.join(root, 'result.png');
    const workflow = job({ outputDir: '/output', outputPattern: '*.png', outputChecks: { minBytes: 4, magicHex: '89504e47' } });
    expect(expectsOutputFiles(workflow)).toBe(true);
    await expect(verifyRunOutputs([], root, workflow)).rejects.toThrow('without producing');
    await fs.writeFile(file, 'wrong');
    await expect(verifyRunOutputs([file], root, workflow)).rejects.toThrow('content check');
    await fs.writeFile(file, Buffer.from('89504e47', 'hex'));
    await expect(verifyRunOutputs([file], root, workflow)).resolves.toBeUndefined();
    await expect(verifyRunOutputs([file], root, job({ outputDir: '/output', outputPattern: '*.jpg' }))).rejects.toThrow('pattern');
    await fs.writeFile(file, '');
    await expect(verifyRunOutputs([file], root, job({ outputDir: '/output' }))).rejects.toThrow('size check');
    await expect(verifyRunOutputs([file], root, job({ outputDir: '/output', outputChecks: { minBytes: 0 } }))).resolves.toBeUndefined();
  });
  it('allows explicit stdout jobs and refuses unsafe globs', async () => {
    const root = await temp('clui-contract-');
    const stdout = job({ outputDir: '/output', result: 'stdout' });
    expect(expectsOutputFiles(stdout)).toBe(false);
    await expect(verifyRunOutputs([], root, stdout)).resolves.toBeUndefined();
    expect(() => outputGlob('../*.png')).toThrow();
    expect(() => outputGlob('/output/*')).toThrow();
    expect(outputGlob('**/*.png').test('a/b.png')).toBe(true);
    expect(outputGlob('*a*a*a*a*a*a*b').test('a'.repeat(4096))).toBe(false);
  });
  it.skipIf(process.platform === 'win32')('accepts a successful stdout-only execution', async () => {
    const destination = await temp('clui-dest-');
    const workflow = job({ outputDir: '/output', result: 'stdout', shellScript: 'printf hello' });
    const result = await new NativeExecutor().run(
      { mode: 'shell', shellScript: 'printf hello', preview: '', inputBindings: [] },
      { workflow, outputDir: destination }, () => {},
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('hello');
    expect(result.outputFiles).toEqual([]);
    expect(await fs.readdir(destination)).toEqual([]);
  });
  it('requires at least one matching output for each input when requested', async () => {
    const root = await temp('clui-contract-');
    const file = path.join(root, 'result.txt');
    await fs.writeFile(file, 'data');
    const workflow = job({ outputDir: '/output', outputPattern: '*.txt', outputChecks: { perInput: 'files' } });
    const bindings = [{
      stepId: 'files', type: 'file_input' as const, sourcePaths: ['a', 'b'],
      containerDir: '/input/files', containerValue: '/input/files', multiple: true,
    }];
    await expect(verifyRunOutputs([file], root, workflow, bindings)).rejects.toThrow('too few');
    await expect(verifyRunOutputs([file], root, workflow, [])).rejects.toThrow('too few');
  });
  it('matches selected values literally, including glob characters and Unicode', async () => {
    const root = await temp('clui-contract-');
    const file = path.join(root, 'a[1]*🎵.png');
    await fs.writeFile(file, 'data');
    const workflow = job({ outputDir: '/output', outputPattern: '{name}.png' });
    await expect(verifyRunOutputs([file], root, workflow, [], { name: 'a[1]*🎵' })).resolves.toBeUndefined();
    await expect(verifyRunOutputs([file], root, workflow, [], { name: 'a*' })).rejects.toThrow('pattern');
    await expect(verifyRunOutputs([file], root, workflow, [], { name: '../escape' })).rejects.toThrow('value');
  });
  it.skipIf(process.platform !== 'darwin' || !sandboxAvailable())('checks real sealed output before publishing', async () => {
    const destination = await temp('clui-dest-');
    const workflow = job({
      outputDir: '/output', outputPattern: '*.txt', outputChecks: { minBytes: 4, magicHex: '74657374' },
    });
    const execution = {
      mode: 'shell' as const, shellScript: 'printf test > /output/result.txt', preview: '', inputBindings: [],
    };
    const result = await new NativeExecutor().run(execution, { workflow, outputDir: destination }, () => {});
    expect(result.sandboxed).toBe(true);
    expect(result.exitCode).toBe(0);
    const wrong = job({ ...workflow.execute, outputChecks: { magicHex: 'deadbeef' } });
    const rejected = await new NativeExecutor().run(execution, { workflow: wrong, outputDir: destination }, () => {});
    expect(rejected.exitCode).not.toBe(0);
    expect(rejected.outputFiles).toEqual([]);
    expect(await fs.readdir(destination)).toEqual(['result.txt']);
  });
});

describe('hierarchical delivery', () => {
  it('preserves duplicate basenames in a new folder and resumes into that folder', async () => {
    const root = await temp('clui-output-');
    const destination = await temp('clui-dest-');
    for (const name of ['a', 'b']) await fs.mkdir(path.join(root, name));
    const first = path.join(root, 'a', 'result.txt');
    const second = path.join(root, 'b', 'result.txt');
    await fs.writeFile(first, 'first');
    await fs.writeFile(second, 'second');
    const location: DeliveryLocation = { sourceRoot: root };
    const controller = new AbortController();
    const partial = await deliverFiles([first, second], destination, controller.signal, n => {
      if (n === 1) controller.abort();
    }, location);
    expect(partial.remaining).toEqual([second]);
    const folder = location.folder!;
    expect(path.relative(folder, partial.delivered[0])).toBe(path.join('a', 'result.txt'));
    const retry = await deliverFiles(partial.remaining, destination, undefined, undefined, location);
    expect(retry.delivered).toEqual([path.join(folder, 'b', 'result.txt')]);
    expect(await fs.readFile(retry.delivered[0], 'utf8')).toBe('second');
  });
  it('rejects symlinked destination subdirectories on retry', async () => {
    const root = await temp('clui-output-');
    const destination = await temp('clui-dest-');
    const other = await temp('clui-other-');
    await fs.mkdir(path.join(root, 'a'));
    const file = path.join(root, 'a', 'result');
    await fs.writeFile(file, 'data');
    const location: DeliveryLocation = { sourceRoot: root };
    await deliverFiles([file], destination, undefined, undefined, location);
    await fs.rm(path.join(location.folder!, 'a'), { recursive: true });
    await fs.symlink(other, path.join(location.folder!, 'a'));
    const retry = await deliverFiles([file], destination, undefined, undefined, location);
    expect(retry.remaining).toEqual([file]);
    expect(await fs.readdir(other)).toEqual([]);
  });
});
