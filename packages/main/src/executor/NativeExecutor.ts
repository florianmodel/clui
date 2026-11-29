import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawn } from 'child_process';
import type { InputBinding, ResolvedExecution } from '@gui-bridge/shared';
import { assertSafeBindingIds } from './binding-guard.js';
import { executableSearchPath } from '../runtime/SystemPath.js';
import type { ExecutionResult, LogCallback } from '../docker/DockerManager.js';
import type { IExecutor, ExecuteOptions, CaptureResult } from './IExecutor.js';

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
    const tempOutputDir = outputDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'clui-output-'));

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

      const result = await this.spawnExecution(rewritten, { env, timeoutMs }, onLog);

      const outputFiles: string[] = [];
      if (fs.existsSync(tempOutputDir)) {
        try {
          outputFiles.push(...this.collectFiles(tempOutputDir));
        } catch {
          // Permissions issue or race with cleanup — return empty list rather than crash
        }
      }

      return {
        exitCode: result.exitCode,
        outputFiles,
        stdout: result.stdout,
        stderr: result.stderr,
        error: result.exitCode !== 0 ? result.stderr || `Exited with code ${result.exitCode}` : undefined,
      };
    } finally {
      if (tempInputDir) fs.rmSync(tempInputDir, { recursive: true, force: true });
      // Output dirs are intentionally kept so the renderer can open generated files.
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
    opts: { env?: Record<string, string>; timeoutMs: number },
    onLog: LogCallback,
  ): Promise<CaptureResult> {
    return new Promise((resolve) => {
      const proc = execution.mode === 'shell'
        ? spawn('sh', ['-lc', execution.shellScript ?? ''], {
            env: executionEnvironment(opts.env),
          })
        : spawn(execution.executable ?? '', execution.args ?? [], {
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
