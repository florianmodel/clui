import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { SourceBuildConfigureRequest, SourceBuildJob, SourceBuildRequest, SourceBuildSettings } from '@gui-bridge/shared';
import { BuildSettingsStore, validBuildRepository, validBuildRef } from './BuildSettingsStore.js';
import { WINDOWS_BUILD_WORKFLOW } from './workflow-template.js';

const WORKFLOW = 'clui-windows-build.yml';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const SOURCES = { 'yt-dlp': 'yt-dlp/yt-dlp', fzf: 'junegunn/fzf' } as const;
const TERMINAL = new Set(['complete', 'failed', 'canceled']);
interface Stored extends SourceBuildJob {
  buildRepository: string;
  buildRef: string;
  workflowCommit?: string;
  dispatchAttempted?: boolean;
  cancellationRequested?: boolean;
  cancelSent?: boolean;
}
interface Run { id: number; head_sha: string; display_title: string; status: string; conclusion: string | null }
class GitHubApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export class WindowsBuildService {
  private readonly jobs = new Map<string, Stored>();
  private readonly refreshes = new Map<string, Promise<SourceBuildJob>>();
  private readonly root: string;
  constructor(root: string, private readonly settingsStore: BuildSettingsStore, private readonly fetcher: typeof fetch = fetch) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(root).isSymbolicLink()) throw new Error('Build root must be a real directory.');
    this.root = fs.realpathSync(root);
    this.load();
  }

  settings(): SourceBuildSettings | null { return this.settingsStore.settings(); }
  configure(req: SourceBuildConfigureRequest): SourceBuildSettings { return this.settingsStore.configure(req); }
  list(): SourceBuildJob[] { return [...this.jobs.values()].map(job => this.public(job)); }

  async start(req: SourceBuildRequest): Promise<SourceBuildJob> {
    if (!req || !Object.hasOwn(SOURCES, req.recipe) || typeof req.commit !== 'string' || !SHA.test(req.commit)) throw new Error('Select a supported recipe and a lowercase 40-character source commit.');
    const config = this.settingsStore.settings();
    if (!config || !this.settingsStore.token()) throw new Error('Configure a build repository and secure token first.');
    const duplicate = [...this.jobs.values()].find(j => !TERMINAL.has(j.state) && j.recipe === req.recipe && j.commit === req.commit && j.buildRepository === config.repository && j.buildRef === config.ref);
    if (duplicate) return this.public(duplicate);
    if ([...this.jobs.values()].filter(j => !TERMINAL.has(j.state)).length >= 3) throw new Error('Finish or cancel an existing source build first.');
    const now = new Date().toISOString();
    const job: Stored = { jobId: randomUUID(), recipe: req.recipe, repository: SOURCES[req.recipe], commit: req.commit, state: 'dispatching', message: 'Checking the build workflow…', createdAt: now, updatedAt: now, buildRepository: config.repository, buildRef: config.ref, dispatchAttempted: false };
    this.put(job);
    let dispatchAttempted = false;
    try {
      const buildCommit = await this.resolveBuildRef(job);
      const workflow = await this.request(job, `/contents/.github/workflows/${WORKFLOW}?ref=${buildCommit}`) as { content?: unknown; encoding?: unknown };
      if (typeof workflow.content !== 'string' || workflow.encoding !== 'base64') throw new Error('Reviewed workflow is missing. Save and commit the CLUI workflow first.');
      const actual = Buffer.from(workflow.content.replace(/\s/g, ''), 'base64');
      if (createHash('sha256').update(actual).digest('hex') !== createHash('sha256').update(WINDOWS_BUILD_WORKFLOW).digest('hex')) throw new Error('The workflow differs from the CLUI template. Save and commit the current template.');
      const source = await this.api(`https://api.github.com/repos/${SOURCES[job.recipe]}/commits/${job.commit}`, 'GET') as { sha?: unknown };
      if (source.sha !== job.commit) throw new Error('The commit was not found in the selected source repository.');
      this.update(job.jobId, { workflowCommit: buildCommit });
      // Detect ordinary branch movement between inspection and dispatch.
      if (await this.resolveBuildRef(job) !== buildCommit) throw new Error('The build ref changed; inspect and start again.');
      if (this.jobs.get(job.jobId)?.cancellationRequested) return this.public(this.update(job.jobId, { state: 'canceled', message: 'Canceled before dispatch.' }));
      dispatchAttempted = true;
      this.update(job.jobId, { dispatchAttempted: true });
      await this.request(job, `/actions/workflows/${WORKFLOW}/dispatches`, 'POST', { ref: job.buildRef, inputs: { recipe: job.recipe, commit: job.commit, job_id: job.jobId } });
      const canceling = this.jobs.get(job.jobId)?.cancellationRequested;
      return this.public(this.update(job.jobId, { state: canceling ? 'canceling' : 'queued', message: canceling ? 'Waiting to cancel the GitHub run…' : 'Waiting for GitHub to start the build…' }));
    } catch (error) {
      // A definitive rejection means no run was accepted. Network/5xx failures after POST remain ambiguous;
      // reconcile using the same job ID and never automatically dispatch twice.
      const definitiveRejection = dispatchAttempted && error instanceof GitHubApiError && [400, 401, 403, 404, 405, 422, 429].includes(error.status);
      return this.public(this.update(job.jobId, { state: definitiveRejection || !dispatchAttempted ? 'failed' : 'interrupted', message: definitiveRejection || !dispatchAttempted ? error instanceof Error ? error.message.slice(0, 400) : 'Build preparation failed.' : 'Dispatch result is unknown. Refresh to find the GitHub run before retrying.' }));
    }
  }

  refresh(jobId: string): Promise<SourceBuildJob> {
    const existing = this.refreshes.get(jobId);
    if (existing) return existing;
    const operation = this.refreshJob(jobId).finally(() => this.refreshes.delete(jobId));
    this.refreshes.set(jobId, operation);
    return operation;
  }

  private async refreshJob(jobId: string): Promise<SourceBuildJob> {
    let job = this.get(jobId);
    if (TERMINAL.has(job.state)) return this.public(job);
    let run: Run | undefined;
    if (job.runId) {
      run = await this.request(job, `/actions/runs/${job.runId}`) as Run;
    } else {
      for (let page = 1; page <= 3 && !run; page++) {
        const data = await this.request(job, `/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=100&page=${page}`) as { workflow_runs?: Run[] };
        if (!Array.isArray(data.workflow_runs)) throw new Error('GitHub returned invalid build status.');
        run = data.workflow_runs.find(r => r.display_title === `CLUI build ${job.jobId}`);
        if (data.workflow_runs.length < 100) break;
      }
    }
    job = this.get(jobId); // Dispatch/cancellation state may change while the listing is in flight.
    if (TERMINAL.has(job.state)) return this.public(job);
    if (!run) {
      if (job.dispatchAttempted) {
        return this.public(this.update(jobId, { state: job.cancellationRequested ? 'canceling' : job.state, message: job.cancellationRequested ? 'Cancellation requested; waiting for GitHub to expose the run…' : job.state === 'interrupted' ? 'Dispatch result is unknown. Refresh to find the GitHub run before retrying.' : 'Waiting for GitHub to expose the dispatched run…' }));
      }
      if (job.cancellationRequested) return this.public(this.update(jobId, { state: 'canceled', message: 'Canceled before dispatch.' }));
      return this.public(job);
    }
    if (!Number.isSafeInteger(run.id) || run.id < 1 || run.display_title !== `CLUI build ${jobId}`) throw new Error('GitHub returned an unexpected build run.');
    job = this.get(jobId); // Cancellation can arrive while a status request is in flight.
    const runUrl = `https://github.com/${job.buildRepository}/actions/runs/${run.id}`;
    if (run.head_sha !== job.workflowCommit) {
      if (run.status !== 'completed') await this.request(job, `/actions/runs/${run.id}/cancel`, 'POST');
      return this.public(this.update(jobId, { state: 'failed', runId: run.id, runUrl, message: 'The build ref changed after verification. The run was canceled; use an immutable build ref.' }));
    }
    if (run.status === 'completed') {
      if (run.conclusion !== 'success') return this.public(this.update(jobId, { state: run.conclusion === 'cancelled' ? 'canceled' : 'failed', runId: run.id, runUrl, message: run.conclusion === 'cancelled' ? 'GitHub confirmed cancellation.' : 'The Windows build or fixture failed. Open the run for details.' }));
      const data = await this.request(job, `/actions/runs/${run.id}/artifacts?per_page=100`) as { artifacts?: { name: string; expired: boolean; size_in_bytes: number }[] };
      const artifact = data.artifacts?.find(a => a.name === `clui-windows-${jobId}` && a.expired === false && a.size_in_bytes > 0 && a.size_in_bytes <= 256 * 1024 * 1024);
      return this.public(this.update(jobId, { state: artifact ? 'complete' : 'failed', runId: run.id, runUrl, message: artifact ? 'Windows fixture passed. Download the final ZIP from GitHub.' : 'The expected Windows artifact is missing, expired, or too large.' }));
    }
    if (job.cancellationRequested) {
      if (!job.cancelSent) await this.request(job, `/actions/runs/${run.id}/cancel`, 'POST');
      return this.public(this.update(jobId, { state: 'canceling', cancelSent: true, runId: run.id, runUrl, message: 'Waiting for GitHub to confirm cancellation…' }));
    }
    return this.public(this.update(jobId, { state: run.status === 'in_progress' ? 'running' : 'queued', runId: run.id, runUrl, message: run.status === 'in_progress' ? 'Building and testing on Windows…' : 'Waiting for a Windows runner…' }));
  }

  async cancel(jobId: string): Promise<SourceBuildJob> {
    const job = this.get(jobId);
    if (TERMINAL.has(job.state)) return this.public(job);
    this.update(jobId, { cancellationRequested: true, state: 'canceling', message: 'Waiting to cancel the GitHub run…' });
    await this.refresh(jobId);
    // A concurrent status response can finish before it sees this intent; it never clears the intent.
    return this.public(this.get(jobId));
  }

  getRunUrl(jobId: string): string {
    const job = this.get(jobId);
    if (!job.runId) throw new Error('The GitHub run is not available yet.');
    return `https://github.com/${job.buildRepository}/actions/runs/${job.runId}`;
  }

  private async resolveBuildRef(job: Stored): Promise<string> {
    const data = await this.request(job, `/commits/${encodeURIComponent(job.buildRef)}`) as { sha?: unknown };
    if (typeof data.sha !== 'string' || !SHA.test(data.sha)) throw new Error('The build ref was not found.');
    return data.sha;
  }
  private request(job: Stored, endpoint: string, method = 'GET', body?: unknown): Promise<unknown> {
    const token = this.settingsStore.token();
    if (!token) throw new Error('Your GitHub token is unavailable. Save it again in build settings.');
    return this.api(`https://api.github.com/repos/${job.buildRepository}${endpoint}`, method, body, token);
  }
  private async api(url: string, method: string, body?: unknown, token?: string): Promise<unknown> {
    const headers: Record<string, string> = { Accept: 'application/vnd.github+json', 'User-Agent': 'clui/2.0', 'X-GitHub-Api-Version': '2022-11-28' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) headers['Content-Type'] = 'application/json';
    try {
      const response = await this.fetcher(url, { method, redirect: 'error', headers, signal: AbortSignal.timeout(15_000), ...(body ? { body: JSON.stringify(body) } : {}) });
      if (!response.ok) throw new GitHubApiError(response.status, `GitHub request failed (${response.status}). Check repository access and Actions permissions.`);
      if (response.status === 204) return {};
      const reader = response.body?.getReader();
      if (!reader) throw new Error('GitHub returned an empty response.');
      const chunks: Uint8Array[] = []; let bytes = 0;
      for (;;) {
        const chunk = await reader.read(); if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > 2 * 1024 * 1024) { await reader.cancel(); throw new Error('GitHub metadata exceeded the size limit.'); }
        chunks.push(chunk.value);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    } catch (error) {
      const message = this.safeError(error);
      if (error instanceof GitHubApiError) throw new GitHubApiError(error.status, message);
      throw new Error(message);
    }
  }
  private safeError(error: unknown): string {
    // Do not reflect arbitrary fetch errors that might include an Authorization header.
    return error instanceof Error && /^GitHub (request failed \(\d+\)|metadata exceeded|returned an empty)/.test(error.message)
      ? error.message : 'Could not complete the GitHub request. Check your connection, workflow, and repository permissions.';
  }
  private get(id: string): Stored { const job = this.jobs.get(id); if (!job) throw new Error('Unknown build job.'); return job; }
  private put(job: Stored): void { this.write(job); this.jobs.set(job.jobId, job); }
  private update(id: string, patch: Partial<Stored>): Stored {
    const next = { ...this.get(id), ...patch, updatedAt: new Date().toISOString() };
    this.put(next); return next;
  }
  private write(job: Stored): void {
    if (fs.lstatSync(this.root).isSymbolicLink()) throw new Error('Build storage changed unexpectedly.');
    const file = path.join(this.root, `${job.jobId}.json`), tmp = `${file}.${randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(job), { flag: 'wx', mode: 0o600 }); fs.renameSync(tmp, file);
  }
  private load(): void {
    for (const entry of fs.readdirSync(this.root, { withFileTypes: true }).slice(0, 100)) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      try {
        const file = path.join(this.root, entry.name);
        if (fs.lstatSync(file).size > 16_384) continue;
        const j = JSON.parse(fs.readFileSync(file, 'utf8')) as Stored;
        if (!j || !UUID.test(j.jobId) || entry.name !== `${j.jobId}.json` || !Object.hasOwn(SOURCES, j.recipe) || j.repository !== SOURCES[j.recipe] || !validBuildRepository(j.buildRepository) || !validBuildRef(j.buildRef) || !SHA.test(j.commit) || (j.workflowCommit !== undefined && !SHA.test(j.workflowCommit)) || (j.dispatchAttempted !== undefined && typeof j.dispatchAttempted !== 'boolean') || (j.runId !== undefined && (!Number.isSafeInteger(j.runId) || j.runId < 1)) || typeof j.createdAt !== 'string' || typeof j.updatedAt !== 'string' || typeof j.message !== 'string' || !['dispatching', 'queued', 'running', 'canceling', 'canceled', 'complete', 'failed', 'interrupted'].includes(j.state)) continue;
        if (j.dispatchAttempted === undefined && !TERMINAL.has(j.state)) j.dispatchAttempted = true;
        if (!j.dispatchAttempted && !TERMINAL.has(j.state)) {
          j.state = j.cancellationRequested ? 'canceled' : 'failed';
          j.message = j.cancellationRequested ? 'Canceled before dispatch.' : 'Build preparation was interrupted before dispatch.';
        } else if (!TERMINAL.has(j.state)) { j.state = 'interrupted'; j.message = 'Refresh to reconnect to the GitHub run.'; }
        delete j.runUrl;
        if (j.runId) j.runUrl = `https://github.com/${j.buildRepository}/actions/runs/${j.runId}`;
        this.jobs.set(j.jobId, j);
      } catch { /* Ignore malformed state; never dispatch from persisted records. */ }
    }
  }
  private public(job: Stored): SourceBuildJob {
    const { jobId, recipe, repository, commit, state, message, createdAt, updatedAt, runId } = job;
    return { jobId, recipe, repository, commit, state, message, createdAt, updatedAt, ...(runId ? { runId, runUrl: this.getRunUrl(jobId) } : {}) };
  }
}
