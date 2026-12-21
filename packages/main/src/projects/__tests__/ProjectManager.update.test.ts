import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectMeta, UISchema } from '@gui-bridge/shared';
import type { ILLMClient } from '../../analyzer/LLMClient.js';
import type { DockerManager } from '../../docker/DockerManager.js';
import { ImageBuilder } from '../../docker/ImageBuilder.js';
import { ProjectCloner } from '../../github/ProjectCloner.js';
import { ProjectManager } from '../ProjectManager.js';

let root: string;
vi.mock('../../paths.js', () => ({
  getProjectsDir: () => path.join(root, 'projects'),
  getToolsDir: () => path.join(root, 'tools'),
  getUserDataDir: () => root,
  getSchemaCacheDir: () => path.join(root, 'cache'),
}));
vi.mock('../../executor/sandbox-profile.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../executor/sandbox-profile.js')>(),
  sandboxAvailable: () => false,
}));

const { beforeRename } = vi.hoisted(() => ({ beforeRename: vi.fn() }));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      beforeRename(from, to);
      actual.renameSync(from, to);
    },
  };
});

const PROJECT_ID = 'owner--tool';
const IMAGE = 'gui-bridge-owner--tool';
const oldSchema: UISchema = {
  projectId: PROJECT_ID,
  projectName: 'Tool',
  description: '',
  version: '1.0.0',
  dockerImage: IMAGE,
  workflows: [{
    id: 'run', name: 'Run', description: '', steps: [],
    execute: { executable: 'tool', args: [], outputDir: '/output' },
  }],
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=CLUI Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function setup() {
  const projectDir = path.join(root, 'projects', PROJECT_ID);
  const repoDir = path.join(projectDir, 'repo');
  const upstream = path.join(root, 'upstream');
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(upstream);
  git(upstream, 'init', '--initial-branch=main');
  const updateUpstream = (contents: string) => {
    fs.writeFileSync(path.join(upstream, 'README.md'), contents);
    git(upstream, 'add', 'README.md');
    git(upstream, 'commit', '-m', contents);
    return git(upstream, 'rev-parse', 'HEAD');
  };
  const oldHead = updateUpstream('original');
  git(projectDir, 'clone', 'file://' + upstream, repoDir);
  const newHead = updateUpstream('updated');
  const metaPath = path.join(projectDir, 'meta.json');
  const schemaPath = path.join(projectDir, 'schema.json');
  const meta: ProjectMeta = {
    projectId: PROJECT_ID,
    owner: 'owner',
    repo: 'tool',
    fullName: 'owner/tool',
    description: '',
    language: 'unknown',
    stars: 0,
    installedAt: '2026-01-01T00:00:00.000Z',
    dockerImage: IMAGE,
    repoDir,
    schemaPath,
    commitSha: oldHead,
    analyzerCommand: ['tool'],
    status: 'ready',
    schemaSource: 'llm',
  };
  fs.writeFileSync(metaPath, JSON.stringify(meta));
  fs.writeFileSync(schemaPath, JSON.stringify(oldSchema));
  const runCommand = vi.fn(async () => ({ exitCode: 0, stdout: 'Usage: tool', stderr: '', outputFiles: [] }));
  const removeImage = vi.fn(async (_image: string) => {});
  const tagImage = vi.fn(async () => {});
  const manager = new ProjectManager({ runCommand, removeImage, tagImage } as unknown as DockerManager, '/scripts');
  const cachedMeta = manager.getMeta(PROJECT_ID);
  const buildImage = vi.spyOn(ImageBuilder.prototype, 'buildForProject').mockImplementation(async (_id, stagedRepo, _stack, _onLog, image) => {
    expect(stagedRepo).not.toBe(repoDir);
    expect(git(stagedRepo, 'rev-parse', 'HEAD')).toBe(newHead);
    expect(git(repoDir, 'rev-parse', 'HEAD')).toBe(oldHead);
    return image!;
  });
  const generate = vi.fn<ILLMClient['generateUISchema']>(async (_dump, image) => ({
    schema: { ...structuredClone(oldSchema), version: '2.0.0', dockerImage: image },
    warnings: [],
  }));
  const llm = { generateUISchema: generate } as unknown as ILLMClient;
  return { manager, llm, generate, buildImage, runCommand, removeImage, oldHead, newHead, cachedMeta, metaPath, projectDir, repoDir, schemaPath };
}

function expectPreviousProject(setupResult: ReturnType<typeof setup>) {
  const { manager, cachedMeta, metaPath, repoDir, oldHead, schemaPath, projectDir } = setupResult;
  expect(git(repoDir, 'rev-parse', 'HEAD')).toBe(oldHead);
  expect(JSON.parse(fs.readFileSync(metaPath, 'utf8')).commitSha).toBe(oldHead);
  expect(JSON.parse(fs.readFileSync(schemaPath, 'utf8'))).toEqual(oldSchema);
  expect(manager.getMeta(PROJECT_ID)).toEqual(cachedMeta);
  expect(fs.readdirSync(projectDir).filter((entry) => entry.startsWith('.update-') || entry.startsWith('.schema-'))).toEqual([]);
}

describe('project updates', () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-project-update-'));
    beforeRename.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('keeps the working installation when a reinstall fails after staging', async () => {
    const fixture = setup();
    vi.spyOn(ProjectCloner.prototype, 'clone').mockImplementation(async (_owner, _repo, _log, _signal, stagingDir) => {
      expect(stagingDir).toBeTruthy();
      const repo = path.join(stagingDir!, 'repo');
      fs.mkdirSync(repo);
      fs.writeFileSync(path.join(repo, 'README.md'), 'incomplete replacement');
      throw new Error('Clone interrupted');
    });
    await expect(fixture.manager.install('owner', 'tool', {
      owner: 'owner', repo: 'tool', fullName: 'owner/tool', description: '',
      language: 'unknown', stars: 0, topics: [], lastUpdated: '', htmlUrl: '',
    }, fixture.llm, () => { throw new Error('Window closed'); })).rejects.toThrow('Clone interrupted');
    expectPreviousProject(fixture);
    expect(fs.readdirSync(fixture.projectDir).filter((entry) => entry.startsWith('.install-'))).toEqual([]);
  });

  it('keeps the previous repository, schema, and image when the build fails', async () => {
    const fixture = setup();
    fixture.buildImage.mockRejectedValueOnce(new Error('Build failed'));
    await expect(fixture.manager.applyUpdate(PROJECT_ID, fixture.llm, () => {})).rejects.toThrow('Build failed');
    expectPreviousProject(fixture);
    const stagedTag = fixture.buildImage.mock.calls[0][4];
    expect(stagedTag).toMatch(new RegExp(`^${IMAGE}:`));
    expect(fixture.removeImage.mock.calls).toEqual([[stagedTag]]);
  });

  it('keeps the previous project when the candidate executable fails verification', async () => {
    const fixture = setup();
    fixture.runCommand.mockResolvedValue({ exitCode: 1, stdout: '', stderr: '', outputFiles: [] });
    await expect(fixture.manager.applyUpdate(PROJECT_ID, fixture.llm, () => {})).rejects.toThrow('failed compatibility checks');
    expectPreviousProject(fixture);
    expect(fixture.removeImage.mock.calls).toEqual([[fixture.buildImage.mock.calls[0][4]]]);
  });

  it('restores the repository, schema, and metadata if publishing the new metadata fails', async () => {
    const fixture = setup();
    beforeRename.mockImplementation((from: string, to: string) => {
      if (to === fixture.metaPath && path.basename(from) === 'meta.json') throw new Error('Could not write metadata');
    });
    await expect(fixture.manager.applyUpdate(PROJECT_ID, fixture.llm, () => {})).rejects.toThrow('Could not write metadata');
    expectPreviousProject(fixture);
    expect(fixture.removeImage.mock.calls).toEqual([[fixture.buildImage.mock.calls[0][4]]]);
  });

  it('publishes the new commit and schema before releasing the previous image', async () => {
    const fixture = setup();
    fixture.removeImage.mockImplementation(async (image) => {
      expect(image).toBe(IMAGE);
      expect(fixture.manager.getMeta(PROJECT_ID)?.commitSha).toBe(fixture.newHead);
      expect(fixture.manager.getSchema(PROJECT_ID)?.version).toBe('2.0.0');
    });
    const schema = await fixture.manager.applyUpdate(PROJECT_ID, fixture.llm, () => {});
    expect(git(fixture.repoDir, 'rev-parse', 'HEAD')).toBe(fixture.newHead);
    expect(fixture.manager.getMeta(PROJECT_ID)?.dockerImage).toBe(schema.dockerImage);
    expect(schema.dockerImage).toBe(fixture.buildImage.mock.calls[0][4]);
    expect(fixture.removeImage.mock.calls).toEqual([[IMAGE]]);
  });

  it('preserves the saved schema when regeneration fails verification', async () => {
    const fixture = setup();
    fixture.runCommand.mockResolvedValue({ exitCode: 1, stdout: '', stderr: '', outputFiles: [] });
    await expect(fixture.manager.generateSchema(PROJECT_ID, fixture.llm, () => {})).rejects.toThrow('failed compatibility checks');
    expectPreviousProject(fixture);
  });

  it('restores the previous repository and schema and permits reversing the rollback', async () => {
    const fixture = setup();
    const updated = await fixture.manager.applyUpdate(PROJECT_ID, fixture.llm, () => {});
    const restored = await fixture.manager.rollback(PROJECT_ID);
    expect(restored.commitSha).toBe(fixture.oldHead);
    expect(git(fixture.repoDir, 'rev-parse', 'HEAD')).toBe(fixture.oldHead);
    expect(fixture.manager.getSchema(PROJECT_ID)?.version).toBe(oldSchema.version);
    const reversed = await fixture.manager.rollback(PROJECT_ID);
    expect(reversed.commitSha).toBe(fixture.newHead);
    expect(fixture.manager.getSchema(PROJECT_ID)).toEqual(updated);
  });

  it('keeps the installed setup when generation is canceled before publication', async () => {
    const fixture = setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const original = fixture.generate.getMockImplementation()!;
    fixture.generate.mockImplementationOnce(async (...args) => {
      await gate;
      return original(...args);
    });
    const pending = fixture.manager.generateSchema(PROJECT_ID, fixture.llm, () => {});
    await vi.waitFor(() => expect(fixture.generate).toHaveBeenCalled());
    expect(fixture.manager.cancelInstallation(PROJECT_ID)).toBe(true);
    release();
    await expect(pending).rejects.toThrow();
    expectPreviousProject(fixture);
  });

  it('rejects an edit based on the previous installation after an update', async () => {
    const fixture = setup();
    const schema = await fixture.manager.applyUpdate(PROJECT_ID, fixture.llm, () => {});
    await expect(fixture.manager.saveEditedSchema(fixture.cachedMeta!, oldSchema, { ...oldSchema, version: '1.1.0' }))
      .rejects.toThrow('saved setup changed');
    expect(fixture.manager.getSchema(PROJECT_ID)).toEqual(schema);
  });
});
