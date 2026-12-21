import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReliabilityMetrics, type ReliabilityEvent } from './ReliabilityMetrics.js';

describe('local reliability counters', () => {
  let root: string;
  beforeEach(async () => { root = await fs.mkdtemp(join(tmpdir(), 'clui-metrics-test-')); });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

  it('does not write until a valid event is recorded', async () => {
    const file = join(root, 'private', 'metrics.json');
    const metrics = new ReliabilityMetrics(file);
    expect((await metrics.read())['run.started']).toBe(0);
    await metrics.record('a private path' as ReliabilityEvent);
    await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(join(root, 'private'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('serializes concurrent updates, persists only fixed counters and returns copies', async () => {
    const file = join(root, 'metrics.json');
    const metrics = new ReliabilityMetrics(file);
    await Promise.all(Array.from({ length: 25 }, () => metrics.record('run.started')));
    await metrics.record('save.retrySuccess');
    const snapshot = await metrics.read();
    expect(snapshot['run.started']).toBe(25);
    snapshot['run.started'] = 999;
    expect((await metrics.read())['run.started']).toBe(25);
    const stored = JSON.parse(await fs.readFile(file, 'utf8'));
    expect(stored).toEqual(await new ReliabilityMetrics(file).read());
    expect(Object.values(stored).every(value => typeof value === 'number')).toBe(true);
    expect(stored['save.retrySuccess']).toBe(1);
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    expect(await fs.readdir(root)).toEqual(['metrics.json']);
  });

  it('recovers from corrupt and unexpected fields without preserving private values', async () => {
    const file = join(root, 'metrics.json');
    await fs.writeFile(file, '{broken');
    const metrics = new ReliabilityMetrics(file);
    expect((await metrics.read())['install.ready']).toBe(0);
    await metrics.record('install.ready');
    expect((await metrics.read())['install.ready']).toBe(1);
    await fs.writeFile(file, JSON.stringify({
      'run.started': 4, 'run.failed': -2, 'run.succeeded': 'private',
      'extra': '/private/path',
    }));
    const reloaded = new ReliabilityMetrics(file);
    expect((await reloaded.read())['run.failed']).toBe(0);
    await reloaded.record('run.started');
    const text = await fs.readFile(file, 'utf8');
    expect(text).not.toContain('private');
    expect(JSON.parse(text)['run.started']).toBe(5);
  });

  it('keeps counting after a storage failure and persists when storage returns', async () => {
    const parent = join(root, 'blocked');
    await fs.writeFile(parent, 'not a directory');
    const file = join(parent, 'metrics.json');
    const metrics = new ReliabilityMetrics(file);
    await metrics.record('run.failed');
    expect((await metrics.read())['run.failed']).toBe(1);
    await fs.unlink(parent);
    await metrics.record('run.failed');
    expect((await new ReliabilityMetrics(file).read())['run.failed']).toBe(2);
  });
});
