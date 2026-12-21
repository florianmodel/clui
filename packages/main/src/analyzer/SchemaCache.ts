import { randomUUID } from 'node:crypto';
import { SchemaValidator } from './SchemaValidator.js';
import * as fs from 'fs';
import * as path from 'path';
import type { UISchema, CapabilityDump } from '@gui-bridge/shared';
import { getProjectsDir } from '../paths.js';
import { pinNetworkToStored } from '../projects/FixedJob.js';

export class SchemaCache {
  private baseDir: string;
  private validator = new SchemaValidator();

  private directory(key: string): string {
    if (!key || key === '.' || key === '..' || /[\\/]/.test(key)) throw new Error('Invalid schema cache key.');
    return path.join(this.baseDir, key);
  }

  private write(cacheKey: string, name: string, data: unknown): void {
    const dir = this.directory(cacheKey);
    fs.mkdirSync(dir, { recursive: true });
    const temp = path.join(dir, '.' + randomUUID() + '.tmp');
    try {
      fs.writeFileSync(temp, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, path.join(dir, name));
    } finally { fs.rmSync(temp, { force: true }); }
  }

  constructor() {
    this.baseDir = getProjectsDir();
  }

  get(cacheKey: string): UISchema | null {
    const schemaPath = path.join(this.directory(cacheKey), 'schema.json');
    try {
      const content = fs.readFileSync(schemaPath, 'utf8');
      const schema = JSON.parse(content) as UISchema;
      this.validator.validateForStorage(schema);
      return schema;
    } catch {
      return null;
    }
  }

  save(cacheKey: string, schema: UISchema): void {
    this.validator.validateForStorage(schema);
    if (fs.existsSync(path.join(this.directory(cacheKey), 'meta.json'))) {
      throw new Error('An installed setup cannot be replaced by a cached job.');
    }
    this.write(cacheKey, 'schema.json', schema);
  }

  /** Load a cached CapabilityDump, or null if not found. */
  getDump(cacheKey: string): CapabilityDump | null {
    const dumpPath = path.join(this.directory(cacheKey), 'capability-dump.json');
    try {
      const content = fs.readFileSync(dumpPath, 'utf8');
      return JSON.parse(content) as CapabilityDump;
    } catch {
      return null;
    }
  }

  saveDump(cacheKey: string, dump: CapabilityDump): void {
    this.write(cacheKey, 'capability-dump.json', dump);
  }

  invalidate(cacheKey: string): void {
    const schemaPath = path.join(this.directory(cacheKey), 'schema.json');
    try {
      fs.unlinkSync(schemaPath);
    } catch {
      // ignore if not found
    }
  }

  /**
   * Find a cached schema whose dockerImage matches and overwrite it.
   * Returns true if a match was found and saved; false if no cached entry exists
   * (e.g. for bundled example schemas that live in the repo, not in the cache).
   * The schema comes from the renderer: each job keeps the stored copy's
   * internet setting (see pinNetworkToStored).
   */
  saveByDockerImage(schema: UISchema): boolean {
    if (!fs.existsSync(this.baseDir)) return false;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.baseDir, { withFileTypes: true });
    } catch {
      return false;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (fs.existsSync(path.join(this.directory(entry.name), 'meta.json'))) continue;
      const existing = this.get(entry.name);
      if (existing?.dockerImage === schema.dockerImage && existing.projectId === schema.projectId) {
        this.save(entry.name, pinNetworkToStored(schema, existing));
        return true;
      }
    }

    return false;
  }

  /** Build a stable cache key from repo dir + docker image */
  static buildKey(repoDir: string, dockerImage: string): string {
    const repoName = path.basename(repoDir);
    // Sanitize docker image tag for use as directory name
    const imagePart = dockerImage.replace(/[/:]/g, '-');
    return `${repoName}--${imagePart}`;
  }
}
