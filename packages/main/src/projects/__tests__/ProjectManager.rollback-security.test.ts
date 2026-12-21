import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { catalogSchema, type ProjectMeta } from '@gui-bridge/shared';
import type { DockerManager } from '../../docker/DockerManager.js';
import { ProjectCloner } from '../../github/ProjectCloner.js';
import { ProjectManager } from '../ProjectManager.js';

let root: string;
vi.mock('../../paths.js', () => ({
  getProjectsDir: () => path.join(root, 'projects'),
  getToolsDir: () => path.join(root, 'tools'),
  getUserDataDir: () => root,
  getSchemaCacheDir: () => path.join(root, 'cache'),
}));

const id = 'jgm--pandoc';
const image = 'gui-bridge-jgm--pandoc';
function fixture() {
  const dir = path.join(root, 'projects', id);
  const backup = path.join(dir, '.previous');
  fs.mkdirSync(path.join(dir, 'repo'), { recursive: true });
  fs.mkdirSync(path.join(backup, 'previous-0'), { recursive: true });
  const schema = { ...catalogSchema(id, 'convert markdown to html')!, dockerImage: image };
  const meta: ProjectMeta = {
    projectId: id, owner: 'jgm', repo: 'pandoc', fullName: 'jgm/pandoc',
    description: '', language: 'Haskell', stars: 0, installedAt: '2026-01-01T00:00:00Z',
    dockerImage: image, status: 'ready', executionMode: 'docker', projectType: 'cli',
    repoDir: path.join(dir, 'repo'), schemaPath: path.join(dir, 'schema.json'),
  };
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
  fs.writeFileSync(meta.schemaPath!, JSON.stringify(schema));
  fs.writeFileSync(path.join(backup, 'previous-1'), JSON.stringify(schema));
  fs.writeFileSync(path.join(backup, 'previous-2'), JSON.stringify(meta));
  const removeImage = vi.fn(async () => {});
  const manager = new ProjectManager({ removeImage } as unknown as DockerManager, '/scripts');
  return { manager, dir, backup, meta, schema, removeImage };
}

describe('rollback backup validation', () => {
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-rollback-guard-')); });
  afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

  it.each(['status', 'project', 'repo path', 'schema path', 'image', 'schema', 'repo link'])(
    'does not offer or restore a backup with invalid %s', async (problem) => {
      const { manager, backup, meta, schema, dir } = fixture();
      const bad = { ...meta };
      if (problem === 'status') bad.status = 'error';
      if (problem === 'project') bad.projectId = 'other--tool';
      if (problem === 'repo path') bad.repoDir = root;
      if (problem === 'schema path') bad.schemaPath = path.join(root, 'other.json');
      if (problem === 'image') bad.dockerImage = 'unrelated:latest';
      if (problem === 'schema') {
        schema.workflows[0].execute.args = ['unused'];
        fs.writeFileSync(path.join(backup, 'previous-1'), JSON.stringify(schema));
      }
      if (problem === 'repo link') {
        fs.rmdirSync(path.join(backup, 'previous-0'));
        fs.symlinkSync(path.join(dir, 'repo'), path.join(backup, 'previous-0'), 'dir');
      }
      fs.writeFileSync(path.join(backup, 'previous-2'), JSON.stringify(bad));
      expect(manager.getMeta(id)?.canRollback).toBeUndefined();
      await expect(manager.rollback(id)).rejects.toThrow(/valid previous/);
      expect(manager.getMeta(id)?.status).toBe('ready');
    },
  );

  it('does not remove an unrelated image named by damaged backup metadata', async () => {
    const { manager, backup, meta, removeImage } = fixture();
    fs.writeFileSync(path.join(backup, 'previous-2'), JSON.stringify({ ...meta, dockerImage: 'unrelated:latest' }));
    vi.spyOn(ProjectCloner.prototype, 'forceRemove').mockImplementation(async dir => fs.rmSync(dir, { recursive: true, force: true }));
    await manager.uninstall(id);
    expect(removeImage.mock.calls).toEqual([[image]]);
  });

  it('does not remove an unrelated image when superseding a damaged backup', async () => {
    const { manager, backup, meta, removeImage } = fixture();
    fs.writeFileSync(path.join(backup, 'previous-2'), JSON.stringify({ ...meta, dockerImage: 'unrelated:latest' }));
    const internals = manager as unknown as {
      prepareNativeRuntime: () => Promise<{ binary: string; version: string }>;
      executorRouter: { forProject: () => Promise<unknown> };
      runSmokeTests: () => Promise<null>;
    };
    vi.spyOn(internals, 'prepareNativeRuntime').mockResolvedValue({ binary: 'pandoc', version: 'test' });
    vi.spyOn(internals.executorRouter, 'forProject').mockResolvedValue({
      name: 'Native', capture: async () => ({ exitCode: 0, stdout: 'Usage: pandoc', stderr: '' }),
    });
    vi.spyOn(internals, 'runSmokeTests').mockResolvedValue(null);
    await manager.install('jgm', 'pandoc', {
      owner: 'jgm', repo: 'pandoc', fullName: 'jgm/pandoc', description: '',
      language: 'Haskell', stars: 0, topics: [], lastUpdated: '', htmlUrl: '',
    }, null, () => {}, { intent: 'convert markdown to html' });
    expect(removeImage).not.toHaveBeenCalledWith('unrelated:latest');
    expect(manager.getMeta(id)?.canRollback).toBe(true);
  });

  it('restores a valid web application over a CLI project and can reverse it', async () => {
    const { manager, backup, meta, schema } = fixture();
    const web = { ...meta, projectType: 'web-app' as const, executionMode: 'web' as const,
      dockerImage: '', schemaPath: undefined, webApp: { packageManager: 'npm' as const, startScript: 'dev' } };
    fs.writeFileSync(path.join(backup, 'previous-0', 'package.json'),
      JSON.stringify({ scripts: { dev: 'vite' }, dependencies: { vite: '*' } }));
    fs.unlinkSync(path.join(backup, 'previous-1'));
    fs.writeFileSync(path.join(backup, 'previous-2'), JSON.stringify(web));
    expect(manager.getMeta(id)?.canRollback).toBe(true);
    expect((await manager.rollback(id)).projectType).toBe('web-app');
    expect(manager.getSchema(id)).toBeNull();
    expect((await manager.rollback(id)).projectType).toBe('cli');
    expect(manager.getSchema(id)).toEqual(schema);
  });
});
