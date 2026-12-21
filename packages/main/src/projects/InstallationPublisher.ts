import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import type { ProjectMeta, UISchema } from '@gui-bridge/shared';
import type { DockerManager } from '../docker/DockerManager.js';
import type { SchemaValidator } from '../analyzer/SchemaValidator.js';
import { WebAppDetector, type WebAppRuntime } from '../web/index.js';
import { ownedImageTag, ProjectRollbackError, publishProjectFiles, removeStagingDir, writeJsonAtomic } from './project-publication.js';

export const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
export const REPO_RE = /^[A-Za-z0-9._-]+$/;

/** The manager's state that publication reads and invalidates. */
export interface PublisherHost {
  docker: DockerManager;
  webApps: WebAppRuntime;
  launchedWebApps: ReadonlyMap<string, string>;
  metadataCache: Map<string, ProjectMeta>;
  schemaValidator: SchemaValidator;
  getProjectDir: (projectId: string) => string;
  getMeta: (projectId: string) => ProjectMeta | null;
}

/** Puts verified installations in place and keeps the previous one restorable. */
export class InstallationPublisher {
  constructor(private readonly host: PublisherHost) {}

  /** Publish the verified repository, schema and metadata together. */
  publishInstallation(stagingDir: string, meta: ProjectMeta, schema?: UISchema): void {
    const projectDir = this.host.getProjectDir(meta.projectId);
    const url = this.host.launchedWebApps.get(meta.projectId);
    if (url && this.host.webApps.ownsUrl(meta.projectId, url)) {
      throw new Error('Stop the running web application before replacing it.');
    }
    const current = this.host.getMeta(meta.projectId);
    if (current?.status === 'ready' && (meta.status !== 'ready' || (meta.projectType !== 'web-app' && !schema))) {
      throw new Error('The replacement is incomplete. Your existing installation was kept.');
    }
    const backupDir = path.join(projectDir, '.previous');
    const olderDir = path.join(projectDir, `.older-${randomUUID()}`);
    const stagedMeta = path.join(stagingDir, 'meta.json');
    const stagedSchema = path.join(stagingDir, 'schema.json');
    const schemaPath = path.join(projectDir, 'schema.json');
    writeJsonAtomic(stagedMeta, {
      ...meta,
      repoDir: path.join(projectDir, 'repo'),
      schemaPath: schema ? schemaPath : undefined,
    });
    if (schema) {
      this.host.schemaValidator.validateForStorage(schema);
      writeJsonAtomic(stagedSchema, schema);
    }
    const hadPrevious = !!this.host.getMeta(meta.projectId);
    const hadBackup = fs.existsSync(backupDir);
    const priorBackup = hadBackup ? this.readRollbackBackup(meta.projectId, backupDir) : null;
    if (hadBackup) fs.renameSync(backupDir, olderDir);
    try {
      fs.mkdirSync(backupDir);
      publishProjectFiles(stagingDir, [
        { staged: meta.repoDir, target: path.join(projectDir, 'repo') },
        { staged: schema ? stagedSchema : undefined, target: schemaPath },
        { staged: stagedMeta, target: path.join(projectDir, 'meta.json') },
      ], backupDir);
    } catch (error) {
      if (!(error instanceof ProjectRollbackError)) {
        fs.rmSync(backupDir, { recursive: true, force: true });
        if (hadBackup) fs.renameSync(olderDir, backupDir);
      }
      throw error;
    } finally {
      this.host.metadataCache.delete(path.join(projectDir, 'meta.json'));
    }
    const validBackup = hadPrevious && this.readRollbackBackup(meta.projectId, backupDir);
    if (!validBackup) {
      try {
        fs.rmSync(backupDir, { recursive: true, force: true });
        if (hadBackup && priorBackup) fs.renameSync(olderDir, backupDir);
      } catch { /* Published successfully. */ }
      if (hadBackup && priorBackup) return;
    }
    if (hadBackup) {
      try {
        const obsolete = priorBackup?.meta;
        if (obsolete && obsolete.executionMode !== 'native' && ownedImageTag(meta.projectId, obsolete.dockerImage) &&
            obsolete.dockerImage !== current?.dockerImage && obsolete.dockerImage !== meta.dockerImage) {
          void this.host.docker.removeImage(obsolete.dockerImage).catch(() => {});
        }
      } catch { /* An incomplete backup may have no image. */ }
      try { fs.rmSync(olderDir, { recursive: true, force: true }); } catch { /* Published successfully. */ }
    }
  }

  async publishVerifiedSchema(meta: ProjectMeta, schema: UISchema): Promise<void> {
    const stagingDir = fs.mkdtempSync(path.join(this.host.getProjectDir(meta.projectId), '.schema-'));
    let keepStagingDir = false;
    try {
      this.publishStagedProject(meta, schema, stagingDir);
    } catch (error) {
      keepStagingDir = error instanceof ProjectRollbackError;
      throw error;
    } finally {
      if (!keepStagingDir) await removeStagingDir(stagingDir);
    }
  }

