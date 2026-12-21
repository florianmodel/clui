import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { InputBinding, Workflow } from '@gui-bridge/shared';
import type { ExecutionResult, LogCallback } from '../docker/DockerManager.js';
import type { ExecuteOptions } from './IExecutor.js';
import { copyRegularFile, deliverFiles, writeUnique, type DeliveryLocation } from './output-delivery.js';

/** Runs the person started have no fixed end: only silence this long stops them (Cancel always works). */
export const RUN_IDLE_TIMEOUT_MS = 30 * 60_000;
export function idleTimeoutMessage(ms: number): string {
  return `The job showed no activity for ${Math.max(1, Math.round(ms / 60_000))} minutes and was stopped.`;
}

export function expectsOutputFiles(workflow: Workflow): boolean {
  const config = workflow.execute;
  if (config.result) return config.result === 'files';
  return !!config.outputPattern || config.outputDir === '/output' || /\/output\b/.test([config.shellScript, config.command, ...(config.args ?? [])].join(' '));
}

/** Only folders created for this process may be removed by recovery. */
const ownedOutputs = new Map<string, { dev: number; ino: number }>();
export async function createRunOutputDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clui-output-'));
  const { dev, ino } = await fs.lstat(dir);
  ownedOutputs.set(dir, { dev, ino });
  return dir;
}
export async function ownsRunOutput(dir: string): Promise<boolean> {
  const identity = ownedOutputs.get(dir);
  if (!identity) return false;
  try {
    const stat = await fs.lstat(dir);
    return stat.isDirectory() && stat.dev === identity.dev && stat.ino === identity.ino;
  } catch { return false; }
}
export function forgetRunOutput(dir: string): void { ownedOutputs.delete(dir); }

/** Match a bounded glob against a relative POSIX path using dynamic programming. */
export function outputGlob(pattern: string, resolve?: (id: string, stem: boolean) => string): { test(value: string): boolean } {
  const placeholders = /\{([A-Za-z0-9_-]+)(\.stem)?\}/g;
  const syntax = resolve ? pattern.replace(placeholders, '') : pattern;
  if (!pattern || pattern.length > 256 || pattern.startsWith('/') || pattern.includes('\\') ||
      pattern.split('/').some(part => part === '..' || part === '.') || /[\[\]{}]/.test(syntax)) {
    throw new Error('Invalid output file pattern.');
  }
  const tokens: (string | { literal: string })[] = [];
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '{' && resolve) {
      const match = /^\{([A-Za-z0-9_-]+)(\.stem)?\}/.exec(pattern.slice(i));
      if (!match) throw new Error('Invalid output file pattern.');
      const value = resolve(match[1], !!match[2]);
      if (!value || value.length > 255 || /[\/\\\0]/.test(value) || value === '.' || value === '..') {
        throw new Error('Invalid output file pattern value.');
      }
      for (const literal of value.split('')) tokens.push({ literal });
      i += match[0].length - 1;
    } else if (c === '*' && pattern[i + 1] === '*') {
      i++;
      if (pattern[i + 1] === '/') { i++; tokens.push('**/'); }
      else tokens.push('**');
    } else tokens.push(c);
  }
  return { test(value: string): boolean {
    if (value.length > 4096) return false;
    let previous = new Uint8Array(value.length + 1);
    previous[0] = 1;
    for (const token of tokens) {
      const next = new Uint8Array(value.length + 1);
      if (token === '*' || token === '**' || token === '**/') next[0] = previous[0];
      let globstarActive = false;
      for (let i = 1; i <= value.length; i++) {
        const c = value[i - 1];
        if (typeof token !== 'string') {
          next[i] = previous[i - 1] && token.literal === c ? 1 : 0;
        } else if (token === '**/') {
          globstarActive ||= !!previous[i - 1];
          next[i] = previous[i] || (c === '/' && globstarActive ? 1 : 0);
        } else if (token === '*' || token === '**') {
          next[i] = previous[i] || ((token === '**' || c !== '/') ? next[i - 1] : 0);
        } else {
          next[i] = previous[i - 1] && (token === '?' ? c !== '/' : token === c) ? 1 : 0;
        }
      }
      previous = next;
    }
    return !!previous[value.length];
  } };
}

