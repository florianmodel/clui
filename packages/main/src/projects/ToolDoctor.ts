/**
 * ToolDoctor: notices a tool that stopped working and puts it back, using only
 * the recipe CLUI itself used to install it. The probe and the reinstall are
 * injected, so this file knows nothing about any particular tool.
 */

export type ProbeResult =
  | { status: 'healthy' }
  | { status: 'broken'; reason: string }
  /** Nothing to check (not a natively installed tool). */
  | { status: 'skip' };

export interface RepairOutcome {
  ok: boolean;
  error?: string;
}

export interface ToolRepairNotice {
  state: 'repairing' | 'repaired' | 'failed';
  message: string;
}

export interface ToolDoctorDeps<Meta> {
  /** Run the tool's own verify command with a short timeout. */
  probe(meta: Meta, signal?: AbortSignal): Promise<ProbeResult>;
  /** Reinstall from the main-owned recipe. Throws on failure. */
  reinstall(meta: Meta, onLog: (line: string) => void, signal?: AbortSignal): Promise<void>;
  /** Stable id used to cache and de-duplicate. */
  idOf(meta: Meta): string;
  now?: () => number;
  /** How long a healthy result is trusted. */
  healthyTtlMs?: number;
}

export interface EnsureResult {
  ok: boolean;
  /** Plain-language message, set when ok is false. */
  error?: string;
  repaired?: boolean;
}

const DEFAULT_TTL_MS = 5 * 60_000;

export class ToolDoctor<Meta> {
  private readonly healthyUntil = new Map<string, number>();
  private readonly repairs = new Map<string, Promise<RepairOutcome>>();
  private readonly now: () => number;
  private readonly ttl: number;

  constructor(private readonly deps: ToolDoctorDeps<Meta>) {
    this.now = deps.now ?? Date.now;
    this.ttl = deps.healthyTtlMs ?? DEFAULT_TTL_MS;
  }

  /** Forget cached results (after an install, update or removal). */
  forget(id?: string): void {
    if (id) this.healthyUntil.delete(id); else this.healthyUntil.clear();
  }

  async check(meta: Meta, options: { force?: boolean; signal?: AbortSignal } = {}): Promise<ProbeResult> {
    const id = this.deps.idOf(meta);
    if (!options.force && (this.healthyUntil.get(id) ?? 0) > this.now()) return { status: 'healthy' };
    let result: ProbeResult;
    try {
      result = await this.deps.probe(meta, options.signal);
    } catch (err: unknown) {
      result = { status: 'broken', reason: err instanceof Error ? err.message : String(err) };
    }
    options.signal?.throwIfAborted();
    if (result.status === 'healthy') this.healthyUntil.set(id, this.now() + this.ttl);
    else this.healthyUntil.delete(id);
    return result;
  }

  /** Reinstall, then check again. Concurrent calls for one tool share one repair. */
  repair(meta: Meta, onLog: (line: string) => void = () => {}, signal?: AbortSignal): Promise<RepairOutcome> {
    const id = this.deps.idOf(meta);
    const running = this.repairs.get(id);
    if (running) return running;
    const job = this.doRepair(meta, onLog, signal).finally(() => this.repairs.delete(id));
    this.repairs.set(id, job);
    return job;
  }

  private async doRepair(meta: Meta, onLog: (line: string) => void, signal?: AbortSignal): Promise<RepairOutcome> {
    this.healthyUntil.delete(this.deps.idOf(meta));
    try {
      signal?.throwIfAborted();
      await this.deps.reinstall(meta, onLog, signal);
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    signal?.throwIfAborted();
    const after = await this.check(meta, { force: true, signal });
    if (after.status === 'broken') return { ok: false, error: after.reason };
    return { ok: true };
  }

  /**
   * Before a run: make sure the tool works, repairing it first if it does not.
   * `name` is the tool's display name for the messages the person sees.
   */
  async ensureHealthy(meta: Meta, name: string, notify: (notice: ToolRepairNotice) => void = () => {}, signal?: AbortSignal): Promise<EnsureResult> {
    signal?.throwIfAborted();
    const first = await this.check(meta, { signal });
    signal?.throwIfAborted();
    if (first.status !== 'broken') return { ok: true };

    notify({ state: 'repairing', message: `CLUI is repairing ${name}…` });
    const outcome = await this.repair(meta, undefined, signal);
    signal?.throwIfAborted();
    if (outcome.ok) {
      notify({ state: 'repaired', message: `${name} is working again.` });
      return { ok: true, repaired: true };
    }
    const details = outcome.error ?? first.reason;
    notify({ state: 'failed', message: `${name} stopped working and CLUI couldn't repair it.` });
    return { ok: false, error: `${name} stopped working and CLUI couldn't repair it. Details: ${details}` };
  }
}
