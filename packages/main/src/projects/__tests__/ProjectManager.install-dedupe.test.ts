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
