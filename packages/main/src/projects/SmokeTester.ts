import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expectsOutputFiles } from '../executor/run-files.js';
import { workflowNeedsNetwork, compileExecution, resolveExecution, type Step, type UISchema, type Workflow } from '@gui-bridge/shared';
import type { ExecuteOptions, IExecutor } from '../executor/IExecutor.js';
import { repairWorkflow, type RawCompletionClient } from '../analyzer/WorkflowRepair.js';

export const SMOKE_TIMEOUT_MS = 60_000;
export const MAX_REPAIR_ROUNDS = 2;

export interface SmokeConsent {
  title: string;
  message: string;
  detail: string;
  buttons: string[];
}

export interface SmokeTestDeps {
  executor: IExecutor;
  signal?: AbortSignal;
  /** Used to repair failing jobs. Without it jobs are tested but never repaired. */
  llm: RawCompletionClient | null;
  /** The person's request (untrusted, only used to prefer a sample format). */
  intent?: string;
  /** Sample-file API from SampleFiles.ts. */
  sampleExtensions: () => string[];
  writeSampleFile: (accept: string | undefined, dir: string, preferExt?: string) => string | null;
  /** One main-process consent per batch. Resolves true when the person chose to try. */
  confirm: (consent: SmokeConsent) => Promise<boolean>;
  onProgress?: (message: string) => void;
  tmpRoot?: string;
  timeoutMs?: number;
}

export type JobTestStatus = 'passed' | 'failed' | 'untested';

export interface JobTestResult {
  workflowId: string;
  name: string;
  status: JobTestStatus;
  detail: string;
  /** True when the job only passed after CLUI changed it. */
  repaired?: boolean;
}

export interface SmokeTestOutcome {
  /** The schema with repaired jobs swapped in. Failed jobs are still present. */
  schema: UISchema;
  results: JobTestResult[];
  /** Ids of jobs whose command changed. */
  repairedIds: string[];
  declined: boolean;
}

interface Prepared {
  home: string;
  inputs: Record<string, unknown>;
  outputDir: string;
  dirs: string[];
}

class Untestable extends Error {}

function midpoint(step: Step): number {
  if (typeof step.default === 'number') return step.default;
  if (typeof step.min === 'number' && typeof step.max === 'number') return Math.round((step.min + step.max) / 2);
  return typeof step.min === 'number' ? step.min : 1;
}

/** An extension named in the person's request that a sample can be made in. */
export function preferredExtension(intent: string | undefined, known: string[]): string | undefined {
  if (!intent) return undefined;
  const words = new Set(intent.toLowerCase().match(/[a-z0-9]{2,5}/g) ?? []);
  return known.map((e) => e.replace(/^\./, '').toLowerCase()).find((e) => words.has(e));
}

function describeCommand(workflow: Workflow, inputs: Record<string, unknown>): string {
  return resolveExecution(workflow, inputs).preview;
}

export class SmokeTester {
  constructor(private deps: SmokeTestDeps) {}

  private progress(message: string): void {
    this.deps.onProgress?.(message);
  }

