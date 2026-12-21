import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { ErrorCategory, ErrorRecord } from '@gui-bridge/shared';
import { diagnosticSignals, isDiagnosticSignal } from './diagnostics.js';
import { getUserDataDir } from './paths.js';

const MAX_RECORDS = 500;
const MAX_READ_BYTES = 2 * 1024 * 1024;

const MESSAGES: Record<ErrorCategory, string> = {
  'run-failure': 'Run failed',
  'run-crash': 'Run crashed',
  'autofix-failed': 'Repair suggestion failed',
  'autofix-applied': 'Repair suggestion generated',
  'autofix-rerun-ok': 'Re-run after repair succeeded',
  'autofix-rerun-fail': 'Re-run after repair failed',
  'schema-warnings': 'Schema generated with warnings',
  'schema-error': 'Schema generation failed',
  'install-error': 'Install failed',
  'analyzer-error': 'Analysis failed',
};

/** Keep only fixed categories/messages, normalized timestamps, numbers and
 * recognized diagnostic signals, including when reading older log files. */
function minimize(record: ErrorRecord): ErrorRecord | null {
  if (!record || !Object.hasOwn(MESSAGES, record.category) || typeof record.timestamp !== 'string') return null;
  const time = Date.parse(record.timestamp);
  if (!Number.isFinite(time)) return null;

  const metadata: NonNullable<ErrorRecord['metadata']> = {};
  for (const key of ['exitCode', 'warningCount'] as const) {
    const value = record.metadata?.[key];
    if (Number.isSafeInteger(value)) metadata[key] = value;
  }
  if (typeof record.metadata?.repaired === 'boolean') metadata.repaired = record.metadata.repaired;
  const signals = new Set(diagnosticSignals(record.detail));
  if (Array.isArray(record.metadata?.signals)) {
    for (const label of record.metadata.signals.slice(0, 20)) {
      if (typeof label === 'string' && isDiagnosticSignal(label)) signals.add(label);
    }
  }
  if (isDiagnosticSignal(record.metadata?.errorClass)) signals.add(record.metadata!.errorClass as string);
  if (signals.size > 0) metadata.signals = [...signals];

  const id = typeof record.id === 'string' && /^[a-f0-9-]{36}$/.test(record.id) ? record.id : randomUUID();
  return {
    id,
    timestamp: new Date(time).toISOString(),
    category: record.category,
    message: MESSAGES[record.category],
    detail: signals.size > 0 ? [...signals].join(', ') : undefined,
    metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
  };
}

export class ErrorLogger {
  private records: ErrorRecord[] | null = null;
  private pending: ErrorRecord[] = [];
  private clearPending = false;
  private drain: Promise<void> | null = null;

  constructor(private readonly overridePath?: string) {}

  private get logPath(): string {
    return this.overridePath ?? path.join(getUserDataDir(), 'error-log.jsonl');
  }

  logRunFailure(opts: {
    projectId?: string;
    workflowId?: string;
    workflowName?: string;
    exitCode: number;
    command?: string;
    stderrTail?: string;
  }): void {
    this.append('run-failure', opts.stderrTail, { exitCode: opts.exitCode });
  }

  logRunCrash(opts: { projectId?: string; workflowId?: string; error: string }): void {
    this.append('run-crash', opts.error);
  }

  logAutofix(opts: {
    projectId?: string;
    workflowId?: string;
    ok: boolean;
    errorClass?: string;
    shortReason?: string;
    explanation?: string;
    error?: string;
  }): void {
    this.append(opts.ok ? 'autofix-applied' : 'autofix-failed', opts.error, { errorClass: opts.errorClass });
  }

  logAutofixRerun(opts: {
    projectId?: string;
    workflowId?: string;
    success: boolean;
    exitCode?: number;
    stderrTail?: string;
  }): void {
    this.append(opts.success ? 'autofix-rerun-ok' : 'autofix-rerun-fail', opts.stderrTail, { exitCode: opts.exitCode });
  }

  logSchemaWarnings(opts: { projectId?: string; dockerImage?: string; warnings: string[]; repaired: boolean }): void {
    if (opts.warnings.length === 0) return;
    this.append('schema-warnings', undefined, { warningCount: opts.warnings.length, repaired: opts.repaired });
  }

  logSchemaError(opts: { projectId?: string; dockerImage?: string; error: string }): void {
    this.append('schema-error', opts.error);
  }

  logInstallError(opts: { projectId?: string; owner?: string; repo?: string; error: string }): void {
    this.append('install-error', opts.error);
  }

  logAnalyzerError(opts: { projectId?: string; repoDir?: string; error: string }): void {
    this.append('analyzer-error', opts.error);
  }

  async getAll(): Promise<ErrorRecord[]> {
    await this.flush();
    return [...(this.records ?? [])].reverse();
  }

  async clear(): Promise<void> {
    this.pending = [];
    this.clearPending = true;
    await this.flush();
  }

  getLogPath(): string {
    return this.logPath;
  }

  private append(category: ErrorCategory, detail?: string, metadata?: ErrorRecord['metadata']): void {
    const record = minimize({
      id: randomUUID(), timestamp: new Date().toISOString(), category, message: MESSAGES[category], detail, metadata,
    });
    if (!record) return;
    if (this.pending.length === MAX_RECORDS) this.pending.shift();
    this.pending.push(record);
    void this.flush();
  }

  /** Coalesce bursts into a single writer, with bounded pending records. */
  private flush(): Promise<void> {
    this.drain ??= this.drainWrites();
    return this.drain;
  }

  private async drainWrites(): Promise<void> {
    // Let flush set the active writer before processing an empty queue.
    await Promise.resolve();
    try {
      if (this.records === null) this.records = await this.load();
      while (this.clearPending || this.pending.length > 0) {
        const previous: ErrorRecord[] = this.clearPending ? [] : this.records;
        this.clearPending = false;
        this.records = [...previous, ...this.pending].slice(-MAX_RECORDS);
        this.pending = [];
        await this.write(this.records);
      }
    } finally {
      this.drain = null;
    }
  }

  private async load(): Promise<ErrorRecord[]> {
    try {
      const file = await fs.open(this.logPath, 'r');
      let content: string;
      try {
        const stat = await file.stat();
        if (!stat.isFile()) return [];
        const buffer = Buffer.alloc(Math.min(stat.size, MAX_READ_BYTES));
        const start = stat.size - buffer.length;
        const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
        content = buffer.toString('utf8', 0, bytesRead);
        if (start > 0) content = content.slice(content.indexOf('\n') + 1);
      } finally {
        await file.close();
      }
      const records = content.trimEnd().split('\n').slice(-MAX_RECORDS).flatMap((line): ErrorRecord[] => {
        try {
          const record = minimize(JSON.parse(line) as ErrorRecord);
          return record ? [record] : [];
        } catch {
          return [];
        }
      });
      // Replace older files before exposing the log path, including their mode.
      await this.write(records);
      return records;
    } catch {
      return [];
    }
  }

  private async write(records: ErrorRecord[]): Promise<void> {
    const temp = `${this.logPath}.${randomUUID()}.tmp`;
    try {
      await fs.mkdir(path.dirname(this.logPath), { recursive: true, mode: 0o700 });
      const content = records.map((r) => JSON.stringify(r) + '\n').join('');
      await fs.writeFile(temp, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await fs.rename(temp, this.logPath);
    } catch {
      // The local log is best-effort.
      await fs.rm(temp, { force: true }).catch(() => {});
    }
  }
}

export const errorLogger = new ErrorLogger();
