import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawn } from 'child_process';
import type { InputBinding, ResolvedExecution } from '@gui-bridge/shared';
import { assertSafeBindingIds } from './binding-guard.js';
import { executableSearchPath, managedToolReadRoots, resolveExecutable } from '../runtime/SystemPath.js';
import type { ExecutionResult, LogCallback } from '../docker/DockerManager.js';
import type { IExecutor, ExecuteOptions, CaptureResult } from './IExecutor.js';
import { listFilesAsync } from './output-delivery.js';
import { canceledRun, cleanRunDirs, createRunOutputDir, idleTimeoutMessage, saveRunOutputs, stageInputFiles } from './run-files.js';
import { SANDBOX_EXEC, buildSandboxProfile, resolveReal, sandboxAvailable, toolReadRoots } from './sandbox-profile.js';

function executionEnvironment(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const allowed = ['HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'SHELL'];
  return {
    ...Object.fromEntries(allowed.flatMap((key) => process.env[key] ? [[key, process.env[key]]] : [])),
    // App-managed tools first, then the inherited PATH plus the usual
    // package-manager locations a Finder-launched app does not receive.
    PATH: executableSearchPath(),
    ...(extra ?? {}),
  };
}

/**
 * Where the run's own executable really lives (symlinks resolved), so a tool
 * installed outside PATH's usual folders can still load its own code inside
 * the sandbox. Shell runs rely on PATH alone.
 */
function executableLocations(execution: ResolvedExecution): string[] {
  if (execution.mode === 'shell' || !execution.executable) return [];
  try {
    const found = execution.executable.includes('/') ? execution.executable : resolveExecutable(execution.executable);
    return [path.dirname(found), path.dirname(resolveReal(found))];
  } catch {
    return [];
  }
}

/**
 * Executor strategy that runs commands directly on the host OS.
 * No Docker required. Used for known tools installed via Homebrew/pip/npm/cargo.
 *
 * Path convention: command strings may contain /input/ and /output/ path tokens
 * (the same convention Docker uses). NativeExecutor rewrites these to real host paths
 * before running, so all existing UISchemas and LLM-generated commands work unchanged.
 */
export class NativeExecutor implements IExecutor {
  readonly name = 'Native';

  private activeRun?: AbortController;
  private cancelCommand?: () => void;
  private readonly maxCapturedBytes = 10 * 1024 * 1024;

  async run(
    execution: ResolvedExecution,
    opts: ExecuteOptions,
    onLog: LogCallback,
  ): Promise<ExecutionResult> {
    const { inputBindings = [], outputDir, env, idleTimeoutMs, onStage } = opts;
    const timeoutMs = opts.timeoutMs ?? (idleTimeoutMs ? undefined : 5 * 60 * 1000);
    assertSafeBindingIds(inputBindings);

    const controller = new AbortController();
    const signal = opts.signal ? AbortSignal.any([opts.signal, controller.signal]) : controller.signal;
    this.activeRun = controller;
    const fileBindings = inputBindings.filter((binding) => binding.type === 'file_input');
    let tempInputDir: string | undefined;
    let tempOutputDir: string | undefined;
    let scratchDir: string | undefined;
    let keepOutputs = false;

    try {
      signal.throwIfAborted();
      onStage?.('preparing');
      tempOutputDir = await createRunOutputDir();
      if (fileBindings.length > 0) {
        tempInputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'clui-input-'));
        await stageInputFiles(tempInputDir, fileBindings, { ...opts, signal });
      }

      signal.throwIfAborted();
      const rewritten = this.rewriteExecution(execution, inputBindings, tempInputDir ?? null, tempOutputDir);
      const preview = rewritten.mode === 'shell'
        ? `sh -lc ${rewritten.shellScript ?? ''}`
        : [rewritten.executable ?? '', ...(rewritten.args ?? [])].filter(Boolean).join(' ');

      onLog('system', `[Native] ${preview}`);

      const sandboxed = sandboxAvailable();
      let sandboxProfile: string | undefined;
      let runEnv = env;
      let cwd: string | undefined;
      if (sandboxed) {
        // Private HOME, temp and working folder: the sandbox denies writes
        // (and reads) under the real home, and tools often keep caches there.
        scratchDir = await fs.mkdtemp(path.join(os.tmpdir(), 'clui-run-'));
        const home = path.join(scratchDir, 'home');
        for (const dir of ['cache', 'config', 'tmp']) await fs.mkdir(path.join(home, dir), { recursive: true });
        runEnv = {
          HOME: home,
          TMPDIR: path.join(home, 'tmp'),
          XDG_CACHE_HOME: path.join(home, 'cache'),
          XDG_CONFIG_HOME: path.join(home, 'config'),
          ...(env ?? {}),
        };
        cwd = home;
        const network = opts.allowNetwork === true;
        sandboxProfile = buildSandboxProfile({
          readableDirs: [
            ...inputBindings.filter((binding) => binding.type === 'directory_input').flatMap((binding) => binding.sourcePaths),
            ...managedToolReadRoots(),
            ...toolReadRoots([...executableSearchPath().split(path.delimiter), ...executableLocations(rewritten)], os.homedir()),
          ],
          writableDirs: [
            ...(opts.sandbox?.writableDirs ?? []),
            tempOutputDir,
            scratchDir,
            ...(tempInputDir ? [tempInputDir] : []),
          ],
          network,
        });
        onLog('system', network
          ? '[Native] Sealed run: reads only the chosen files, writes only to its own folder; internet allowed for this job.'
          : '[Native] Sealed run: no internet, reads only the chosen files, writes only to its own folder.');
      }
      const [file, args] = rewritten.mode === 'shell'
        ? ['sh', ['-lc', rewritten.shellScript ?? '']] as const
        : [rewritten.executable ?? '', rewritten.args ?? []] as const;
      const command = sandboxProfile ? [SANDBOX_EXEC, '-p', sandboxProfile, file, ...args] : [file, ...args];
      onStage?.('processing');
      signal.throwIfAborted();
      const processResult = await this.spawnCommand(command, { env: runEnv, timeoutMs, idleTimeoutMs, cwd, signal }, onLog);
      const result: ExecutionResult = {
        ...processResult,
        outputFiles: [],
        error: processResult.exitCode !== 0 ? processResult.stderr || `Exited with code ${processResult.exitCode}` : undefined,
        sandboxed,
      };
      if (signal.aborted) return canceledRun(result);
      if (result.exitCode !== 0) return result;

      try {
        result.outputFiles = await listFilesAsync(tempOutputDir, signal);
      } catch (error: unknown) {
        if (signal.aborted) return canceledRun(result);
        const message = `Could not collect the result: ${error instanceof Error ? error.message : String(error)}`;
        onLog('system', `[Native] ${message}`);
        return { ...result, exitCode: -1, error: message };
      }
      const saved = await saveRunOutputs(result, tempOutputDir, { ...opts, signal });
      keepOutputs = !!saved.recovery || (!outputDir && saved.outputFiles.length > 0);
      return saved;
    } catch (error) {
      if (signal.aborted) return canceledRun();
      throw error;
    } finally {
      await cleanRunDirs([tempInputDir, scratchDir, keepOutputs ? undefined : tempOutputDir], onLog);
      if (this.activeRun === controller) this.activeRun = undefined;
    }
  }

  async capture(command: string[], timeoutMs = 15_000): Promise<CaptureResult> {
    return this.spawnCommand(command, { timeoutMs }, () => {});
  }

  async cancel(): Promise<void> {
    if (this.activeRun) this.activeRun.abort();
    else this.cancelCommand?.();
  }

  private spawnCommand(
    command: string[],
    opts: { env?: Record<string, string>; timeoutMs?: number; idleTimeoutMs?: number; cwd?: string; signal?: AbortSignal },
    onLog: LogCallback,
  ): Promise<CaptureResult> {
    return new Promise((resolve) => {
      const [executable, ...args] = command;
      if (!executable) {
        resolve({ exitCode: -1, stdout: '', stderr: 'No command provided' });
        return;
      }

      const useProcessGroup = process.platform !== 'win32';
      const proc = spawn(executable, args, {
        env: executionEnvironment(opts.env),
        cwd: opts.cwd,
        detached: useProcessGroup,
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;

      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      const active = () => {
        clearTimeout(idleTimer);
        if (opts.idleTimeoutMs && !failure) idleTimer = setTimeout(() => stop(idleTimeoutMessage(opts.idleTimeoutMs!)), opts.idleTimeoutMs);
      };

      proc.stdout.on('data', (chunk: Buffer) => {
        active();
        stdoutBytes = this.pushBounded(stdoutChunks, stdoutBytes, chunk);
        for (const line of chunk.toString().split('\n')) {
          if (line.trim()) onLog('stdout', line);
        }
      });

      proc.stderr.on('data', (chunk: Buffer) => {
        active();
        stderrBytes = this.pushBounded(stderrChunks, stderrBytes, chunk);
        for (const line of chunk.toString().split('\n')) {
          if (line.trim()) onLog('stderr', line);
        }
      });

      let failure: string | undefined;
      let escalation: ReturnType<typeof setTimeout> | undefined;
      const sendSignal = (signal: NodeJS.Signals) => {
        if (proc.pid === undefined) return;
        try {
          if (useProcessGroup) process.kill(-proc.pid, signal);
          else proc.kill(signal);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
            onLog('system', `[Native] Could not stop process: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      };
      const stop = (reason: string) => {
        if (failure) return;
        failure = reason;
        onLog('system', `[Native] ${reason}`);
        sendSignal('SIGTERM');
        escalation = setTimeout(() => {
          escalation = undefined;
          sendSignal('SIGKILL');
          // A descendant can inherit the pipes even if it is outside the group.
          proc.stdout.destroy();
          proc.stderr.destroy();
        }, 500);
      };
      const cancel = () => stop('Run canceled.');
      this.cancelCommand = cancel;
      opts.signal?.addEventListener('abort', cancel, { once: true });
      if (opts.signal?.aborted) cancel();
      const timer = opts.timeoutMs === undefined ? undefined
        : setTimeout(() => stop(`Timed out after ${opts.timeoutMs}ms`), opts.timeoutMs);
      active();

      proc.on('error', (err) => {
        failure ??= err.message;
        onLog('system', `[Native] Process error: ${err.message}`);
      });

      proc.on('close', (code) => {
        clearTimeout(timer);
        clearTimeout(idleTimer);
        if (escalation) {
          clearTimeout(escalation);
          // A descendant can close both pipes before its parent's TERM.
          if (useProcessGroup) sendSignal('SIGKILL');
        }
        opts.signal?.removeEventListener('abort', cancel);
        if (this.cancelCommand === cancel) this.cancelCommand = undefined;
        resolve({
          exitCode: failure ? -1 : (code ?? -1),
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8') || failure || '',
        });
      });
    });
  }

  private rewriteExecution(
    execution: ResolvedExecution,
    inputBindings: InputBinding[],
    tempInputDir: string | null,
    outputDir: string,
  ): ResolvedExecution {
    // In shell mode the script was single-quote-escaped at resolve time, so both
    // the paths looked for and the host paths put in sit inside '…' spans: a
    // quote in either must be written as '\'' or it would end the span and run
    // the rest of a file name as shell code.
    const encode = execution.mode === 'shell'
      ? (value: string) => value.replace(/'/g, () => `'\\''`)
      : (value: string) => value;
    const hostPaths = new Map<string, string>();
    for (const binding of inputBindings) {
      const hostDir = binding.type === 'directory_input'
        ? binding.sourcePaths[0]
        : `${tempInputDir ?? ''}/${binding.stepId}`;
      hostPaths.set(encode(binding.containerDir), encode(hostDir));
      if (!binding.multiple && binding.type !== 'directory_input') {
        hostPaths.set(encode(binding.containerValue), encode(`${hostDir}/${path.basename(binding.sourcePaths[0])}`));
      }
    }

    // One pass over the original text: a host path that was put in is never
    // searched again, so a chosen "output.mp4" or "my/output" folder keeps its
    // name. A replacer function keeps "$&" and friends in names literal.
    const inputs = [...hostPaths.keys()].sort((a, b) => b.length - a.length)
      .map((needle) => `${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`);
    // "/output" only as a folder of its own, and not a second time inside a
    // path that already starts there ("/output/output").
    const pattern = new RegExp([...inputs, `(?<!/output(?:/[\\w.%-]*)*)/output(?![\\w.-])`].join('|'), 'g');
    const rewriteValue = (value: string): string =>
      value.replace(pattern, (match) => hostPaths.get(match) ?? encode(outputDir));

    if (execution.mode === 'shell') {
      return {
        ...execution,
        shellScript: execution.shellScript ? rewriteValue(execution.shellScript) : execution.shellScript,
      };
    }

    return {
      ...execution,
      executable: execution.executable ? rewriteValue(execution.executable) : execution.executable,
      args: (execution.args ?? []).map(rewriteValue),
    };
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
