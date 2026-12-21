import { randomUUID } from 'node:crypto';
import { promises as fs, constants } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ExecCompleteEvent, ExecLogEvent, RetrySaveRequest } from '@gui-bridge/shared';
import type { ExecutionResult } from '../docker/DockerManager.js';
import { deliverFiles, listFilesAsync, type DeliveryLocation } from '../executor/output-delivery.js';
import { forgetRunOutput, ownsRunOutput } from '../executor/run-files.js';

/** The same abort signal owns preflight, consent, execution and delivery. */
export class RunSession {
  readonly controller = new AbortController();
  readonly signal: AbortSignal = this.controller.signal;
  private pending: ExecLogEvent[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(
    private readonly checkSender: () => void,
    private readonly publish: (events: ExecLogEvent[]) => void,
    readonly id = randomUUID() as string,
  ) {}

  check(): void {
    this.signal.throwIfAborted();
    this.checkSender();
  }

  cancel = (): void => { this.controller.abort(); };

  log = (stream: ExecLogEvent['stream'], line: string): void => {
    this.queue({ runId: this.id, stream, line: line.slice(0, 8192), timestamp: Date.now() });
  };

  stage = (stage: NonNullable<ExecLogEvent['stage']>, completed?: number, total?: number): void => {
    const event: ExecLogEvent = { runId: this.id, stream: 'system', line: '', timestamp: Date.now(), stage, completed, total };
    if (this.pending.at(-1)?.stage === stage) this.pending.pop();
    this.queue(event);
  };

  private queue(event: ExecLogEvent): void {
    if (this.closed) return;
    this.pending.push(event);
    if (this.pending.length >= 100) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), 60);
  }

  private flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const batch = this.pending;
    this.pending = [];
    if (!batch.length) return;
    try {
      this.checkSender();
      this.publish(batch);
    } catch { this.cancel(); }
  }

  finish(): void {
    this.closed = true;
    this.flush();
  }
}

export async function writableDestination(dir: unknown): Promise<boolean> {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return false;
  try {
    if (!(await fs.stat(dir)).isDirectory()) return false;
    await fs.access(dir, constants.W_OK | constants.X_OK);
    return true;
  } catch { return false; }
}

type Pending = NonNullable<ExecutionResult['recovery']> & {
  delivered: string[];
  projectId?: string;
  location?: DeliveryLocation;
  timer: ReturnType<typeof setTimeout>;
  busy?: boolean;
  discardRequested?: boolean;
};

async function removeRecovery(directory: string): Promise<void> {
  try {
    if (!await ownsRunOutput(directory)) return;
    const root = await fs.realpath(directory);
    const parent = await fs.realpath(os.tmpdir());
    if (path.dirname(root) !== parent || !/^clui-output-[a-zA-Z0-9]+$/.test(path.basename(root)) ||
        !(await fs.lstat(directory)).isDirectory()) return;
    await fs.rm(directory, { recursive: true, force: true });
    forgetRunOutput(directory);
  } catch { /* Already removed or no longer a safe recovery folder. */ }
}

/** No renderer-supplied source paths. Retries are scoped to one main-frame lifetime. */
export class PendingSaves {
  private entries = new Map<string, Pending>();

  constructor(private readonly ttlMs = 30 * 60 * 1000) {}

  private closed = false;

  has(runId: string): boolean { return this.entries.has(runId); }

  projectId(runId: string): string | undefined { return this.entries.get(runId)?.projectId; }

  retain(runId: string, result: ExecutionResult, projectId?: string): void {
    if (!result.recovery) return;
    if (this.closed) { void removeRecovery(result.recovery.directory); return; }
    const previous = this.entries.get(runId);
    if (previous) { clearTimeout(previous.timer); void removeRecovery(previous.directory); }
    const recovery = result.recovery as NonNullable<ExecutionResult['recovery']> & { location?: DeliveryLocation };
    const timer = setTimeout(() => { void this.discard(runId); }, this.ttlMs);
    timer.unref?.();
    this.entries.set(runId, { ...recovery, projectId, delivered: result.outputFiles.slice(), timer });
  }

  /** Called by main for an owner abandoning a result or losing its frame. */
  async discard(runId: string): Promise<void> {
    const entry = this.entries.get(runId);
    if (!entry) return;
    if (entry.busy) { entry.discardRequested = true; return; }
    this.entries.delete(runId);
    clearTimeout(entry.timer);
    await removeRecovery(entry.directory);
  }

  async dispose(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.entries.keys()].map(id => this.discard(id)));
  }

  async retry(req: RetrySaveRequest, run: RunSession): Promise<ExecCompleteEvent> {
    const runId = req.runId;
    const entry = this.entries.get(runId);
    if (!entry) return { runId, exitCode: -1, outputFiles: [], error: 'These results are no longer available.' };
    if (entry.busy) return { runId, exitCode: -1, outputFiles: [], recoverable: true, error: 'Saving is already in progress.' };
    const failure = (error: string): ExecCompleteEvent => ({
      runId, exitCode: -1, destinationError: true, recoverable: true, error,
      canceled: run.signal.aborted, outputFiles: entry.delivered.slice(),
    });
    entry.busy = true;
    try {
      run.check();
      if (!await ownsRunOutput(entry.directory)) return failure('The recovery folder changed.');
      if (!await writableDestination(req.outputDir)) return failure('Choose a writable output folder.');
      const root = await fs.realpath(entry.directory);
      const parent = await fs.realpath(os.tmpdir());
      if (path.dirname(root) !== parent || !/^clui-output-[a-zA-Z0-9]+$/.test(path.basename(root)) ||
          (await fs.lstat(entry.directory)).isSymbolicLink()) return failure('The recovery folder changed.');
      const destination = await fs.realpath(req.outputDir);
      if (destination === root || destination.startsWith(root + path.sep)) return failure('Choose a different output folder.');
      if (!entry.remaining.length) {
        entry.remaining = await listFilesAsync(entry.directory, run.signal);
        if (!entry.remaining.length) return failure('No results were found in the recovery folder.');
      }
      for (const source of entry.remaining) {
        run.check();
        const expected = path.resolve(root, path.relative(entry.directory, source));
        if (!expected.startsWith(root + path.sep) || await fs.realpath(source) !== expected ||
            !(await fs.lstat(source)).isFile()) return failure('A result changed. Saving stopped.');
      }
      run.check();
      entry.location ??= { sourceRoot: entry.directory };
      const saved = await deliverFiles(entry.remaining, destination, run.signal, (n, total) => run.stage('saving', n, total), entry.location);
      entry.delivered.push(...saved.delivered);
      entry.remaining = saved.remaining;
      if (saved.remaining.length) return failure(saved.error ?? 'Some results could not be saved.');
      this.entries.delete(runId);
      clearTimeout(entry.timer);
      await removeRecovery(entry.directory);
      return { runId, exitCode: 0, outputFiles: entry.delivered };
    } catch {
      return failure('Saving stopped. Check the output folder and try again.');
    } finally {
      entry.busy = false;
      if (entry.discardRequested) await this.discard(runId);
    }
  }
}
