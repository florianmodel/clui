import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { deliverFiles, listFiles, listFilesAsync } from '../output-delivery.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-delivery-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('deliverFiles', () => {
  it('returns only the files the run produced, not what was already in the folder', async () => {
    const run = tempDir();
    const target = tempDir();
    fs.writeFileSync(path.join(target, 'old.txt'), 'old');
    fs.writeFileSync(path.join(run, 'new.mp4'), 'new');

    const { delivered } = await deliverFiles(listFiles(run), target);

    expect(delivered).toEqual([path.join(target, 'new.mp4')]);
    expect(fs.readFileSync(delivered[0], 'utf8')).toBe('new');
  });

  it('never overwrites an existing file', async () => {
    const run = tempDir();
    const target = tempDir();
    fs.writeFileSync(path.join(target, 'clip.mp4'), 'mine');
    fs.writeFileSync(path.join(target, 'clip 2.mp4'), 'mine too');
    fs.writeFileSync(path.join(run, 'clip.mp4'), 'result');

    const { delivered: [dest] } = await deliverFiles(listFiles(run), target);

    expect(dest).toBe(path.join(target, 'clip 3.mp4'));
    expect(fs.readFileSync(path.join(target, 'clip.mp4'), 'utf8')).toBe('mine');
    expect(fs.readFileSync(dest, 'utf8')).toBe('result');
  });

  it('keeps names without an extension readable', async () => {
    const run = tempDir();
    const target = tempDir();
    fs.writeFileSync(path.join(target, 'README'), 'x');
    fs.writeFileSync(path.join(run, 'README'), 'y');
    const { delivered: [dest] } = await deliverFiles(listFiles(run), target);
    expect(dest).toBe(path.join(target, 'README 2'));
  });

  it('skips symlinks when listing results', async () => {
    const run = tempDir();
    fs.writeFileSync(path.join(run, 'real.txt'), 'x');
    fs.symlinkSync('/etc/hosts', path.join(run, 'link'));
    expect(listFiles(run)).toEqual([path.join(run, 'real.txt')]);
    await expect(listFilesAsync(run)).resolves.toEqual([path.join(run, 'real.txt')]);
  });

  it('keeps only unsaved paths for retry when one file fails to save', async () => {
    const run = tempDir();
    const target = tempDir();
    const sources = ['first.txt', 'second.txt'].map((name) => path.join(run, name));
    fs.writeFileSync(sources[0], 'one');

    const first = await deliverFiles(sources, target);
    expect(first.delivered).toEqual([path.join(target, 'first.txt')]);
    expect(first.remaining).toEqual([sources[1]]);
    expect(first.error).toBeDefined();
    expect(fs.readdirSync(target)).toEqual(['first.txt']);

    fs.writeFileSync(sources[1], 'two');
    const retry = await deliverFiles(first.remaining, target);
    expect(retry).toEqual({ delivered: [path.join(target, 'second.txt')], remaining: [] });
    expect(fs.readdirSync(target).sort()).toEqual(['first.txt', 'second.txt']);
  });

  it('stops saving after cancellation and keeps unsaved files recoverable', async () => {
    const run = tempDir();
    const target = tempDir();
    const sources = ['first.txt', 'second.txt'].map((name) => path.join(run, name));
    for (const file of sources) fs.writeFileSync(file, 'data');
    const controller = new AbortController();
    const output = await deliverFiles(sources, target, controller.signal, (completed) => {
      if (completed === 1) controller.abort();
    });

    expect(output.delivered).toEqual([path.join(target, 'first.txt')]);
    expect(output.remaining).toEqual([sources[1]]);
    expect(output.error).toBe('Saving canceled.');
    expect(fs.readdirSync(target)).toEqual(['first.txt']);
  });

  it('refuses symlink sources and does not replace a dangling destination symlink', async () => {
    const run = tempDir();
    const target = tempDir();
    const result = path.join(run, 'result.txt');
    const link = path.join(run, 'link.txt');
    const existing = path.join(target, 'result.txt');
    fs.writeFileSync(result, 'result');
    fs.symlinkSync(result, link);
    fs.symlinkSync(path.join(target, 'missing.txt'), existing);

    const output = await deliverFiles([result, link], target);
    expect(output.delivered).toEqual([path.join(target, 'result 2.txt')]);
    expect(output.remaining).toEqual([link]);
    expect(fs.lstatSync(existing).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(target, 'link.txt'))).toBe(false);
  });

  it('gives concurrent deliveries distinct final paths', async () => {
    const run = tempDir();
    const target = tempDir();
    const result = path.join(run, 'result.txt');
    fs.writeFileSync(result, 'data');

    const [first, second] = await Promise.all([deliverFiles([result], target), deliverFiles([result], target)]);
    expect(first.remaining).toEqual([]);
    expect(second.remaining).toEqual([]);
    expect([first.delivered[0], second.delivered[0]].sort()).toEqual([
      path.join(target, 'result 2.txt'),
      path.join(target, 'result.txt'),
    ]);
  });
});
