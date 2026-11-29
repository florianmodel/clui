import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ExportCandidate, ExportJob } from '@gui-bridge/shared';

export interface StoredExportJob extends ExportJob {
  /** Main-process-only fields. These are never returned by ArtifactExportService. */
  internalPath?: string;
  expectedExecutable?: string;
  downloadUrl?: string;
}

const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_JOBS = 100;

function assertDirectory(target: string): void {
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(target);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Export job root must be a real directory.');
}

export class ExportJobStore {
  readonly root: string;
  private readonly jobsDir: string;
  private readonly records = new Map<string, StoredExportJob>();

  constructor(root: string) {
    this.root = path.resolve(root);
    assertDirectory(this.root);
    this.jobsDir = path.join(this.root, 'jobs');
    assertDirectory(this.jobsDir);
    this.load();
  }

  get(jobId: string): StoredExportJob | undefined { return this.records.get(jobId); }
  list(): StoredExportJob[] { return [...this.records.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }

  put(job: StoredExportJob): void {
    this.assertId(job.jobId);
    this.records.set(job.jobId, structuredClone(job));
    this.persist(job);
    this.pruneTerminal();
  }

  update(jobId: string, patch: Partial<StoredExportJob>): StoredExportJob {
    const existing = this.records.get(jobId);
    if (!existing) throw new Error('Unknown export job.');
    const next = { ...existing, ...patch, sequence: existing.sequence + 1, updatedAt: new Date().toISOString() };
    this.records.set(jobId, next);
    this.persist(next);
    this.pruneTerminal();
    return structuredClone(next);
  }

  markActiveInterrupted(): StoredExportJob[] {
    const changed: StoredExportJob[] = [];
    for (const job of this.records.values()) {
      if (['queued', 'downloading', 'verifying', 'canceling'].includes(job.state)) {
        changed.push(this.update(job.jobId, { state: 'interrupted', message: 'Interrupted by application shutdown.' }));
      }
    }
    return changed;
  }

  private load(): void {
    for (const entry of fs.readdirSync(this.jobsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      try {
        const file = path.join(this.jobsDir, entry.name);
        if (fs.lstatSync(file).isSymbolicLink()) continue;
        const job = JSON.parse(fs.readFileSync(file, 'utf8')) as StoredExportJob;
        if (this.validStoredJob(job)) {
          const safe = structuredClone(job); delete safe.internalPath; delete safe.downloadUrl; delete safe.expectedExecutable;
          this.records.set(job.jobId, safe);
        }
      } catch { /* Corrupt records are ignored and cannot affect execution. */ }
    }
  }

  private persist(job: StoredExportJob): void {
    const file = path.join(this.jobsDir, `${job.jobId}.json`); const tmp = `${file}.${randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(job), { encoding: 'utf8', mode: 0o600 }); fs.chmodSync(tmp, 0o600); fs.renameSync(tmp, file);
  }

  private pruneTerminal(): void {
    const jobs = this.list();
    while (jobs.length > MAX_JOBS) {
      const old = jobs.find((job) => ['complete', 'failed', 'canceled', 'interrupted'].includes(job.state));
      if (!old) break;
      this.records.delete(old.jobId); jobs.splice(jobs.indexOf(old), 1);
      try { fs.unlinkSync(path.join(this.jobsDir, `${old.jobId}.json`)); } catch { /* retention cleanup */ }
    }
  }

  private validStoredJob(job: StoredExportJob): boolean {
    return !!job && this.isId(job.jobId) && isExportCandidate(job.candidate) &&
      ['queued', 'downloading', 'verifying', 'complete', 'canceling', 'canceled', 'failed', 'interrupted'].includes(job.state) &&
      Number.isSafeInteger(job.sequence) && job.sequence >= 0 && Number.isSafeInteger(job.bytesDownloaded) && job.bytesDownloaded >= 0 &&
      typeof job.createdAt === 'string' && typeof job.updatedAt === 'string' && typeof job.message === 'string' &&
      (!job.sha256 || /^[a-f0-9]{64}$/i.test(job.sha256)) &&
      (job.state !== 'complete' ? true : job.verification === 'untested-on-windows' && typeof job.sha256 === 'string');
  }

  private isId(id: string): boolean { return typeof id === 'string' && JOB_ID.test(id); }
  private assertId(id: string): void { if (!this.isId(id)) throw new Error('Invalid export job id.'); }
}

export function isExportCandidate(value: unknown): value is ExportCandidate {
  const c = value as ExportCandidate;
  return !!c && typeof c.candidateId === 'string' && typeof c.repository === 'string' &&
    typeof c.assetName === 'string' && (c.format === 'exe' || c.format === 'zip') && c.target === 'windows-x64';
}