export async function verifyRunOutputs(files: string[], root: string, workflow?: Workflow, bindings: InputBinding[] = [], inputs?: Record<string, unknown>): Promise<void> {
  if (!workflow) return;
  const config = workflow.execute;
  if (config.result === 'stdout') return;
  if (expectsOutputFiles(workflow) && files.length === 0) throw new Error('The job finished without producing the expected files.');
  let matches = files;
  if (config.outputPattern) {
    const pattern = config.outputPattern;
    const glob = outputGlob(pattern, (id, stem) => {
      const binding = bindings.find(b => b.stepId === id);
      const value = binding ? binding.sourcePaths[0].replace(/\\/g, '/').split('/').pop() : inputs?.[id];
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
        throw new Error('An output file pattern value is missing.');
      }
      const text = String(value);
      const dot = text.lastIndexOf('.');
      return stem && dot > 0 ? text.slice(0, dot) : text;
    });
    matches = files.filter(file => {
      const relative = path.relative(root, file).split(path.sep).join('/');
      return glob.test(relative) || (!pattern.includes('/') && glob.test(path.basename(file)));
    });
    if (!matches.length) throw new Error('The job did not produce a file matching the expected pattern.');
  }
  const checks = config.outputChecks;
  if (!checks && !expectsOutputFiles(workflow)) return;
  if (!matches.length) throw new Error('The job produced no files to verify.');
  if (checks?.perInput !== undefined) {
    const binding = bindings.find(b => b.stepId === checks.perInput && b.type === 'file_input');
    if (!binding || matches.length < binding.sourcePaths.length) throw new Error('The job produced too few output files for its inputs.');
  }
  for (const file of matches) {
    if (checks?.magicHex !== undefined && (!/^(?:[0-9a-f]{2}){1,64}$/i.test(checks.magicHex))) {
      throw new Error('Invalid output content check.');
    }
    if (checks?.minBytes !== undefined && (!Number.isSafeInteger(checks.minBytes) || checks.minBytes < 0)) {
      throw new Error('Invalid output size check.');
    }
    const handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size < (checks?.minBytes ?? 1)) throw new Error('An output file failed its size check.');
      if (checks?.magicHex) {
        const expected = Buffer.from(checks.magicHex, 'hex');
        const actual = Buffer.alloc(expected.length);
        const { bytesRead } = await handle.read(actual, 0, actual.length, 0);
        if (bytesRead !== expected.length || !actual.equals(expected)) throw new Error('An output file failed its content check.');
      }
    } finally { await handle.close(); }
  }
}

export async function stageInputFiles(
  inputDir: string,
  bindings: InputBinding[],
  { signal, onStage }: ExecuteOptions,
): Promise<void> {
  const total = bindings.reduce((count, binding) => count + binding.sourcePaths.length, 0);
  let completed = 0;
  onStage?.('preparing', completed, total);
  for (const binding of bindings) {
    signal?.throwIfAborted();
    const stepDir = path.join(inputDir, binding.stepId);
    await fs.mkdir(stepDir, { recursive: true });
    for (const source of binding.sourcePaths) {
      await writeUnique(stepDir, path.basename(source), (destination) => copyRegularFile(source, destination, signal, true), signal);
      onStage?.('preparing', ++completed, total);
    }
  }
}

export function canceledRun(result?: ExecutionResult): ExecutionResult {
  return {
    ...result,
    exitCode: -1,
    stdout: result?.stdout ?? '',
    stderr: result?.stderr ?? '',
    outputFiles: [],
    error: 'Run canceled.',
    canceled: true,
    recovery: undefined,
  };
}

export async function saveRunOutputs(
  result: ExecutionResult,
  privateDir: string,
  { outputDir, signal, onStage, workflow, inputBindings, inputs }: ExecuteOptions,
): Promise<ExecutionResult> {
  if (result.canceled || signal?.aborted) return canceledRun(result);
  if (result.exitCode !== 0 || result.error) return { ...result, outputFiles: [] };
  try { await verifyRunOutputs(result.outputFiles, privateDir, workflow, inputBindings, inputs); }
  catch (error) {
    return { ...result, exitCode: -1, outputFiles: [], error: error instanceof Error ? error.message : 'Output verification failed.' };
  }
  if (!outputDir) return result;

  const location: DeliveryLocation = { sourceRoot: privateDir };
  const saved = await deliverFiles(result.outputFiles, outputDir, signal, (completed, total) => {
    onStage?.('saving', completed, total);
  }, location);
  if (!saved.error) return { ...result, outputFiles: saved.delivered };

  const recovery = saved.remaining.length > 0 ? { remaining: saved.remaining, directory: privateDir, location } : undefined;
  return {
    ...result,
    exitCode: -1,
    outputFiles: saved.delivered,
    error: saved.error,
    canceled: signal?.aborted || undefined,
    recovery,
  };
}

export async function cleanRunDirs(dirs: (string | undefined)[], onLog: LogCallback): Promise<void> {
  await Promise.all(dirs.map(async (dir) => {
    if (!dir) return;
    try {
      await fs.rm(dir, { recursive: true, force: true });
      forgetRunOutput(dir);
    } catch (error) {
      onLog('system', `Could not clean up a temporary run folder: ${error instanceof Error ? error.message : String(error)}`);
    }
  }));
}
