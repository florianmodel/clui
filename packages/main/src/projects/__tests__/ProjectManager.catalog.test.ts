import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { catalogSchema, type ProjectMeta, type SearchResult, type UISchema } from '@gui-bridge/shared';
import type { DockerManager } from '../../docker/DockerManager.js';
import type { ILLMClient } from '../../analyzer/LLMClient.js';
import { NativeAnalyzer } from '../../analyzer/NativeAnalyzer.js';
import { ProjectCloner } from '../../github/ProjectCloner.js';
import { TemplateRegistry } from '../../registry/TemplateRegistry.js';
import { ProjectManager } from '../ProjectManager.js';

let root: string;
vi.mock('../../paths.js', () => ({
  getProjectsDir: () => path.join(root, 'projects'),
  getToolsDir: () => path.join(root, 'tools'),
  getUserDataDir: () => root,
  getSchemaCacheDir: () => path.join(root, 'cache'),
}));

const id = 'jgm--pandoc';
const query = 'convert markdown to html';
const search: SearchResult = {
  owner: 'jgm', repo: 'pandoc', fullName: 'jgm/pandoc', description: '',
  language: 'Haskell', stars: 0, topics: [], lastUpdated: '', htmlUrl: 'https://github.com/jgm/pandoc',
};

interface Internals {
  prepareNativeRuntime: () => Promise<{ binary: string; version: string }>;
  executorRouter: { forProject: () => Promise<unknown> };
  runSmokeTests: (...args: unknown[]) => Promise<unknown>;
}

function managerForTest() {
  const manager = new ProjectManager({} as DockerManager, '/scripts');
  const internals = manager as unknown as Internals;
  vi.spyOn(internals, 'prepareNativeRuntime').mockResolvedValue({ binary: 'pandoc', version: 'test' });
  vi.spyOn(internals.executorRouter, 'forProject').mockResolvedValue({
    name: 'Native', capture: async () => ({ exitCode: 0, stdout: 'Usage: pandoc', stderr: '' }),
  });
  vi.spyOn(internals, 'runSmokeTests').mockResolvedValue(null);
  return { manager, internals };
}

function installedFixture(manager: ProjectManager): { meta: ProjectMeta; schema: UISchema; schemaPath: string } {
  const dir = path.join(root, 'projects', id);
  fs.mkdirSync(path.join(dir, 'repo'), { recursive: true });
  const schema = catalogSchema(id, query)!;
  schema.dockerImage = 'native:pandoc';
  const schemaPath = path.join(dir, 'schema.json');
  const meta: ProjectMeta = {
    projectId: id, owner: 'jgm', repo: 'pandoc', fullName: 'jgm/pandoc',
    description: '', language: 'Haskell', stars: 0, installedAt: '2026-01-01T00:00:00.000Z',
    dockerImage: '', status: 'ready', schemaSource: 'catalog', executionMode: 'native',
    nativeBinary: 'pandoc', repoDir: path.join(dir, 'repo'), schemaPath, analyzerCommand: ['pandoc'],
  };
  fs.writeFileSync(schemaPath, JSON.stringify(schema));
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
  return { meta: manager.getMeta(id)!, schema, schemaPath };
}

