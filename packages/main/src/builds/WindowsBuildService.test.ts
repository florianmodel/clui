import { describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
vi.mock('electron', () => ({ safeStorage: { isEncryptionAvailable: vi.fn(() => true), encryptString: vi.fn((s: string) => Buffer.from(`cipher:${s}`)), decryptString: vi.fn((b: Buffer) => b.toString().replace(/^cipher:/, '')) } }));
import { BuildSettingsStore } from './BuildSettingsStore.js';
import { WindowsBuildService } from './WindowsBuildService.js';
import { WINDOWS_BUILD_WORKFLOW } from './workflow-template.js';
const sourceCommit = 'a'.repeat(40), buildCommit = 'b'.repeat(40);
type Fetch = (input: Parameters<typeof fetch>[0], init?: RequestInit) => Promise<Response>;
const body = (v: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(v), { status });
const urlOf = (v: Parameters<typeof fetch>[0]) => String(v);
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }
async function temp() { return fs.mkdtemp(path.join(os.tmpdir(), 'clui-build-')); }
async function configured(dir: string) { const s = new BuildSettingsStore(path.join(dir, 'settings.json')); s.configure({ repository: 'owner/builds', ref: 'main', token: 'secret-token' }); return s; }
function github() { const calls: Array<{ url: string; init: RequestInit }> = []; const fetcher = vi.fn<Fetch>(async (input, init = {}) => { const url = urlOf(input); calls.push({ url, init }); if (url.includes('/contents/')) return body({ encoding: 'base64', content: Buffer.from(WINDOWS_BUILD_WORKFLOW).toString('base64') }); if (url.includes('/yt-dlp/yt-dlp/commits/') || url.includes('/junegunn/fzf/commits/')) return body({ sha: sourceCommit }); if (url.includes('/commits/')) return body({ sha: buildCommit }); if (url.endsWith('/dispatches')) return body({}, 204); if (url.includes('/artifacts')) return body({ artifacts: [] }); if (url.includes('/actions/workflows/')) return body({ workflow_runs: [] }); return body({}, 404); }); return { fetcher, calls }; }

