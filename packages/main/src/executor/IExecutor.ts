import type { InputBinding, ResolvedExecution, Workflow } from '@gui-bridge/shared';
import type { ExecutionResult, LogCallback } from '../docker/DockerManager.js';

export interface ExecuteOptions {
  /** Main-validated job definition used to verify output before delivery. */
  workflow?: Workflow;
  inputs?: Record<string, unknown>;
  /** Step-scoped mounts copied or bound into /input/<step_id>/ */
  inputBindings?: InputBinding[];
  /** Host directory where output files should be placed. If omitted, a temp dir is created. */
  outputDir?: string;
  env?: Record<string, string>;
  /** Hard limit for the whole run. Default: 5 minutes, or none when idleTimeoutMs is set. */
  timeoutMs?: number;
  /** Stop only after this long without any output from the tool. */
  idleTimeoutMs?: number;
  signal?: AbortSignal;
  onStage?: (stage: 'preparing' | 'processing' | 'saving', completed?: number, total?: number) => void;
  /**
   * Native runs on macOS are always sealed (see executor/sandbox-profile.ts):
   * no network, file contents readable only from the run's own folders, the
   * chosen inputs, tool folders and system folders, and writes only into the
   * run's private folders. These are extra folders the run may write to.
   * Where the sandbox is unavailable the run proceeds as before and the
   * result says `sandboxed: false`.
   */
  sandbox?: { writableDirs: string[] };
  /**
   * Let a sealed run use the network. Only for jobs whose saved definition
   * says they need it (`execute.network`); never from the renderer's request.
   */
  allowNetwork?: boolean;
}

export interface CaptureResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface IExecutor {
  /** Human-readable name shown in logs (e.g. 'Docker', 'Native') */
  readonly name: string;

  /**
   * Run a resolved execution plan.
   * Streams stdout/stderr/system lines to onLog.
   * Returns the execution result including exit code and output file paths.
   */
  run(
    execution: ResolvedExecution,
    opts: ExecuteOptions,
    onLog: LogCallback,
  ): Promise<ExecutionResult>;

  /**
   * Run a command silently (no streaming) and return captured output.
   * Used for --help introspection and binary verification.
   */
  capture(command: string[], timeoutMs?: number): Promise<CaptureResult>;

  /** Cancel any currently running command. */
  cancel(): Promise<void>;
}
