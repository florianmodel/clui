import { listFilesAsync } from '../executor/output-delivery.js';
import { idleTimeoutMessage } from '../executor/run-files.js';
import Dockerode from 'dockerode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { Readable } from 'stream';

/** Stop awaiting a Docker request on cancellation. Dispose resources that arrive late. */
function untilAborted<T>(request: Promise<T>, signal: AbortSignal, onLate?: (value: T) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const abort = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    request.then(value => {
      signal.removeEventListener('abort', abort);
      if (settled) {
        try { onLate?.(value); } catch { /* Best effort cleanup of a late resource. */ }
        return;
      }
      settled = true;
      resolve(value);
    }, error => {
      signal.removeEventListener('abort', abort);
      if (!settled) { settled = true; reject(error); }
    });
  });
}

/** Docker may be unavailable even for cleanup. Never hold the run open for it. */
async function removeContainer(container: Dockerode.Container): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      container.remove({ force: true }).catch(() => {}),
      new Promise<void>(resolve => { timer = setTimeout(resolve, 1_000); }),
    ]);
  } catch { /* Cleanup must not replace the original result. */ }
  finally { clearTimeout(timer); }
}

export interface ExtraVolume {
  hostPath: string;
  containerPath: string;
  readOnly?: boolean;
}

export interface RunOptions {
  signal?: AbortSignal;
  /** Stop only after this long without output. Replaces the default hard limit. */
  idleTimeout?: number;
  inputDir?: string;   // host path → mounted read-only at /input
  outputDir?: string;  // host path → mounted read-write at /output
  extraVolumes?: ExtraVolume[];  // additional volume mounts
  env?: Record<string, string>;
  timeout?: number;    // ms, default 5 minutes
  /** Run command via sh -c, overriding any image ENTRYPOINT. Handles shell quoting. */
  useShell?: boolean;
  /** Explicit ENTRYPOINT override. Use [] to clear an image ENTRYPOINT. */
  entrypoint?: string[];
  /** Docker network mode. Default: 'none'. Use 'bridge' for tools that need internet. */
  network?: string;
}

export interface ExecutionResult {
  canceled?: boolean;
  /** Private main-only sources. Never spread an ExecutionResult into IPC. */
  recovery?: { remaining: string[]; directory: string };
  exitCode: number;
  outputFiles: string[];
  /** Full stdout from the container (all chunks joined) */
  stdout: string;
  /** Full stderr from the container (all chunks joined) */
  stderr: string;
  error?: string;
  /** Set when a sandbox was requested: whether it was actually applied. */
  sandboxed?: boolean;
}

export type LogCallback = (stream: 'stdout' | 'stderr' | 'system', line: string) => void;

export class DockerManager {
  private docker: Dockerode;
  private activeContainer: Dockerode.Container | null = null;
  private activeRun: AbortController | null = null;
  private readonly maxCapturedBytes = 10 * 1024 * 1024;

  constructor() {
    // On macOS with Docker Desktop, the socket lives at the default path.
    this.docker = new Dockerode();
  }

  /** Stop the currently running container, if any. */
  async cancelRunning(): Promise<void> {
    this.activeRun?.abort(new Error('Run canceled.'));
  }

  // ── Health ─────────────────────────────────────────────────────────────

