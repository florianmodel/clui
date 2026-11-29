import { describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ExportCandidate } from '@gui-bridge/shared';
import { ArtifactExportService, type ArtifactResolver } from './ArtifactExportService.js';

const candidate: ExportCandidate = { candidateId: 'candidate-1', repository: 'acme/tool', releaseTag: 'v1', releaseUrl: 'https://github.com/acme/tool/releases/v1', assetName: 'tool.exe', size: 3, format: 'exe', target: 'windows-x64', license: 'MIT', licenseUrl: 'https://example.test/license' };
const resolved = { public: candidate, downloadUrl: 'https://example.test/tool.exe', expectedExecutable: 'tool.exe' };

async function root() { return fs.mkdtemp(path.join(os.tmpdir(), 'clui-export-')); }
function resolver(bytes = Buffer.from('abc')): ArtifactResolver & { release: ReturnType<typeof vi.fn> } {
  const release = vi.fn(async (_c, destination: string, signal: AbortSignal, onBytes: (n: number) => void) => {
    if (signal.aborted) throw new Error('aborted');
    await fs.writeFile(destination, bytes); onBytes(bytes.length);
    return { sha256: (await import('node:crypto')).createHash('sha256').update(bytes).digest('hex') };
  });
  return { inspect: vi.fn(async () => resolved), download: release, release };
}

describe('ArtifactExportService', () => {
  it('persists a complete job and saves to the exact selected path', async () => {
    const dir = await root(); const r = resolver(); const service = new ArtifactExportService(dir, r);
    const inspected = await service.inspect('acme/tool'); const job = service.start(inspected.candidateId);
    await vi.waitFor(() => expect(service.get(job.jobId).state).toBe('complete'));
    await service.save(job.jobId, path.join(dir, 'out', 'tool.exe'));
    await service.save(job.jobId, path.join(dir, 'out', 'tool.exe'));
    expect((await fs.readFile(path.join(dir, 'out', 'tool.exe'))).toString()).toBe('abc');
    expect((await fs.readdir(path.join(dir, 'out'))).filter(n => n.includes('manifest')).length).toBe(2);
    await fs.writeFile(path.join(dir, 'artifacts', job.jobId, 'tool.exe'), 'tampered');
    await expect(service.save(job.jobId, path.join(dir, 'out', 'tampered.exe'))).rejects.toThrow('hash');
  });

  it('keeps cancellation visible until the downloader settles and removes only partial output', async () => {
    const dir = await root(); let release!: () => void;
    const r: ArtifactResolver = { inspect: vi.fn(async () => resolved), download: vi.fn(async (_c, destination, signal) => { await new Promise<void>(resolve => { release = resolve; signal.addEventListener('abort', () => {}); }); await fs.writeFile(destination, 'partial'); throw new Error('aborted'); }) };
    const service = new ArtifactExportService(dir, r); const c = await service.inspect('acme/tool'); const job = service.start(c.candidateId);
    await vi.waitFor(() => expect(service.get(job.jobId).state).toBe('downloading'));
    expect(service.cancel(job.jobId).state).toBe('canceling');
    expect(service.get(job.jobId).state).toBe('canceling'); release();
    await vi.waitFor(() => expect(service.get(job.jobId).state).toBe('canceled'));
    await expect(fs.access(path.join(dir, 'artifacts', job.jobId, '.partial'))).rejects.toThrow();
  });

  it('recovers active records as interrupted and rejects tampered output hashes', async () => {
    const dir = await root(); const r = resolver(); const first = new ArtifactExportService(dir, r); const c = await first.inspect('acme/tool');
    const job = first.start(c.candidateId); await vi.waitFor(() => expect(first.get(job.jobId).state).toBe('complete')); first.shutdown();
    const record = path.join(dir, 'jobs', `${job.jobId}.json`); const data = JSON.parse(await fs.readFile(record, 'utf8')); data.state = 'downloading'; await fs.writeFile(record, JSON.stringify(data));
    const recovered = new ArtifactExportService(dir, r); expect(recovered.get(job.jobId).state).toBe('interrupted');
    await expect(recovered.save(job.jobId, path.join(dir, 'out', 'tool.exe'))).rejects.toThrow('not complete');
  });

  it('rejects a symlinked completed artifact', async () => {
    const dir = await root(); const r = resolver(); const service = new ArtifactExportService(dir, r); const c = await service.inspect('acme/tool'); const job = service.start(c.candidateId);
    await vi.waitFor(() => expect(service.get(job.jobId).state).toBe('complete'));
    const internal = path.join(dir, 'artifacts', job.jobId, 'tool.exe'); await fs.unlink(internal); await fs.symlink('/etc/hosts', internal);
    await expect(service.save(job.jobId, path.join(dir, 'out', 'tool.exe'))).rejects.toThrow('unsafe');
  });
});
