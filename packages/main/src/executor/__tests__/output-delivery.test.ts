import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { deliverOutputs, listFiles, uniqueDestination } from '../output-delivery.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-delivery-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('deliverOutputs', () => {
  it('returns only the files the run produced, not what was already in the folder', () => {
    const run = tempDir();
    const target = tempDir();
    fs.writeFileSync(path.join(target, 'old.txt'), 'old');
    fs.writeFileSync(path.join(run, 'new.mp4'), 'new');

    const delivered = deliverOutputs(listFiles(run), target);

    expect(delivered).toEqual([path.join(target, 'new.mp4')]);
    expect(fs.readFileSync(delivered[0], 'utf8')).toBe('new');
  });

  it('never overwrites an existing file', () => {
    const run = tempDir();
    const target = tempDir();
    fs.writeFileSync(path.join(target, 'clip.mp4'), 'mine');
    fs.writeFileSync(path.join(target, 'clip 2.mp4'), 'mine too');
    fs.writeFileSync(path.join(run, 'clip.mp4'), 'result');

    const [dest] = deliverOutputs(listFiles(run), target);

    expect(dest).toBe(path.join(target, 'clip 3.mp4'));
    expect(fs.readFileSync(path.join(target, 'clip.mp4'), 'utf8')).toBe('mine');
    expect(fs.readFileSync(dest, 'utf8')).toBe('result');
  });

  it('keeps names without an extension readable', () => {
    const target = tempDir();
    fs.writeFileSync(path.join(target, 'README'), 'x');
    expect(uniqueDestination(target, 'README')).toBe(path.join(target, 'README 2'));
  });

  it('skips symlinks when listing results', () => {
    const run = tempDir();
    fs.writeFileSync(path.join(run, 'real.txt'), 'x');
    fs.symlinkSync('/etc/hosts', path.join(run, 'link'));
    expect(listFiles(run)).toEqual([path.join(run, 'real.txt')]);
  });
});
