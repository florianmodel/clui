import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { ExportCandidate, ExportJob } from '@gui-bridge/shared';
import { ExportJobStore, type StoredExportJob, isExportCandidate } from './ExportJobStore.js';
import { ReleaseArtifactResolver, type ResolvedExportCandidate } from './ReleaseArtifactResolver.js';
import { MAX_ARTIFACT_BYTES } from './ArtifactValidation.js';

export interface ArtifactResolver {
  inspect(repository: string): Promise<ResolvedExportCandidate>;
  download(candidate: ResolvedExportCandidate, destination: string, signal: AbortSignal, onBytes: (bytes: number) => void): Promise<{ sha256: string }>;
}

const ACTIVE = new Set(['queued', 'downloading', 'verifying', 'canceling']);
const MAX_CANDIDATES = 50;

export class ArtifactExportService {
  private readonly store: ExportJobStore;
  private readonly resolver: ArtifactResolver;
  private readonly onProgress?: (job: ExportJob) => void;
  private readonly candidates = new Map<string, ResolvedExportCandidate>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly running = new Set<string>();
  private readonly progressAt = new Map<string, { time: number; bytes: number }>();
  private shutdownRequested = false;

  constructor(root: string, resolver: ArtifactResolver = new ReleaseArtifactResolver(), onProgress?: (job: ExportJob) => void) {
    this.store = new ExportJobStore(root);
    this.resolver = resolver;
    this.onProgress = onProgress;
    for (const job of this.store.markActiveInterrupted()) this.emit(job);
  }

  async inspect(repository: string): Promise<ExportCandidate> {
    const resolved = await this.resolver.inspect(repository);
    if (!isExportCandidate(resolved.public)) throw new Error('Resolver returned an invalid export candidate.');
    this.candidates.set(resolved.public.candidateId, resolved);
    while (this.candidates.size > MAX_CANDIDATES) this.candidates.delete(this.candidates.keys().next().value!);
    return structuredClone(resolved.public);
  }

  start(candidateId: string): ExportJob {
    if (this.shutdownRequested) throw new Error('Export service is shutting down.');
    const candidate = this.candidates.get(candidateId);
    if (!candidate) throw new Error('Export candidate has expired; inspect the repository again.');
    const existing = this.store.list().find(j => j.candidate.candidateId === candidateId && (ACTIVE.has(j.state) || j.state === 'complete'));
    if (existing) return this.publicJob(existing);
    if (this.store.list().filter((j) => ACTIVE.has(j.state)).length >= 2) throw new Error('Too many exports are active; wait for one to finish.');
    const now = new Date().toISOString();
    const jobId = randomUUID();
    const job: StoredExportJob = { jobId, candidate: structuredClone(candidate.public), state: 'queued', sequence: 0, message: 'Queued', bytesDownloaded: 0, createdAt: now, updatedAt: now,
      internalPath: path.join(this.store.root, 'artifacts', jobId, candidate.expectedExecutable), expectedExecutable: candidate.expectedExecutable, downloadUrl: candidate.downloadUrl };
    this.store.put(job); this.emit(job);
    void this.run(job, candidate);
    return this.publicJob(job);
  }

  get(jobId: string): ExportJob { const job = this.store.get(jobId); if (!job) throw new Error('Unknown export job.'); return this.publicJob(job); }
  list(): ExportJob[] { return this.store.list().map(j => this.publicJob(j)); }

  cancel(jobId: string): ExportJob {
    const job = this.store.get(jobId); if (!job) throw new Error('Unknown export job.');
    if (['complete', 'failed', 'canceled', 'interrupted'].includes(job.state)) return this.publicJob(job);
    const updated = this.store.update(jobId, { state: 'canceling', message: 'Canceling…' });
    this.emit(updated); this.controllers.get(jobId)?.abort();
    return this.publicJob(updated);
  }