describe('WindowsBuildService', () => {
  it.each([403, 422])('records a definitive dispatch rejection (%s) as failed', async (status) => {
    const dir = await temp(), store = await configured(dir), mock = github();
    mock.fetcher.mockImplementation(async (input, init = {}) => {
      const url = urlOf(input);
      mock.calls.push({ url, init });
      if (url.endsWith('/dispatches')) return body({ message: 'rejected' }, status);
      if (url.includes('/contents/')) return body({ encoding: 'base64', content: Buffer.from(WINDOWS_BUILD_WORKFLOW).toString('base64') });
      if (url.includes('/yt-dlp/yt-dlp/commits/') || url.includes('/junegunn/fzf/commits/')) return body({ sha: sourceCommit });
      if (url.includes('/commits/')) return body({ sha: buildCommit });
      return body({}, 404);
    });
    const service = new WindowsBuildService(path.join(dir, 'jobs'), store, mock.fetcher);

    const job = await service.start({ recipe: 'yt-dlp', commit: sourceCommit });

    expect(job.state).toBe('failed');
    expect(job.message).toContain(`GitHub request failed (${status})`);
    expect(mock.calls.filter(call => call.url.endsWith('/dispatches'))).toHaveLength(1);
  });

  it('keeps a timed-out dispatch recoverable without redispatching and allows cancel when no run exists', async () => {
    const dir = await temp(), store = await configured(dir), mock = github();
    let dispatches = 0;
    mock.fetcher.mockImplementation(async (input, init = {}) => {
      const url = urlOf(input);
      mock.calls.push({ url, init });
      if (url.endsWith('/dispatches')) { dispatches += 1; throw new Error('request timed out'); }
      if (url.includes('/contents/')) return body({ encoding: 'base64', content: Buffer.from(WINDOWS_BUILD_WORKFLOW).toString('base64') });
      if (url.includes('/yt-dlp/yt-dlp/commits/') || url.includes('/junegunn/fzf/commits/')) return body({ sha: sourceCommit });
      if (url.includes('/commits/')) return body({ sha: buildCommit });
      if (url.includes('/actions/workflows/')) return body({ workflow_runs: [] });
      return body({}, 404);
    });
    const service = new WindowsBuildService(path.join(dir, 'jobs'), store, mock.fetcher);

    const interrupted = await service.start({ recipe: 'yt-dlp', commit: sourceCommit });
    expect(interrupted.state).toBe('interrupted');
    expect((await service.start({ recipe: 'yt-dlp', commit: sourceCommit })).jobId).toBe(interrupted.jobId);
    expect(dispatches).toBe(1);
    expect((await service.refresh(interrupted.jobId)).state).toBe('interrupted');
    expect((await service.cancel(interrupted.jobId)).state).toBe('canceling');
    expect((await service.start({ recipe: 'yt-dlp', commit: sourceCommit })).jobId).toBe(interrupted.jobId);
    expect(dispatches).toBe(1);
  });

  it('keeps cancellation pending when the run appears after an initial empty listing', async () => {
    const dir = await temp(), store = await configured(dir), mock = github(), service = new WindowsBuildService(path.join(dir, 'jobs'), store, mock.fetcher);
    const job = await service.start({ recipe: 'fzf', commit: sourceCommit });
    let listings = 0, canceled = false;
    mock.fetcher.mockImplementation(async input => {
      const url = urlOf(input);
      if (url.includes('/actions/workflows/')) {
        listings += 1;
        if (listings <= 2) return body({ workflow_runs: [] });
        return body({ workflow_runs: [{ id: 9, head_sha: buildCommit, display_title: `CLUI build ${job.jobId}`, status: canceled ? 'completed' : 'in_progress', conclusion: canceled ? 'cancelled' : null }] });
      }
      if (url.endsWith('/actions/runs/9/cancel')) { canceled = true; return body({}, 202); }
      if (url.endsWith('/actions/runs/9')) return body({ id: 9, head_sha: buildCommit, display_title: `CLUI build ${job.jobId}`, status: canceled ? 'completed' : 'in_progress', conclusion: canceled ? 'cancelled' : null });
      return body({}, 404);
    });

    expect((await service.refresh(job.jobId)).state).toBe('queued');
    expect((await service.cancel(job.jobId)).state).toBe('canceling');
    expect((await service.refresh(job.jobId)).state).toBe('canceling');
    expect((await service.refresh(job.jobId)).state).toBe('canceled');
    expect(mock.calls.filter(call => call.url.endsWith('/actions/workflows/clui-windows-build.yml/dispatches'))).toHaveLength(1);
  });

  it('does not let an in-flight empty listing clobber a definitive dispatch failure', async () => {
    const dir = await temp(), store = await configured(dir), listing = deferred<Response>(), dispatch = deferred<Response>(), mock = github();
    mock.fetcher.mockImplementation(async (input) => {
      const url = urlOf(input);
      if (url.endsWith('/dispatches')) return dispatch.promise;
      if (url.includes('/actions/workflows/')) return listing.promise;
      if (url.includes('/contents/')) return body({ encoding: 'base64', content: Buffer.from(WINDOWS_BUILD_WORKFLOW).toString('base64') });
      if (url.includes('/yt-dlp/yt-dlp/commits/') || url.includes('/junegunn/fzf/commits/')) return body({ sha: sourceCommit });
      if (url.includes('/commits/')) return body({ sha: buildCommit });
      return body({}, 404);
    });
    const service = new WindowsBuildService(path.join(dir, 'jobs'), store, mock.fetcher);
    const starting = service.start({ recipe: 'yt-dlp', commit: sourceCommit });
    while (!mock.fetcher.mock.calls.some(([input]) => urlOf(input).endsWith('/dispatches'))) await Promise.resolve();
    const refreshing = service.refresh((await service.list())[0].jobId);
    dispatch.resolve(body({ message: 'forbidden' }, 403));
    expect((await starting).state).toBe('failed');
    listing.resolve(body({ workflow_runs: [] }));
    expect((await refreshing).state).toBe('failed');
  });

  it('recovers persisted pre-dispatch jobs to a terminal state on restart', async () => {
    const dir = await temp(), store = await configured(dir), jobs = path.join(dir, 'jobs'), id = '00000000-0000-4000-8000-000000000000';
    await fs.mkdir(jobs);
    await fs.writeFile(path.join(jobs, `${id}.json`), JSON.stringify({ jobId: id, recipe: 'fzf', repository: 'junegunn/fzf', commit: sourceCommit, state: 'dispatching', message: 'Checking', createdAt: '', updatedAt: '', buildRepository: 'owner/builds', buildRef: 'main', dispatchAttempted: false }));
    const service = new WindowsBuildService(jobs, store, github().fetcher);
    expect(service.list()[0].state).toBe('failed');
  });

  it('verifies immutable workflow and dispatches exact source inputs', async () => { const dir = await temp(), store = await configured(dir), mock = github(), service = new WindowsBuildService(path.join(dir, 'jobs'), store, mock.fetcher); const job = await service.start({ recipe: 'yt-dlp', commit: sourceCommit }); expect(job.state).toBe('queued'); expect(job.repository).toBe('yt-dlp/yt-dlp'); const wf = mock.calls.find(c => c.url.includes('/contents/'))!; expect(wf.url).toContain(`ref=${buildCommit}`); const source = mock.calls.find(c => c.url.includes('/yt-dlp/yt-dlp/commits/'))!; expect(source.init.headers as Record<string, string>).not.toHaveProperty('Authorization'); const dispatch = mock.calls.find(c => c.url.endsWith('/dispatches'))!; expect(JSON.parse(String(dispatch.init.body))).toMatchObject({ ref: 'main', inputs: { recipe: 'yt-dlp', commit: sourceCommit, job_id: job.jobId } }); });
  it('correlates build head SHA and title and requires a nonexpired artifact with size', async () => { const dir = await temp(), store = await configured(dir), mock = github(), service = new WindowsBuildService(path.join(dir, 'jobs'), store, mock.fetcher); const job = await service.start({ recipe: 'fzf', commit: sourceCommit }); mock.fetcher.mockImplementation(async input => { const url = urlOf(input); if (url.includes('/artifacts')) return body({ artifacts: [{ name: `clui-windows-${job.jobId}`, expired: false, size_in_bytes: 100 }] }); if (url.includes('/runs')) return body({ workflow_runs: [{ id: 2, head_sha: buildCommit, display_title: `CLUI build ${job.jobId}`, status: 'completed', conclusion: 'success' }] }); return body({}, 404); }); expect((await service.refresh(job.jobId)).state).toBe('complete'); expect(service.getRunUrl(job.jobId)).toContain('/actions/runs/2'); });
  it('fails missing or expired artifacts and workflow mismatch', async () => { const dir = await temp(), store = await configured(dir), mock = github(), service = new WindowsBuildService(path.join(dir, 'jobs'), store, mock.fetcher); const job = await service.start({ recipe: 'fzf', commit: sourceCommit }); mock.fetcher.mockImplementation(async input => urlOf(input).includes('/runs') ? body({ workflow_runs: [{ id: 3, head_sha: buildCommit, display_title: `CLUI build ${job.jobId}`, status: 'completed', conclusion: 'success' }] }) : body({ artifacts: [{ name: `clui-windows-${job.jobId}`, expired: true, size_in_bytes: 100 }] })); expect((await service.refresh(job.jobId)).state).toBe('failed'); const mismatch = github(); mismatch.fetcher.mockImplementation(async input => urlOf(input).includes('/contents/') ? body({ encoding: 'base64', content: Buffer.from('wrong').toString('base64') }) : body({ sha: buildCommit })); const failed = new WindowsBuildService(path.join(dir, 'mismatch'), store, mismatch.fetcher); expect((await failed.start({ recipe: 'fzf', commit: sourceCommit })).state).toBe('failed'); });
  it('reconnects persisted cancellation intent and maps GitHub cancellation', async () => { const dir = await temp(), store = await configured(dir), mock = github(), service = new WindowsBuildService(path.join(dir, 'jobs'), store, mock.fetcher); const job = await service.start({ recipe: 'fzf', commit: sourceCommit }); const file = path.join(dir, 'jobs', `${job.jobId}.json`); const saved = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>; saved.workflowCommit = buildCommit; saved.runId = 7; saved.state = 'canceling'; saved.cancellationRequested = true; await fs.writeFile(file, JSON.stringify(saved)); const restarted = new WindowsBuildService(path.join(dir, 'jobs'), store, mock.fetcher); let canceled = false; mock.fetcher.mockImplementation(async input => { const url = urlOf(input); if (url.endsWith('/cancel')) { canceled = true; return body({}, 202); } if (url.endsWith('/actions/runs/7')) return body({ id: 7, head_sha: buildCommit, display_title: `CLUI build ${job.jobId}`, status: canceled ? 'completed' : 'in_progress', conclusion: canceled ? 'cancelled' : null }); if (url.includes('/runs')) return body({ workflow_runs: [{ id: 7, head_sha: buildCommit, display_title: `CLUI build ${job.jobId}`, status: canceled ? 'completed' : 'in_progress', conclusion: canceled ? 'cancelled' : null }] }); return body({}, 404); }); expect((await restarted.refresh(job.jobId)).state).toBe('canceling'); expect(mock.fetcher.mock.calls.some(([input, init]) => String(input).endsWith('/actions/runs/7/cancel') && init?.method === 'POST')).toBe(true); expect((await restarted.refresh(job.jobId)).state).toBe('canceled'); });
  it('rejects forged records, invalid refs, and keeps settings secret', async () => { const dir = await temp(), store = await configured(dir); expect(() => store.configure({ repository: '../evil/builds', ref: 'main', token: 'x' })).toThrow(); const jobs = path.join(dir, 'jobs'); await fs.mkdir(jobs); const id = '00000000-0000-4000-8000-000000000000'; await fs.writeFile(path.join(jobs, `${id}.json`), JSON.stringify({ jobId: id, recipe: 'fzf', repository: 'junegunn/fzf', commit: sourceCommit, state: 'queued', message: 'x', createdAt: '', updatedAt: '', buildRepository: 'evil.example/x', buildRef: 'main' })); const service = new WindowsBuildService(jobs, store, github().fetcher); expect(service.list()).toHaveLength(0); expect(await fs.readFile(path.join(dir, 'settings.json'), 'utf8')).not.toContain('secret-token'); });
});
