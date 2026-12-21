import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, expect, it, vi } from 'vitest';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-pm-cancel-all-'));
vi.mock('../../paths.js', () => ({
  getProjectsDir: () => path.join(root, 'projects'),
  getToolsDir: () => path.join(root, 'tools'),
  getUserDataDir: () => root,
}));

import { ProjectManager } from '../ProjectManager.js';
import type { DockerManager } from '../../docker/DockerManager.js';

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it('aborts every setup and generation and cancels each known project', () => {
  const manager = new ProjectManager({} as DockerManager, '/scripts');
  const internals = manager as unknown as {
    installControllers: Map<string, AbortController>;
    generationControllers: Map<string, Set<AbortController>>;
    nativeInstall: { cancelAll: () => void };
  };
  const install = new AbortController();
  const generation = new AbortController();
  internals.installControllers.set('a--install', install);
  internals.generationControllers.set('b--generate', new Set([generation]));
  vi.spyOn(manager, 'listInstalled').mockReturnValue([{ projectId: 'c--installed' }] as never);
  const cancel = vi.spyOn(manager, 'cancelInstallation');
  const native = vi.spyOn(internals.nativeInstall, 'cancelAll');

  manager.cancelAllInstallations();

  expect(install.signal.aborted).toBe(true);
  expect(generation.signal.aborted).toBe(true);
  expect(cancel.mock.calls.map(([id]) => id).sort()).toEqual(['a--install', 'b--generate', 'c--installed']);
  expect(native).toHaveBeenCalledOnce();
});