  private makeDir(root: string, name: string): string {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private prepare(workflow: Workflow, root: string): Prepared {
    if (workflowNeedsNetwork(workflow)) throw new Untestable('This job needs internet. Sample tests are offline.');
    const prefer = preferredExtension(this.deps.intent, this.deps.sampleExtensions());
    const inputs: Record<string, unknown> = {};
    const dirs: string[] = [];
    for (const step of workflow.steps) {
      switch (step.type) {
        case 'file_input': {
          const dir = this.makeDir(root, `in-${step.id}`);
          dirs.push(dir);
          const sample = this.deps.writeSampleFile(step.accept, dir, prefer);
          if (!sample) {
            if (step.required) throw new Untestable('No sample file is available for this kind of input.');
            break;
          }
          if (step.multiple) {
            const second = this.deps.writeSampleFile(step.accept, this.makeDir(dir, 'second'), prefer);
            if (!second) throw new Untestable('A second sample is unavailable.');
            inputs[step.id] = [sample, second];
          } else inputs[step.id] = sample;
          break;
        }
        case 'directory_input': {
          const dir = this.makeDir(root, `in-${step.id}`);
          dirs.push(dir);
          const exts = this.deps.sampleExtensions().slice(0, 2);
          let written = 0;
          for (const ext of exts) {
            if (this.deps.writeSampleFile(`.${ext.replace(/^\./, '')}`, dir, ext)) written += 1;
          }
          if (written === 0 && !this.deps.writeSampleFile(undefined, dir)) {
            if (step.required) throw new Untestable('No sample files are available for a folder input.');
            break;
          }
          inputs[step.id] = dir;
          break;
        }
        case 'dropdown':
        case 'radio': {
          const options = step.options ?? [];
          const def = step.default !== undefined && options.some((o) => o.value === String(step.default)) ? String(step.default) : options[0]?.value;
          if (def !== undefined) inputs[step.id] = def;
          else if (step.required) throw new Untestable('A choice has no options to pick from.');
          break;
        }
        case 'number':
          inputs[step.id] = midpoint(step);
          break;
        case 'toggle':
        case 'checkbox':
          inputs[step.id] = typeof step.default === 'boolean' ? step.default : false;
          break;
        case 'text_input':
        case 'textarea': {
          const value = step.default !== undefined && step.default !== '' ? String(step.default) : step.placeholder;
          if (value) inputs[step.id] = value;
          else if (step.required) throw new Untestable('Needs something only the person can supply (such as a link or a name).');
          break;
        }
      }
    }
    const outputDir = this.makeDir(root, 'out');
    // Scratch home: the sandbox denies writes under the real home, and tools
    // often write caches or config there.
    const home = this.makeDir(root, 'home');
    this.makeDir(home, 'cache');
    this.makeDir(home, 'config');
    this.makeDir(home, 'tmp');
    dirs.push(outputDir, home);
    return { inputs, outputDir, dirs, home };
  }

  private async runOnce(workflow: Workflow, prepared: Prepared): Promise<{ ok: boolean; detail: string }> {
    try {
      const execution = compileExecution(workflow, prepared.inputs);
      const writesOutput = expectsOutputFiles(workflow);
      const options: ExecuteOptions = {
        signal: this.deps.signal,
        workflow, inputs: prepared.inputs,
        inputBindings: execution.inputBindings,
        outputDir: prepared.outputDir,
        timeoutMs: this.deps.timeoutMs ?? SMOKE_TIMEOUT_MS,
        env: {
          HOME: prepared.home,
          XDG_CACHE_HOME: path.join(prepared.home, 'cache'),
          XDG_CONFIG_HOME: path.join(prepared.home, 'config'),
          TMPDIR: path.join(prepared.home, 'tmp'),
        },
        sandbox: { writableDirs: prepared.dirs },
      };
      const result = await this.deps.executor.run(execution, options, () => {});
      const log = [result.error, result.stderr, result.stdout].filter(Boolean).join('\n').trim();
      if (result.exitCode !== 0) return { ok: false, detail: log || `Exited with code ${result.exitCode}.` };
      if (writesOutput && result.outputFiles.length === 0) {
        return { ok: false, detail: log || 'It finished but produced no output file.' };
      }
      return { ok: true, detail: result.sandboxed === false ? 'Tried on a sample file (without a sealed test folder on this system).' : 'Tried on a sample file.' };
    } catch (err: unknown) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  async test(schema: UISchema): Promise<SmokeTestOutcome> {
    this.deps.signal?.throwIfAborted();
    const root = fs.mkdtempSync(path.join(this.deps.tmpRoot ?? os.tmpdir(), 'clui-smoke-'));
    try {
      return await this.testIn(schema, root);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  private async testIn(schema: UISchema, root: string): Promise<SmokeTestOutcome> {
    const workflows = new Map(schema.workflows.map((w) => [w.id, w]));
    const results = new Map<string, JobTestResult>();
    const repaired = new Set<string>();
    const lastFailure = new Map<string, string>();
    const outcome = (declined: boolean): SmokeTestOutcome => ({
      schema: { ...schema, workflows: schema.workflows.map((w) => workflows.get(w.id) ?? w) },
      results: schema.workflows.map((w) => results.get(w.id)!),
      repairedIds: [...repaired],
      declined,
    });

    // Plan: which jobs can be tested at all.
    const prepared = new Map<string, Prepared>();
    let counter = 0;
    for (const workflow of schema.workflows) {
      try {
        prepared.set(workflow.id, this.prepare(workflow, this.makeDir(root, `job-${counter++}`)));
      } catch (err: unknown) {
        results.set(workflow.id, {
          workflowId: workflow.id, name: workflow.name, status: 'untested',
          detail: err instanceof Untestable ? err.message : 'Could not prepare a sample input.',
        });
      }
    }
    let pending = [...prepared.keys()];
    if (pending.length === 0) return outcome(false);

    const skipAll = (reason: string) => {
      for (const id of pending) {
        const w = workflows.get(id)!;
        results.set(id, { workflowId: id, name: w.name, status: 'untested', detail: reason });
      }
    };
    const consentFor = (ids: string[], title: string, message: string) => this.deps.confirm({
      title, message,
      detail: `Each job runs once, with your user permissions, on a sample file:\n\n${ids.map((id) => {
        const w = workflows.get(id)!;
        return `${w.name}\n${describeCommand(w, prepared.get(id)!.inputs)}`;
      }).join('\n\n')}`,
      buttons: ['Try them', 'Skip'],
    });

    let approved = await consentFor(pending, 'Try the new jobs?', 'CLUI will try each job once on a sample file, in a sealed test folder without internet.');
    if (!approved) {
      skipAll('Testing was skipped.');
      return outcome(true);
    }

    this.progress('Trying each job on a sample file…');
    for (let round = 0; ; round += 1) {
      const failed: string[] = [];
      for (const id of pending) {
        const w = workflows.get(id)!;
        this.deps.signal?.throwIfAborted();
        const run = await this.runOnce(w, prepared.get(id)!);
        this.deps.signal?.throwIfAborted();
        if (run.ok) {
          results.set(id, { workflowId: id, name: w.name, status: 'passed', detail: run.detail, repaired: repaired.has(id) });
        } else {
          failed.push(id);
          lastFailure.set(id, run.detail);
          results.set(id, { workflowId: id, name: w.name, status: 'failed', detail: run.detail.slice(-500), repaired: repaired.has(id) });
        }
      }
      if (failed.length === 0 || round >= MAX_REPAIR_ROUNDS || !this.deps.llm) return outcome(false);

      // Repair what failed, then try the repaired commands again after one consent.
      const fixedIds: string[] = [];
      for (const id of failed) {
        const w = workflows.get(id)!;
        this.progress(`Fixing “${w.name}”…`);
        const fix = await repairWorkflow(this.deps.llm, {
          workflow: w, errorOutput: lastFailure.get(id)!, signal: this.deps.signal,
        });
        this.deps.signal?.throwIfAborted();
        if (fix.ok && fix.workflow) {
          workflows.set(id, fix.workflow);
          repaired.add(id);
          fixedIds.push(id);
        }
      }
      if (fixedIds.length === 0) return outcome(false);
      pending = fixedIds;
      approved = await consentFor(
        pending,
        'Try the fixed jobs?',
        `CLUI fixed ${pending.length} ${pending.length === 1 ? 'job' : 'jobs'}. Try ${pending.length === 1 ? 'it' : 'them'} again?`,
      );
      if (!approved) {
        // A fix nobody tried must not be saved: put the original back.
        for (const id of pending) {
          workflows.set(id, schema.workflows.find((x) => x.id === id)!);
          repaired.delete(id);
        }
        return outcome(true);
      }
      this.progress('Trying the fixed jobs again…');
    }
  }
}
