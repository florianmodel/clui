import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-pm-dedupe-'));
vi.mock('../../paths.js', () => ({
  getProjectsDir: () => path.join(root, 'projects'),
  getToolsDir: () => path.join(root, 'tools'),
  getUserDataDir: () => root,
}));

import { ProjectManager } from '../ProjectManager.js';
import type { DockerManager } from '../../docker/DockerManager.js';
import type { SearchResult } from '@gui-bridge/shared';

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('install de-duplication', () => {
  it('joins a second request for a setup already running, and allows a new one afterwards', async () => {
    const manager = new ProjectManager({ checkHealth: async () => ({ ok: false }) } as unknown as DockerManager, '/scripts');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const doInstall = vi.fn(async () => { await gate; return { projectId: 'a--b' } as never; });
    (manager as unknown as { doInstall: typeof doInstall }).doInstall = doInstall;

    const result = {} as SearchResult;
    const first = manager.install('a', 'b', result, null, () => {});
    const second = manager.install('a', 'b', result, null, () => {});
    release();
    expect(await first).toBe(await second);
    expect(doInstall).toHaveBeenCalledTimes(1);

    await manager.install('a', 'b', result, null, () => {});
    expect(doInstall).toHaveBeenCalledTimes(2);
  });
});

it('stops a canceled clone before detection and releases the install lock for retry', async () => {
  const manager = new ProjectManager({} as DockerManager, '/scripts');
  const clone = vi.fn().mockImplementationOnce((_owner, _repo, _log, signal: AbortSignal) =>
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
  ).mockRejectedValueOnce(new Error('retry reached clone'));
  (manager as unknown as { cloner: { clone: typeof clone } }).cloner.clone = clone;
  const progress = vi.fn();
  const install = () => manager.install('example', 'repo', {} as SearchResult, null, progress);
  const first = install();
  await vi.waitFor(() => expect(clone).toHaveBeenCalledOnce());
  expect(manager.cancelInstallation('example--repo')).toBe(true);
  await expect(first).rejects.toThrow('Installation canceled.');
  expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ stage: 'error', message: 'Installation canceled.' }));
  expect(manager.getMeta('example--repo')).toBeNull();
  await expect(install()).rejects.toThrow('retry reached clone');
  expect(clone).toHaveBeenCalledTimes(2);
});
