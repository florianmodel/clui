import Dockerode from 'dockerode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

export interface ExtraVolume {
  hostPath: string;
  containerPath: string;
  readOnly?: boolean;
}

export interface RunOptions {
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
  private readonly maxCapturedBytes = 10 * 1024 * 1024;

  constructor() {
    // On macOS with Docker Desktop, the socket lives at the default path.
    this.docker = new Dockerode();
  }

  /** Stop the currently running container, if any. */
  async cancelRunning(): Promise<void> {
    if (this.activeContainer) {
      await this.activeContainer.stop({ t: 0 }).catch(() => {});
    }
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

  async imageExists(tag: string): Promise<boolean> {
    try {
      await this.docker.getImage(tag).inspect();
      return true;
    } catch {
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
  ): Promise<{ ok: boolean; error?: string }> {
    onLog('system', `Building image "${tag}" from ${dockerfilePath}…`);

    return new Promise((resolve) => {
      // dockerode expects a tar stream; pass the context dir and dockerfile name
      const dockerfileRelative = path.relative(contextPath, dockerfilePath);

      this.docker.buildImage(
        { context: contextPath, src: [dockerfileRelative] },
        { t: tag, dockerfile: dockerfileRelative },
        (err, stream) => {
          if (err || !stream) {
            const msg = err?.message ?? 'No build stream returned';
            onLog('system', `Build error: ${msg}`);
            resolve({ ok: false, error: msg });
            return;
          }

          this.docker.modem.followProgress(
            stream,
            // onFinished
            (finishErr) => {
              if (finishErr) {
                onLog('system', `Build failed: ${finishErr.message}`);
                resolve({ ok: false, error: finishErr.message });
              } else {
                onLog('system', `Image "${tag}" built successfully.`);
                resolve({ ok: true });
              }
            },
            // onProgress
            (event: { stream?: string; error?: string; status?: string; id?: string }) => {
              if (event.error) {
                onLog('stderr', event.error.trim());
              } else if (event.stream) {
                const line = event.stream.trimEnd();
                if (line) onLog('stdout', line);
              } else if (event.status) {
                const suffix = event.id ? ` (${event.id})` : '';
                onLog('system', `${event.status}${suffix}`);
              }
            },
          );
        },
      );
    });
  }

  async removeImage(tag: string): Promise<void> {
    try {
      await this.docker.getImage(tag).remove({ force: true });
    } catch {
      // ignore if it doesn't exist
    }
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
      timeout = 5 * 60 * 1000,
      useShell = false,
      entrypoint,
      network = 'none',
    } = opts;

    const binds: string[] = [];
    if (inputDir) binds.push(`${inputDir}:/input:ro`);
    if (outputDir) binds.push(`${outputDir}:/output:rw`);
    for (const vol of extraVolumes) {
      const mode = vol.readOnly === false ? 'rw' : 'ro';
      binds.push(`${vol.hostPath}:${vol.containerPath}:${mode}`);
    }

    const envList = Object.entries(env).map(([k, v]) => `${k}=${v}`);

    onLog('system', `Starting container: ${[image, ...command].join(' ')}`);

    let container: Dockerode.Container;
    try {
      // When useShell=true, override the image's ENTRYPOINT so we run via sh -c.
      // This handles: image ENTRYPOINT conflicts, shell quoting, and compound commands.
      const containerCmdConfig = entrypoint !== undefined
        ? { Entrypoint: entrypoint, Cmd: command }
        : useShell
          ? { Entrypoint: ['sh', '-c'], Cmd: [command.join(' ')] }
          : { Cmd: command };

      container = await this.docker.createContainer({
        Image: image,
        ...containerCmdConfig,
        Env: envList,
        HostConfig: {
          Binds: binds,
          NetworkMode: network,
          Memory: 2 * 1024 * 1024 * 1024,  // 2 GB
          NanoCpus: 2 * 1e9,               // 2 CPUs
          PidsLimit: 128,                  // blunt fork bombs inside the container
          AutoRemove: true,
        },
        AttachStdout: true,
        AttachStderr: true,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onLog('system', `Failed to create container: ${msg}`);
      return { exitCode: -1, outputFiles: [], stdout: '', stderr: msg, error: msg };
    }

    // Attach log stream before starting
    const logStream = await container.attach({
      stream: true,
      stdout: true,
      stderr: true,
    });

    // demuxStream splits the Docker multiplexed stream into stdout/stderr
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const pushBounded = this.pushBounded.bind(this);

    container.modem.demuxStream(
      logStream,
      // stdout writable
      {
        write(chunk: Buffer) {
          stdoutBytes = pushBounded(stdoutChunks, stdoutBytes, chunk);
          const text = chunk.toString('utf8');
          for (const line of text.split('\n')) {
            if (line.trim()) onLog('stdout', line);
          }
          return true;
        },
        end() {},
      } as unknown as NodeJS.WritableStream,
      // stderr writable
      {
        write(chunk: Buffer) {
          stderrBytes = pushBounded(stderrChunks, stderrBytes, chunk);
          const text = chunk.toString('utf8');
          for (const line of text.split('\n')) {
            if (line.trim()) onLog('stderr', line);
          }
          return true;
        },
        end() {},
      } as unknown as NodeJS.WritableStream,
    );

    let killTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      this.activeContainer = container;
      await container.start();

      // Set up timeout killer
      killTimer = setTimeout(async () => {
        onLog('system', `Timeout after ${timeout / 1000}s — killing container.`);
        await container.stop({ t: 0 }).catch(() => {});
      }, timeout);

      // Wait for container to finish
      const statusResult = await container.wait();

      const exitCode: number = (statusResult as { StatusCode: number }).StatusCode;
      onLog('system', `Container exited with code ${exitCode}.`);

      const outputFiles = outputDir && fs.existsSync(outputDir)
        ? this.collectFiles(outputDir)
        : [];

      return {
        exitCode,
        outputFiles,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      onLog('system', `Container run failed: ${msg}`);
      return {
        exitCode: -1,
        outputFiles: [],
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8') || msg,
        error: msg,
      };
    } finally {
      if (killTimer) clearTimeout(killTimer);
      if (this.activeContainer === container) this.activeContainer = null;
      await container.remove({ force: true }).catch(() => {});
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

  private collectFiles(dir: string): string[] {
    const files: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...this.collectFiles(fullPath));
      } else if (entry.isFile()) {
        files.push(fullPath);
      }
    }
    return files;
  }
}
