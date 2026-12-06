import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawn } from 'child_process';
import type { InputBinding, ResolvedExecution } from '@gui-bridge/shared';
import { assertSafeBindingIds } from './binding-guard.js';
import { executableSearchPath, managedToolReadRoots, resolveExecutable } from '../runtime/SystemPath.js';
import type { ExecutionResult, LogCallback } from '../docker/DockerManager.js';
import type { IExecutor, ExecuteOptions, CaptureResult } from './IExecutor.js';
import { deliverOutputs, listFiles } from './output-delivery.js';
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

  private activeProcess: ReturnType<typeof spawn> | null = null;
  private readonly maxCapturedBytes = 10 * 1024 * 1024;

  async run(
    execution: ResolvedExecution,
    opts: ExecuteOptions,
    onLog: LogCallback,
  ): Promise<ExecutionResult> {
    const { inputBindings = [], outputDir, env, timeoutMs = 5 * 60 * 1000 } = opts;
    assertSafeBindingIds(inputBindings);

    const fileBindings = inputBindings.filter((binding) => binding.type === 'file_input');
    const tempInputDir = fileBindings.length > 0 ? fs.mkdtempSync(path.join(os.tmpdir(), 'clui-input-')) : null;
    // The tool always writes into a private, empty folder. Afterwards only its
    // new files are copied to the folder the person chose (never overwriting).
    const tempOutputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-output-'));
    let scratchDir: string | null = null;

    try {
      // Copy file_input steps into a temp /input tree with per-step subdirectories.
      if (tempInputDir) {
        for (const binding of fileBindings) {
          const stepDir = path.join(tempInputDir, binding.stepId);
          fs.mkdirSync(stepDir, { recursive: true });
          for (const src of binding.sourcePaths) {
            fs.copyFileSync(src, path.join(stepDir, path.basename(src)));
          }
        }
      }

      const rewritten = this.rewriteExecution(execution, inputBindings, tempInputDir, tempOutputDir);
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
        scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-run-'));
        const home = path.join(scratchDir, 'home');
        for (const dir of ['cache', 'config', 'tmp']) fs.mkdirSync(path.join(home, dir), { recursive: true });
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
      const result = await this.spawnExecution(rewritten, { env: runEnv, timeoutMs, sandboxProfile, cwd }, onLog);

      let outputFiles: string[] = [];
      try {
        outputFiles = listFiles(tempOutputDir);
        if (outputDir) outputFiles = deliverOutputs(outputFiles, outputDir);
      } catch (error: unknown) {
        onLog('system', `[Native] Could not collect the result: ${error instanceof Error ? error.message : String(error)}`);
      }

      return {
        exitCode: result.exitCode,
        outputFiles,
        stdout: result.stdout,
        stderr: result.stderr,
        error: result.exitCode !== 0 ? result.stderr || `Exited with code ${result.exitCode}` : undefined,
        sandboxed,
      };
    } finally {
      if (tempInputDir) fs.rmSync(tempInputDir, { recursive: true, force: true });
      if (scratchDir) fs.rmSync(scratchDir, { recursive: true, force: true });
      // Without a chosen folder the private output folder is kept so the
      // renderer can open the generated files from there.
      if (outputDir) fs.rmSync(tempOutputDir, { recursive: true, force: true });
    }
  }

  async capture(command: string[], timeoutMs = 15_000): Promise<CaptureResult> {
    return this.spawnCommand(command, { timeoutMs }, () => {});
  }

  async cancel(): Promise<void> {
    if (this.activeProcess) {
      this.activeProcess.kill('SIGTERM');
      this.activeProcess = null;
    }
  }

  private spawnCommand(
    command: string[],
    opts: { env?: Record<string, string>; timeoutMs: number },
    onLog: LogCallback,
  ): Promise<CaptureResult> {
    return new Promise((resolve) => {
      const [executable, ...args] = command;
      if (!executable) {
        resolve({ exitCode: -1, stdout: '', stderr: 'No command provided' });
        return;
      }

      const proc = spawn(executable, args, {
        env: executionEnvironment(opts.env),
      });
      this.activeProcess = proc;

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;

      proc.stdout.on('data', (chunk: Buffer) => {
        stdoutBytes = this.pushBounded(stdoutChunks, stdoutBytes, chunk);
        for (const line of chunk.toString().split('\n')) {
          if (line.trim()) onLog('stdout', line);
        }
      });

      proc.stderr.on('data', (chunk: Buffer) => {
        stderrBytes = this.pushBounded(stderrChunks, stderrBytes, chunk);
        for (const line of chunk.toString().split('\n')) {
          if (line.trim()) onLog('stderr', line);
        }
      });

      const timer = setTimeout(() => {
        proc.kill('SIGTERM');
        onLog('system', `[Native] Timed out after ${opts.timeoutMs}ms`);
      }, opts.timeoutMs);

      proc.on('close', (code) => {
        clearTimeout(timer);
        this.activeProcess = null;
        resolve({
          exitCode: code ?? -1,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
        });
      });

      proc.on('error', (err) => {
        clearTimeout(timer);
        this.activeProcess = null;
        onLog('system', `[Native] Process error: ${err.message}`);
        resolve({ exitCode: -1, stdout: '', stderr: err.message });
      });
    });
  }

  private rewriteExecution(
    execution: ResolvedExecution,
    inputBindings: InputBinding[],
    tempInputDir: string | null,
    outputDir: string,
  ): ResolvedExecution {
    const replacements = inputBindings
      .map((binding) => {
        const hostDir = binding.type === 'directory_input'
          ? binding.sourcePaths[0]
          : `${tempInputDir ?? ''}/${binding.stepId}`;
        const hostValue = binding.multiple || binding.type === 'directory_input'
          ? hostDir
          : `${hostDir}/${path.basename(binding.sourcePaths[0])}`;
        return [
          [binding.containerValue, hostValue] as const,
          [binding.containerDir, hostDir] as const,
        ];
      })
      .flat()
      .sort((a, b) => b[0].length - a[0].length);

    const rewriteValue = (value: string): string => {
      let rewritten = value;
      for (const [needle, replacement] of replacements) {
        rewritten = rewritten.replaceAll(needle, replacement);
      }
      rewritten = rewritten.replace(/\/output\b/g, outputDir);
      return rewritten;
    };

    // In shell mode the script was single-quote-escaped at resolve time, so
    // substituted host paths sit inside '…' spans. A raw path containing a
    // quote (e.g. /Users/O'Brien/…) would terminate quoting and execute the
    // remainder as shell code. Escape embedded quotes so they stay literal.
    const escapeForShellSpan = (value: string): string => value.replace(/'/g, `'\\''`);

    const rewriteValueEscaped = (value: string): string => {
      let rewritten = value;
      for (const [needle, replacement] of replacements) {
        rewritten = rewritten.replaceAll(needle, escapeForShellSpan(replacement));
      }
      rewritten = rewritten.replace(/\/output\b/g, escapeForShellSpan(outputDir));
      return rewritten;
    };

    if (execution.mode === 'shell') {
      return {
        ...execution,
        shellScript: execution.shellScript ? rewriteValueEscaped(execution.shellScript) : execution.shellScript,
      };
    }

    return {
      ...execution,
      executable: execution.executable ? rewriteValue(execution.executable) : execution.executable,
      args: (execution.args ?? []).map(rewriteValue),
    };
  }

  private spawnExecution(
    execution: ResolvedExecution,
    opts: { env?: Record<string, string>; timeoutMs: number; sandboxProfile?: string; cwd?: string },
    onLog: LogCallback,
  ): Promise<CaptureResult> {
    return new Promise((resolve) => {
      const [file, args] = execution.mode === 'shell'
        ? ['sh', ['-lc', execution.shellScript ?? '']] as const
        : [execution.executable ?? '', execution.args ?? []] as const;
      const spawnOptions = { env: executionEnvironment(opts.env), ...(opts.cwd ? { cwd: opts.cwd } : {}) };
      const proc = opts.sandboxProfile
        ? spawn(SANDBOX_EXEC, ['-p', opts.sandboxProfile, file, ...args], spawnOptions)
        : spawn(file, [...args], spawnOptions);

      this.activeProcess = proc;

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;

      proc.stdout.on('data', (chunk: Buffer) => {
        stdoutBytes = this.pushBounded(stdoutChunks, stdoutBytes, chunk);
        for (const line of chunk.toString().split('\n')) {
          if (line.trim()) onLog('stdout', line);
        }
      });

      proc.stderr.on('data', (chunk: Buffer) => {
        stderrBytes = this.pushBounded(stderrChunks, stderrBytes, chunk);
        for (const line of chunk.toString().split('\n')) {
          if (line.trim()) onLog('stderr', line);
        }
      });

      const timer = setTimeout(() => {
        proc.kill('SIGTERM');
        onLog('system', `[Native] Timed out after ${opts.timeoutMs}ms`);
      }, opts.timeoutMs);

      proc.on('close', (code) => {
        clearTimeout(timer);
        this.activeProcess = null;
        resolve({
          exitCode: code ?? -1,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
        });
      });

      proc.on('error', (err) => {
        clearTimeout(timer);
        this.activeProcess = null;
        onLog('system', `[Native] Process error: ${err.message}`);
        resolve({ exitCode: -1, stdout: '', stderr: err.message });
      });
    });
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
