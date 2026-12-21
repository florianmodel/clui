import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalogSchema } from '@gui-bridge/shared';
import { SchemaCache } from './SchemaCache.js';

let root: string;
vi.mock('../paths.js', () => ({ getProjectsDir: () => root }));

describe('classic schema cache', () => {
  beforeEach(() => { root = fs.mkdtempSync(join(tmpdir(), 'clui-cache-')); });
  afterEach(() => { fs.rmSync(root, { force: true, recursive: true }); });

  it('refuses unresolved and dangerous replacements and leaves good bytes unchanged', () => {
    const cache = new SchemaCache();
    const schema = catalogSchema('jgm--pandoc')!;
    cache.save('cache', schema);
    const file = join(root, 'cache', 'schema.json');
    const before = fs.readFileSync(file);
    const broken = structuredClone(schema);
    broken.workflows[0].execute.args = ['-o', '/output/result.html'];
    expect(() => cache.save('cache', broken)).toThrow(/unused/i);
    broken.workflows[0].execute = { shellScript: 'rm -rf /input/file/{file}', outputDir: '/output' };
    expect(() => cache.saveByDockerImage(broken)).toThrow();
    expect(fs.readFileSync(file)).toEqual(before);
    expect(fs.readdirSync(join(root, 'cache'))).toEqual(['schema.json']);
    fs.writeFileSync(file, '{broken');
    expect(cache.get('cache')).toBeNull();
    expect(fs.readFileSync(file, 'utf8')).toBe('{broken');
  });

  it('pins network, ignores unrelated projects, and never writes live installations', () => {
    const cache = new SchemaCache();
    const schema = catalogSchema('jgm--pandoc')!;
    cache.save('cache', schema);
    const changed = structuredClone(schema);
    changed.workflows[0].execute.network = true;
    expect(cache.saveByDockerImage({ ...changed, projectId: 'other' })).toBe(false);
    expect(cache.saveByDockerImage(changed)).toBe(true);
    expect(cache.get('cache')!.workflows[0].execute.network).toBe(false);
    fs.writeFileSync(join(root, 'cache', 'meta.json'), '{}');
    expect(cache.saveByDockerImage(changed)).toBe(false);
    expect(() => cache.save('cache', schema)).toThrow(/installed/);
    expect(() => cache.save('../other', schema)).toThrow(/key/);
  });
});