  private publishStagedProject(
    meta: ProjectMeta,
    schema: UISchema,
    stagingDir: string,
    files: { staged: string; target: string }[] = [],
  ): void {
    const projectDir = this.host.getProjectDir(meta.projectId);
    const schemaPath = path.join(projectDir, 'schema.json');
    const metaPath = path.join(projectDir, 'meta.json');
    const stagedSchema = path.join(stagingDir, 'schema.json');
    const stagedMeta = path.join(stagingDir, 'meta.json');
    this.host.schemaValidator.validateForStorage(schema);
    writeJsonAtomic(stagedSchema, schema);
    writeJsonAtomic(stagedMeta, { ...meta, schemaPath });
    try {
      publishProjectFiles(stagingDir, [...files, { staged: stagedSchema, target: schemaPath }, { staged: stagedMeta, target: metaPath }]);
    } finally {
      this.host.metadataCache.delete(metaPath);
    }
  }

  /** Read fixed backup paths only. Stored paths are checked against the
   * project's canonical locations before they can be used for restoration. */
  readRollbackBackup(projectId: string, dir: string): { meta: ProjectMeta; schema?: UISchema } | null {
    try {
      const projectDir = this.host.getProjectDir(projectId);
      if (!fs.lstatSync(dir).isDirectory() ||
          !fs.lstatSync(path.join(dir, 'previous-0')).isDirectory() ||
          !fs.lstatSync(path.join(dir, 'previous-2')).isFile()) return null;
      const meta = JSON.parse(fs.readFileSync(path.join(dir, 'previous-2'), 'utf8')) as ProjectMeta;
      if (meta.projectId !== projectId || meta.status !== 'ready' ||
          typeof meta.owner !== 'string' || typeof meta.repo !== 'string' ||
          !OWNER_RE.test(meta.owner) || !REPO_RE.test(meta.repo) ||
          `${meta.owner}--${meta.repo}` !== projectId ||
          meta.fullName !== `${meta.owner}/${meta.repo}` ||
          (meta.projectType !== undefined && !['cli', 'web-app'].includes(meta.projectType)) ||
          (meta.executionMode !== undefined && !['native', 'docker', 'web'].includes(meta.executionMode)) ||
          meta.repoDir !== path.join(projectDir, 'repo') ||
          typeof meta.dockerImage !== 'string' || typeof meta.installedAt !== 'string' ||
          typeof meta.fullName !== 'string' || typeof meta.description !== 'string' ||
          typeof meta.language !== 'string' || !Number.isFinite(meta.stars)) return null;
      if (meta.projectType === 'web-app' || meta.executionMode === 'web') {
        const app = meta.webApp;
        if (meta.projectType !== 'web-app' || meta.executionMode !== 'web' ||
            meta.dockerImage !== '' ||
            app?.packageManager !== 'npm' || !['dev', 'start', 'serve', 'preview'].includes(app.startScript) ||
            (app.setupScript !== undefined && app.setupScript !== 'setup:local') ||
            !fs.lstatSync(path.join(dir, 'previous-0', 'package.json')).isFile() ||
            meta.schemaPath !== undefined) return null;
        const detected = WebAppDetector.detect(path.join(dir, 'previous-0'));
        if (!detected || detected.startScript !== app.startScript || detected.setupScript !== app.setupScript) return null;
        return { meta };
      }
      if (meta.schemaPath !== path.join(projectDir, 'schema.json') ||
          !fs.lstatSync(path.join(dir, 'previous-1')).isFile()) return null;
      const schema = JSON.parse(fs.readFileSync(path.join(dir, 'previous-1'), 'utf8')) as UISchema;
      if (schema.projectId !== projectId) return null;
      if (meta.executionMode === 'native') {
        if (typeof meta.nativeBinary !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(meta.nativeBinary) ||
            schema.dockerImage !== 'native:' + meta.nativeBinary) return null;
      } else if (!ownedImageTag(projectId, meta.dockerImage) || schema.dockerImage !== meta.dockerImage) return null;
      this.host.schemaValidator.validateForStorage(schema);
      return { meta, schema };
    } catch { return null; }
  }

  /** Retag the previous image before releasing its public name. On any failure
   * leave the original tag in place so the backup remains runnable. */
  async retainRollbackImage(projectDir: string, original: string): Promise<void> {
    const projectId = path.basename(projectDir);
    if (!ownedImageTag(projectId, original) || !this.readRollbackBackup(projectId, path.join(projectDir, '.previous'))) return;
    const repository = `gui-bridge-${path.basename(projectDir).toLowerCase()}`;
    const tag = `rollback-${randomUUID()}`;
    const alias = `${repository}:${tag}`;
    const backupDir = path.join(projectDir, '.previous');
    const metaPath = path.join(backupDir, 'previous-2');
    const schemaPath = path.join(backupDir, 'previous-1');
    let originalSchema: UISchema | undefined;
    try {
      await this.host.docker.tagImage(original, repository, tag);
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ProjectMeta;
      if (fs.existsSync(schemaPath)) {
        const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8')) as UISchema;
        originalSchema = schema;
        writeJsonAtomic(schemaPath, { ...schema, dockerImage: alias });
      }
      writeJsonAtomic(metaPath, { ...meta, dockerImage: alias });
      await this.host.docker.removeImage(original);
    } catch {
      // If the metadata write failed, keep the backup pointing at the
      // original tag. The original image has not yet been removed.
      if (originalSchema) {
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ProjectMeta;
          if (meta.dockerImage === original) writeJsonAtomic(schemaPath, originalSchema);
        } catch { /* Leave both image tags available for recovery. */ }
      }
    }
  }
}