  async save(jobId: string, destination: string): Promise<void> {
    const job = this.store.get(jobId); if (!job || job.state !== 'complete' || !job.sha256) throw new Error('Export job is not complete.');
    const source = this.artifactPath(job); await this.assertSafeFile(source, this.store.root);
    const destinationPath = path.resolve(destination); await this.assertDestination(destinationPath);
    const actual = await this.sha256(source); if (actual !== job.sha256) throw new Error('Artifact hash no longer matches the completed job.');
    await this.atomicCopy(source, destinationPath, job.sha256);
    const manifest = path.join(path.dirname(destinationPath), `.clui-manifest-${randomUUID()}.json`);
    await this.atomicWrite(manifest, JSON.stringify({ repository: job.candidate.repository, releaseTag: job.candidate.releaseTag, releaseUrl: job.candidate.releaseUrl, assetName: job.candidate.assetName, sha256: job.sha256, upstreamDigest: job.candidate.upstreamDigest, license: job.candidate.license, licenseUrl: job.candidate.licenseUrl, verification: job.verification }, null, 2));
  }

  shutdown(): void { this.shutdownRequested = true; for (const c of this.controllers.values()) c.abort(); }

  private async run(job: StoredExportJob, candidate: ResolvedExportCandidate): Promise<void> {
    while (this.running.size >= 2 && !this.shutdownRequested) await new Promise<void>(resolve => setTimeout(resolve, 10));
    this.running.add(job.jobId); const controller = new AbortController(); this.controllers.set(job.jobId, controller);
    const dir = path.join(this.store.root, 'artifacts', job.jobId);
    const partial = path.join(dir, '.partial');
    try {
      const dir = path.join(this.store.root, 'artifacts', job.jobId); await this.ensureSafeArtifactDir(dir);
      if (this.shutdownRequested) throw new Error('Interrupted by shutdown.');
      if (this.store.get(job.jobId)?.state === 'canceling') throw new Error('Canceled');
      this.update(job.jobId, { state: 'downloading', message: 'Downloading' });
      const result = await this.resolver.download(candidate, partial, controller.signal, bytes => { const current = this.store.get(job.jobId); if (!current) return; const now = Date.now(); const previous = this.progressAt.get(job.jobId) ?? { time: 0, bytes: 0 }; if (now - previous.time >= 200 || bytes - previous.bytes >= 1024 * 1024) { this.progressAt.set(job.jobId, { time: now, bytes }); this.update(job.jobId, { bytesDownloaded: bytes }); } });
      this.update(job.jobId, { bytesDownloaded: candidate.public.size });
      this.update(job.jobId, { state: 'verifying', message: 'Verifying' });
      if (controller.signal.aborted || this.shutdownRequested) throw new Error('Canceled');
      if (!result?.sha256 || result.sha256 !== await this.sha256(partial)) throw new Error('Downloaded artifact hash mismatch.');
      const expected = candidate.public.format === 'zip' ? candidate.public.assetName : candidate.expectedExecutable;
      if (path.basename(expected) !== expected || expected.includes('..') || !expected) throw new Error('Invalid expected executable name.');
      await this.assertSafeFile(partial, dir); await fsp.rename(partial, path.join(dir, expected));
      const complete = this.store.update(job.jobId, { state: 'complete', message: 'Complete', sha256: result.sha256, verification: 'untested-on-windows' }); this.emit(complete);
    } catch (error) {
      const current = this.store.get(job.jobId); if (!current) return;
      const canceled = controller.signal.aborted || current.state === 'canceling' || this.shutdownRequested;
      const state = this.shutdownRequested ? 'interrupted' : canceled ? 'canceled' : 'failed';
      const updated = this.store.update(job.jobId, { state, message: canceled ? 'Canceled' : 'Export failed.', error: error instanceof Error ? error.message : String(error) }); this.emit(updated);
      try { if (fs.existsSync(partial) && !fs.lstatSync(partial).isSymbolicLink()) fs.unlinkSync(partial); } catch { /* cleanup only */ }
    } finally { this.controllers.delete(job.jobId); this.progressAt.delete(job.jobId); this.running.delete(job.jobId); }
  }

