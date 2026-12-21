import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';

/** Fixed counters only. No event properties, paths, timestamps or identifiers are stored. */
const EVENTS = [
  'install.ready', 'install.noSchema', 'install.failed', 'install.canceled',
  'run.started', 'run.succeeded', 'run.failed', 'run.canceled', 'run.savePending',
  'save.retrySuccess', 'save.retryFailed', 'save.discard',
] as const;

export type ReliabilityEvent = typeof EVENTS[number];
export type ReliabilityCounters = Record<ReliabilityEvent, number>;

function emptyCounters(): ReliabilityCounters {
  return Object.fromEntries(EVENTS.map(event => [event, 0])) as ReliabilityCounters;
}

function parseCounters(text: string): ReliabilityCounters {
  const result = emptyCounters();
  const data: unknown = JSON.parse(text);
  if (!data || typeof data !== 'object' || Array.isArray(data)) return result;
  for (const event of EVENTS) {
    const value = (data as Record<string, unknown>)[event];
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) result[event] = value;
  }
  return result;
}

/** Main-owned local aggregate counters. Storage failures never interrupt a job. */
export class ReliabilityMetrics {
  private counters?: Promise<ReliabilityCounters>;
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  private load(): Promise<ReliabilityCounters> {
    if (!this.counters) {
      this.counters = fs.stat(this.filePath).then(async stat => {
        if (!stat.isFile() || stat.size > 16_384) return emptyCounters();
        return parseCounters(await fs.readFile(this.filePath, 'utf8'));
      }).catch(() => emptyCounters());
    }
    return this.counters;
  }

  private async persist(counters: ReliabilityCounters): Promise<void> {
    const directory = dirname(this.filePath);
    const temporary = join(directory, `.reliability-${randomUUID()}.tmp`);
    let created = false;
    try {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const handle = await fs.open(temporary, 'wx', 0o600);
      created = true;
      try {
        await handle.writeFile(JSON.stringify(counters), 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.rename(temporary, this.filePath);
      created = false;
    } catch {
      // Metrics are best effort. Preserve the in-memory counters for the next write.
    } finally {
      if (created) await fs.unlink(temporary).catch(() => {});
    }
  }

  record(event: ReliabilityEvent): Promise<void> {
    // The runtime boundary is checked even when called from untyped JavaScript.
    if (!(EVENTS as readonly unknown[]).includes(event)) return Promise.resolve();
    this.pending = this.pending.then(async () => {
      const counters = await this.load();
      counters[event] = Math.min(Number.MAX_SAFE_INTEGER, counters[event] + 1);
      await this.persist(counters);
    }).catch(() => {});
    return this.pending;
  }

  async read(): Promise<ReliabilityCounters> {
    await this.pending;
    return { ...await this.load() };
  }
}
