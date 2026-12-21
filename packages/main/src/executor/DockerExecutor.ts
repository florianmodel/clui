import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ResolvedExecution } from '@gui-bridge/shared';
import type { DockerManager, ExecutionResult, LogCallback } from '../docker/DockerManager.js';
import { canceledRun, cleanRunDirs, createRunOutputDir, saveRunOutputs, stageInputFiles } from './run-files.js';
import type { IExecutor, ExecuteOptions, CaptureResult } from './IExecutor.js';
import { assertSafeBindingIds } from './binding-guard.js';

/**
 * Executor strategy that runs commands inside Docker containers.
 * Gives DockerManager a private input and output directory for each run.
 */
export class DockerExecutor implements IExecutor {
  readonly name = 'Docker';
  private activeRun?: AbortController;

  constructor(
    private docker: DockerManager,
    private imageTag: string,
  ) {}

  async run(
    execution: ResolvedExecution,
    opts: ExecuteOptions,
    onLog: LogCallback,
  ): Promise<ExecutionResult> {
    const { inputBindings = [], outputDir, env, timeoutMs, idleTimeoutMs, onStage } = opts;
    assertSafeBindingIds(inputBindings);

    const controller = new AbortController();
    const signal = opts.signal ? AbortSignal.any([opts.signal, controller.signal]) : controller.signal;
    this.activeRun = controller;
    const fileBindings = inputBindings.filter((binding) => binding.type === 'file_input');
    const directoryBindings = inputBindings.filter((binding) => binding.type === 'directory_input');

    let inputDir: string | undefined;
    let tempOutputDir: string | undefined;
    let keepOutputs = false;

    const command = execution.mode === 'shell'
      ? [execution.shellScript ?? '']
      : [execution.executable ?? '', ...(execution.args ?? [])];
    const entrypoint = execution.mode === 'shell' ? ['sh', '-lc'] : [];

    try {
      signal.throwIfAborted();
      onStage?.('preparing');
      tempOutputDir = await createRunOutputDir();
      if (fileBindings.length > 0) {
        inputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'clui-input-'));
        await stageInputFiles(inputDir, fileBindings, { ...opts, signal });
      }

      const extraVolumes = directoryBindings.map((binding) => ({
        hostPath: binding.sourcePaths[0],
        containerPath: binding.containerDir,
        readOnly: true,
      }));
      onStage?.('processing');
      signal.throwIfAborted();
      const result = await this.docker.runCommand(
        this.imageTag,
        command,
        {
          inputDir,
          outputDir: tempOutputDir,
          extraVolumes,
          entrypoint,
          env,
          timeout: timeoutMs,
          idleTimeout: idleTimeoutMs,
          signal,
        },
        onLog,
      );

      // An incomplete directory scan cannot be retried without re-verifying the full contract.
      if (result.recovery && result.exitCode !== 0) return { ...result, recovery: undefined };
      const saved = await saveRunOutputs(result, tempOutputDir, { ...opts, signal });
      keepOutputs = !!saved.recovery || (!outputDir && saved.outputFiles.length > 0);
      return saved;
    } catch (error) {
      if (signal.aborted) return canceledRun();
      throw error;
    } finally {
      await cleanRunDirs([inputDir, keepOutputs ? undefined : tempOutputDir], onLog);
      if (this.activeRun === controller) this.activeRun = undefined;
    }
  }

  async capture(command: string[], timeoutMs = 15_000): Promise<CaptureResult> {
    const controller = new AbortController();
    this.activeRun = controller;
    const cmd = command.join(' ');
    try {
      const result = await this.docker.runCommand(
        this.imageTag,
        [cmd],
        { useShell: true, network: 'none', timeout: timeoutMs, signal: controller.signal },
        () => {},
      );
      return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
    } finally {
      if (this.activeRun === controller) this.activeRun = undefined;
    }
  }

  async cancel(): Promise<void> {
    this.activeRun?.abort();
  }
}