  private update(id: string, patch: Partial<StoredExportJob>): void { const job = this.store.update(id, patch); this.emit(job); }
  private emit(job: StoredExportJob): void { this.onProgress?.(this.publicJob(job)); }
  private publicJob(job: StoredExportJob): ExportJob { const { internalPath: _, expectedExecutable: __, downloadUrl: ___, ...publicJob } = structuredClone(job); return publicJob; }
  private artifactPath(job: StoredExportJob): string {
    const name = job.candidate.format === 'zip' ? job.candidate.assetName : job.expectedExecutable ?? job.candidate.assetName;
    if (!name || path.basename(name) !== name || name.includes('..')) throw new Error('Stored artifact metadata is invalid.');
    return path.join(this.store.root, 'artifacts', job.jobId, name);
  }
  private async sha256(file: string): Promise<string> { const hash = createHash('sha256'); for await (const chunk of fs.createReadStream(file)) hash.update(chunk); return hash.digest('hex'); }
  private async assertSafeFile(file: string, root: string): Promise<void> { const resolved = path.resolve(file), base = path.resolve(root); if (!resolved.startsWith(base + path.sep)) throw new Error('Path escapes export root.'); let cursor = resolved; while (cursor !== base) { const stat = await fsp.lstat(cursor); if (stat.isSymbolicLink()) throw new Error('Artifact path is unsafe.'); cursor = path.dirname(cursor); } const stat = await fsp.lstat(resolved); if (!stat.isFile()) throw new Error('Artifact path is unsafe.'); }
  private async assertDestination(file: string): Promise<void> {
    const parent = path.dirname(file); await fsp.mkdir(parent, { recursive: true });
    let cursor = await fsp.realpath(parent);
    while (true) {
      const st = await fsp.lstat(cursor); if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('Destination folder is unsafe.');
      const next = path.dirname(cursor); if (next === cursor) break; cursor = next;
    }
    try { const existing = await fsp.lstat(file); if (existing.isSymbolicLink()) throw new Error('Destination is a symlink.'); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  }
  private async ensureSafeArtifactDir(dir: string): Promise<void> {
    const base = path.resolve(this.store.root); const resolved = path.resolve(dir);
    if (!resolved.startsWith(base + path.sep)) throw new Error('Artifact directory escapes export root.');
    const artifacts = path.join(base, 'artifacts');
    try { const st = await fsp.lstat(artifacts); if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('Artifact root is unsafe.'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; await fsp.mkdir(artifacts, { mode: 0o700 }); }
    await fsp.mkdir(resolved, { mode: 0o700 });
    for (let cursor = resolved; cursor !== base; cursor = path.dirname(cursor)) { const st = await fsp.lstat(cursor); if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('Artifact directory is unsafe.'); }
  }
  private async atomicCopy(source: string, target: string, expectedHash: string): Promise<void> {
    const handle = await fsp.open(source, 'r'); const temp = `${target}.${randomUUID()}.tmp`;
    try { const stat = await handle.stat(); if (!stat.isFile() || stat.size > MAX_ARTIFACT_BYTES) throw new Error('Artifact exceeds copy limit.'); const data = await handle.readFile(); if (data.byteLength !== stat.size) throw new Error('Artifact changed while saving.'); const hash = createHash('sha256').update(data).digest('hex'); if (hash !== expectedHash) throw new Error('Artifact hash no longer matches the completed job.'); const out = await fsp.open(temp, 'wx', 0o600); try { await out.writeFile(data); } finally { await out.close(); } await fsp.rename(temp, target); } catch (error) { try { await fsp.unlink(temp); } catch { /* cleanup */ } throw error; } finally { await handle.close(); }
  }
  private async atomicWrite(target: string, content: string): Promise<void> { const temp = `${target}.${randomUUID()}.tmp`; await fsp.writeFile(temp, content, { encoding: 'utf8', mode: 0o600 }); await fsp.rename(temp, target); }
}