  async checkHealth(): Promise<{ ok: boolean; version?: string; error?: string }> {
    // 5-second timeout prevents UI freeze when the Docker socket exists but the
    // daemon hangs. The timer is always cleared so no dangling probes pile up
    // when the health monitor polls every few seconds.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Docker health check timed out after 5s')), 5_000);
      });
      const info = await Promise.race([this.docker.version(), timeoutPromise]);
      return { ok: true, version: info.Version };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: msg };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // ── Image management ───────────────────────────────────────────────────

  async imageExists(tag: string, signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(5_000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      await untilAborted(this.docker.getImage(tag).inspect(), combined);
      signal?.throwIfAborted();
      return true;
    } catch {
      signal?.throwIfAborted();
      return false;
    }
  }

  /**
   * Build a Docker image from a Dockerfile.
   * Streams build output line-by-line to onLog.
   */
  async buildImage(
    tag: string,
    dockerfilePath: string,
    contextPath: string,
    onLog: LogCallback,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; error?: string }> {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(10 * 60 * 1000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const dockerfileRelative = path.relative(contextPath, dockerfilePath);
    let stream: Readable | undefined;
    onLog('system', 'Building image "' + tag + '" from ' + dockerfilePath + '…');
    try {
      const request = new Promise<Readable>((resolve, reject) => {
        this.docker.buildImage(
          { context: contextPath, src: [dockerfileRelative] },
          { t: tag, dockerfile: dockerfileRelative, abortSignal: combined },
          (error, result) => {
            if (error || !result) { reject(error ?? new Error('No build stream returned')); return; }
            resolve(result as unknown as Readable);
          },
        );
      });
      stream = await untilAborted(request, combined, late => {
        late.on('error', () => {});
        late.destroy();
      });
      stream.on('error', () => {});
      combined.throwIfAborted();
      const progress = new Promise<void>((resolve, reject) => {
        this.docker.modem.followProgress(stream!, error => {
          if (error) reject(error); else resolve();
        }, (event: { stream?: string; error?: string; status?: string; id?: string }) => {
          if (combined.aborted) return;
          if (event.error) onLog('stderr', event.error.trim());
          else if (event.stream?.trimEnd()) onLog('stdout', event.stream.trimEnd());
          else if (event.status) onLog('system', event.status + (event.id ? ' (' + event.id + ')' : ''));
        });
      });
      await untilAborted(progress, combined);
      combined.throwIfAborted();
      onLog('system', 'Image "' + tag + '" built successfully.');
      return { ok: true };
    } catch (error: unknown) {
      signal?.throwIfAborted();
      const message = timeout.aborted ? 'The image build timed out.' : error instanceof Error ? error.message : String(error);
      onLog('system', 'Build failed: ' + message);
      return { ok: false, error: message };
    } finally {
      stream?.destroy();
    }
  }

  async removeImage(tag: string): Promise<void> {
    try {
      await untilAborted(this.docker.getImage(tag).remove({ force: true }), AbortSignal.timeout(10_000));
    } catch {
      // ignore if it doesn't exist
    }
  }

  /** Keep an installed image under a private rollback tag. */
  async tagImage(source: string, repository: string, tag: string): Promise<void> {
    await untilAborted(this.docker.getImage(source).tag({ repo: repository, tag }), AbortSignal.timeout(10_000));
  }

  // ── Container execution ────────────────────────────────────────────────

  /**
   * Run a command in a container, stream stdout/stderr via onLog,
   * and return the exit code + output files when done.
   */
  async runCommand(
    image: string,
    command: string[],
    opts: RunOptions,
    onLog: LogCallback,
  ): Promise<ExecutionResult> {
    const {
      inputDir, outputDir, extraVolumes = [], env = {},
      idleTimeout, useShell = false, entrypoint, network = 'none',
    } = opts;
    const controller = new AbortController();
    const signal = opts.signal ? AbortSignal.any([opts.signal, controller.signal]) : controller.signal;
    const timeout = opts.timeout ?? (idleTimeout ? undefined : 5 * 60 * 1000);
    let timedOut: string | undefined;
    const expire = (message: string) => {
      timedOut ??= message;
      controller.abort(new Error(message));
    };
    const timer = timeout === undefined ? undefined : setTimeout(() => expire('The job timed out.'), timeout);
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const active = () => {
      clearTimeout(idleTimer);
      if (idleTimeout && !signal.aborted) idleTimer = setTimeout(() => expire(idleTimeoutMessage(idleTimeout)), idleTimeout);
    };
    active();
    this.activeRun = controller;
    let container: Dockerode.Container | undefined;
    let logStream: Readable | undefined;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;

    try {
      signal.throwIfAborted();
      const binds: string[] = [];
      if (inputDir) binds.push(inputDir + ':/input:ro');
      if (outputDir) binds.push(outputDir + ':/output:rw');
      for (const vol of extraVolumes) {
        const mode = vol.readOnly === false ? 'rw' : 'ro';
        binds.push(vol.hostPath + ':' + vol.containerPath + ':' + mode);
      }
      const envList = Object.entries(env).map(([k, v]) => k + '=' + v);
      onLog('system', 'Starting container: ' + [image, ...command].join(' '));
      const containerCmdConfig = entrypoint !== undefined
        ? { Entrypoint: entrypoint, Cmd: command }
        : useShell
          ? { Entrypoint: ['sh', '-c'], Cmd: [command.join(' ')] }
          : { Cmd: command };

      container = await untilAborted(this.docker.createContainer({
        Image: image,
        ...containerCmdConfig,
        Env: envList,
        HostConfig: {
          Binds: binds, NetworkMode: network,
          Memory: 2 * 1024 * 1024 * 1024, NanoCpus: 2 * 1e9, PidsLimit: 128, AutoRemove: true,
        },
        AttachStdout: true, AttachStderr: true,
      }), signal, late => { void removeContainer(late); });
      signal.throwIfAborted();
      const current = container;
      logStream = await untilAborted(current.attach({ stream: true, stdout: true, stderr: true }), signal,
        late => { const stream = late as unknown as Readable; stream.on('error', () => {}); stream.destroy(); }) as unknown as Readable;
      // Docker can close the socket while a stop/remove is in flight.
      logStream.on('error', () => {});
      current.modem.demuxStream(
        logStream,
        {
          write: (chunk: Buffer) => {
            if (signal.aborted) return true;
            active();
            stdoutBytes = this.pushBounded(stdoutChunks, stdoutBytes, chunk);
            for (const line of chunk.toString('utf8').split('\n')) if (line.trim()) onLog('stdout', line);
            return true;
          },
          end() {},
        } as unknown as NodeJS.WritableStream,
        {
          write: (chunk: Buffer) => {
            if (signal.aborted) return true;
            active();
            stderrBytes = this.pushBounded(stderrChunks, stderrBytes, chunk);
            for (const line of chunk.toString('utf8').split('\n')) if (line.trim()) onLog('stderr', line);
            return true;
          },
          end() {},
        } as unknown as NodeJS.WritableStream,
      );
      signal.throwIfAborted();
      this.activeContainer = current;
      // A start request may complete after cancellation and an earlier remove.
      await untilAborted(current.start(), signal, () => { void removeContainer(current); });
      signal.throwIfAborted();
      const status = await untilAborted(current.wait(), signal);
      signal.throwIfAborted();
      const exitCode = (status as { StatusCode: number }).StatusCode;
      onLog('system', 'Container exited with code ' + exitCode + '.');
      const outputFiles = outputDir && exitCode === 0 ? await listFilesAsync(outputDir, signal) : [];
      signal.throwIfAborted();
      return {
        exitCode, outputFiles,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      };
    } catch (err: unknown) {
      const msg = timedOut ? timedOut : signal.aborted ? 'Run canceled.' :
        err instanceof Error ? err.message : String(err);
      onLog('system', 'Container run failed: ' + msg);
      return {
        exitCode: -1, outputFiles: [],
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8') || msg,
        error: msg, canceled: signal.aborted && !timedOut || undefined,
      };
    } finally {
      clearTimeout(timer);
      clearTimeout(idleTimer);
      logStream?.destroy();
      if (this.activeContainer === container) this.activeContainer = null;
      if (this.activeRun === controller) this.activeRun = null;
      if (container) await removeContainer(container);
    }
  }

  // ── Temp directory helpers ─────────────────────────────────────────────

  createTempDir(prefix: string): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), `gui-bridge-${prefix}-`));
  }

  removeTempDir(dirPath: string): void {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }

  private pushBounded(chunks: Buffer[], currentBytes: number, chunk: Buffer): number {
    if (currentBytes >= this.maxCapturedBytes) return currentBytes;

    const remaining = this.maxCapturedBytes - currentBytes;
    if (chunk.length <= remaining) {
      chunks.push(chunk);
      return currentBytes + chunk.length;
    }

    chunks.push(chunk.subarray(0, remaining));
    return this.maxCapturedBytes;
  }
}