describe('catalog installation and saved schema safety', () => {
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-catalog-manager-')); });
  afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

  it('rejects an edit with an unused required file without changing the saved schema', async () => {
    const { manager } = managerForTest();
    const { meta, schema, schemaPath } = installedFixture(manager);
    const bytes = fs.readFileSync(schemaPath);
    const edited = structuredClone(schema);
    edited.workflows[0].execute.args = ['-o', '/output/{file.stem}.html'];
    await expect(manager.saveEditedSchema(meta, schema, edited)).rejects.toThrow(/Unused input/);
    expect(fs.readFileSync(schemaPath)).toEqual(bytes);
    expect(manager.getSchema(id)).toEqual(schema);
  });

  it('preserves malformed and legacy schema files when reading them', () => {
    const { manager } = managerForTest();
    const { schema, schemaPath } = installedFixture(manager);
    for (const contents of ['{broken', JSON.stringify({
      ...schema, workflows: [{ ...schema.workflows[0], execute: { executable: 'pandoc', args: ['no file'] } }],
    })]) {
      fs.writeFileSync(schemaPath, contents);
      expect(manager.getSchema(id)).toBeNull();
      expect(fs.readFileSync(schemaPath, 'utf8')).toBe(contents);
      expect(manager.getMeta(id)?.schemaPath).toBe(schemaPath);
    }
  });

  it('installs the requested bundled job without Git, registry or AI', async () => {
    const { manager } = managerForTest();
    const clone = vi.spyOn(ProjectCloner.prototype, 'clone').mockRejectedValue(new Error('Git forbidden'));
    const registry = vi.spyOn(TemplateRegistry.prototype, 'lookup').mockRejectedValue(new Error('Network forbidden'));
    const analyze = vi.spyOn(NativeAnalyzer.prototype, 'analyze').mockRejectedValue(new Error('Analysis forbidden'));
    const llm = { generateUISchema: vi.fn().mockRejectedValue(new Error('AI forbidden')) } as unknown as ILLMClient;
    const meta = await manager.install('jgm', 'pandoc', search, llm, () => {}, { intent: query });
    expect(meta.status).toBe('ready');
    expect(meta.schemaSource).toBe('catalog');
    expect(manager.getSchema(id)?.workflows[0].id).toBe('md_html');
    expect(clone).not.toHaveBeenCalled();
    expect(registry).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
    expect(llm.generateUISchema).not.toHaveBeenCalled();
  });

  it.each([false, true])('does not substitute a failed requested job (existing=%s)', async (existing) => {
    const { manager, internals } = managerForTest();
    const fixture = existing ? installedFixture(manager) : null;
    const bytes = fixture ? fs.readFileSync(fixture.schemaPath) : null;
    vi.spyOn(internals, 'runSmokeTests').mockImplementation(async (...args) => {
      const schema = args[0] as UISchema;
      return { schema, repairedIds: [], declined: false, results: schema.workflows.map((w, index) => ({
        workflowId: w.id, name: w.name, status: index === 0 ? 'failed' : 'passed', detail: 'test',
      })) };
    });
    await expect(manager.install('jgm', 'pandoc', search, null, () => {}, { intent: query }))
      .rejects.toThrow(/requested job/);
    if (fixture) {
      expect(fs.readFileSync(fixture.schemaPath)).toEqual(bytes);
      expect(manager.getSchema(id)?.workflows[0].id).toBe('md_html');
    } else {
      expect(manager.getSchema(id)).toBeNull();
    }
  });

  it('does not use a stale registry schema, and skips registry for an unmatched intent', async () => {
    const { manager } = managerForTest();
    vi.spyOn(ProjectCloner.prototype, 'clone').mockImplementation(async (_owner, _repo, _log, _signal, staging) => {
      const repoDir = path.join(staging!, 'repo');
      fs.mkdirSync(repoDir);
      return { repoDir, commitSha: 'current-sha' };
    });
    const registry = vi.spyOn(TemplateRegistry.prototype, 'lookup').mockResolvedValue({
      schema: catalogSchema(id, query)!, commitSha: 'stale-sha', fixtureTested: true,
    });
    const analyze = vi.spyOn(NativeAnalyzer.prototype, 'analyze').mockRejectedValue(new Error('Analysis reached'));
    const other = { ...search, owner: 'yt-dlp', repo: 'yt-dlp', fullName: 'yt-dlp/yt-dlp' };
    await expect(manager.install('yt-dlp', 'yt-dlp', other, null, () => {})).rejects.toThrow('Analysis reached');
    expect(registry).toHaveBeenCalledOnce();
    expect(analyze).toHaveBeenCalledOnce();
    registry.mockClear();
    await expect(manager.install('yt-dlp', 'yt-dlp', other, null, () => {}, { intent: 'unsupported specific task' }))
      .rejects.toThrow('Analysis reached');
    expect(registry).not.toHaveBeenCalled();
  });

  it('never joins an in-flight setup for a different task on the same tool', async () => {
    const { manager } = managerForTest();
    const first = manager.install('jgm', 'pandoc', search, null, () => {}, { intent: query });
    await expect(manager.install('jgm', 'pandoc', search, null, () => {}, { intent: 'convert docx to markdown' }))
      .rejects.toThrow(/another job/i);
    await first;
    expect(manager.getSchema(id)?.workflows[0].id).toBe('md_html');
  });

  it('cancels a run waiting for another operation without starting it later', async () => {
    const { manager } = managerForTest();
    let release!: () => void;
    const holding = manager.withProjectLease(id, () => new Promise<void>(resolve => { release = resolve; }));
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const controller = new AbortController();
    const operation = vi.fn(async () => 1);
    const queued = manager.withProjectLease(id, operation, controller.signal);
    controller.abort();
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    release();
    await holding;
    await manager.withProjectLease(id, async () => {});
    expect(operation).not.toHaveBeenCalled();
  });

  it('can roll back a successful catalog replacement without losing the prior setup', async () => {
    const { manager } = managerForTest();
    const { schema } = installedFixture(manager);
    await manager.install('jgm', 'pandoc', search, null, () => {}, { intent: 'convert markdown to word' });
    expect(manager.getSchema(id)?.workflows[0].id).toBe('md_docx');
    expect(manager.getMeta(id)?.canRollback).toBe(true);
    await manager.rollback(id);
    expect(manager.getSchema(id)).toEqual(schema);
    expect(manager.getMeta(id)?.canRollback).toBe(true);
  });
});
