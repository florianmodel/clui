import { afterEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { PendingSaves, RunSession, writableDestination } from './RunSession.js';
import type { ExecLogEvent } from '@gui-bridge/shared';
import { createRunOutputDir, forgetRunOutput } from '../executor/run-files.js';
import { deliverFiles, type DeliveryLocation } from '../executor/output-delivery.js';

const roots: string[] = [];
async function temp(prefix = 'clui-output-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return fs.realpath(dir);
}
afterEach(async () => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) await fs.rm(root, { force: true, recursive: true });
});

describe('RunSession', () => {
  it('coalesces progress, batches logs and drains before completion', () => {
    vi.useFakeTimers();
    const batches: ExecLogEvent[][] = [];
    const run = new RunSession(() => {}, batch => batches.push(batch));
    for (let n = 0; n < 50; n++) run.stage('preparing', n, 50);
    vi.advanceTimersByTime(60);
    expect(batches[0]).toHaveLength(1);
    expect(batches[0][0].completed).toBe(49);
    for (let n = 0; n < 10001; n++) run.log('stdout', String(n));
    run.finish();
    run.log('stdout', 'late');
    vi.runAllTimers();
    expect(batches).toHaveLength(102);
    expect(batches.at(-1)?.[0].line).toBe('10000');
  });

  it('aborts on stale sender and never sends logs to the replacement', () => {
    const publish = vi.fn();
    const run = new RunSession(() => { throw Error('stale'); }, publish);
    run.log('system', 'private');
    run.finish();
    expect(publish).not.toHaveBeenCalled();
    expect(run.signal.aborted).toBe(true);
    expect(() => run.check()).toThrow();
  });

  it('cancels preparation before the executor exists', async () => {
    const run = new RunSession(() => {}, () => {});
    const start = vi.fn();
    const prepare = async () => { await Promise.resolve(); run.check(); start(); };
    const pending = prepare();
    run.cancel();
    await expect(pending).rejects.toThrow();
    expect(start).not.toHaveBeenCalled();
  });
});

describe('PendingSaves', () => {
  async function setup() {
    const directory = await createRunOutputDir();
    roots.push(directory);
    const outputDir = await temp('clui-test-destination-');
    const run = new RunSession(() => {}, () => {});
    const pending = new PendingSaves();
    const delivered = path.join(outputDir, 'first');
    const source = path.join(directory, 'second');
    await fs.writeFile(delivered, 'original');
    await fs.writeFile(source, 'result');
    pending.retain(run.id, { exitCode: -1, stdout: '', stderr: '', outputFiles: [delivered], recovery: { directory, remaining: [source] } });
    return { pending, directory, source, outputDir, delivered, run, req: { runId: run.id, outputDir } };
  }
  it('retires all saves on frame loss, including results that arrive after disposal', async () => {
    const { pending, directory, run, delivered } = await setup();
    expect(pending.has(run.id)).toBe(true);
    await pending.dispose();
    expect(pending.has(run.id)).toBe(false);
    await expect(fs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
    const late = await createRunOutputDir();
    roots.push(late);
    pending.retain('late', { exitCode: -1, stdout: '', stderr: '', outputFiles: [],
      recovery: { directory: late, remaining: [] } }, 'my-project');
    expect(pending.projectId('late')).toBeUndefined();
    await vi.waitFor(async () => { await expect(fs.stat(late)).rejects.toMatchObject({ code: 'ENOENT' }); });
    expect(await fs.readFile(delivered, 'utf8')).toBe('original');
  });

  it('retries only outstanding files and retires the handle after success', async () => {
    const { pending, directory, outputDir, delivered, run, req } = await setup();
    expect(await writableDestination(delivered)).toBe(false);
    expect(await writableDestination('.')).toBe(false);
    expect((await pending.retry({ ...req, outputDir: delivered }, run)).recoverable).toBe(true);
    const result = await pending.retry(req, run);
    expect(result.exitCode).toBe(0);
    expect(result.outputFiles).toEqual([delivered, path.join(outputDir, 'second')]);
    expect(await fs.readdir(outputDir)).toHaveLength(2);
    await expect(fs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await pending.retry(req, run)).exitCode).toBe(-1);
    run.finish();
  });
  it('rejects unknown requests, substituted links and destinations inside recovery', async () => {
    const { pending, directory, source, delivered, run, req } = await setup();
    expect((await pending.retry({ ...req, runId: '../other' }, run)).exitCode).toBe(-1);
    expect((await pending.retry({ ...req, outputDir: directory }, run)).exitCode).toBe(-1);
    await fs.unlink(source);
    await fs.symlink(delivered, source);
    expect((await pending.retry(req, run)).exitCode).toBe(-1);
    expect(await fs.readdir(req.outputDir)).toEqual(['first']);
    run.finish();
  });
  it('keeps unsaved results after cancellation', async () => {
    const { pending, source, run, req } = await setup();
    run.cancel();
    expect(await pending.retry(req, run)).toMatchObject({ canceled: true, recoverable: true });
    expect(await fs.readFile(source, 'utf8')).toBe('result');
  });
  it('discards only registered run roots and expires abandoned saves', async () => {
    const { pending, directory, source, run } = await setup();
    const unrelated = await temp();
    await fs.writeFile(path.join(unrelated, 'keep'), 'safe');
    pending.retain('unowned', { exitCode: -1, stdout: '', stderr: '', outputFiles: [], recovery: { directory: unrelated, remaining: [] } });
    await pending.discard('unowned');
    expect(await fs.readFile(path.join(unrelated, 'keep'), 'utf8')).toBe('safe');
    await pending.discard(run.id);
    await expect(fs.stat(source)).rejects.toMatchObject({ code: 'ENOENT' });
    forgetRunOutput(directory);
    const expiring = new PendingSaves(5);
    const expiredDir = await createRunOutputDir();
    roots.push(expiredDir);
    expiring.retain('expired', { exitCode: -1, stdout: '', stderr: '', outputFiles: [], recovery: { directory: expiredDir, remaining: [] } });
    await new Promise(resolve => setTimeout(resolve, 30));
    await expect(fs.stat(expiredDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('resumes nested output in the original result folder after a partial save', async () => {
    const directory = await createRunOutputDir();
    roots.push(directory);
    const outputDir = await temp('clui-test-destination-');
    const files = ['a', 'b'].map(name => path.join(directory, name, 'same.txt'));
    for (const file of files) {
      await fs.mkdir(path.dirname(file));
      await fs.writeFile(file, path.basename(path.dirname(file)));
    }
    const location: DeliveryLocation = { sourceRoot: directory };
    const controller = new AbortController();
    const partial = await deliverFiles(files, outputDir, controller.signal, n => { if (n === 1) controller.abort(); }, location);
    const run = new RunSession(() => {}, () => {});
    const pending = new PendingSaves();
    const recovery = { directory, remaining: partial.remaining, location };
    pending.retain(run.id, { exitCode: -1, stdout: '', stderr: '', outputFiles: partial.delivered, recovery });
    const result = await pending.retry({ runId: run.id, outputDir }, run);
    expect(result.exitCode).toBe(0);
    expect(result.outputFiles).toEqual(['a', 'b'].map(name => path.join(location.folder!, name, 'same.txt')));
    await expect(fs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
    run.finish();
  });
});
