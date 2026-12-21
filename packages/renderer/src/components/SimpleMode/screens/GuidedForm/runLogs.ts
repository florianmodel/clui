import type { ExecLogEvent } from '@gui-bridge/shared';

const MAX_LOGS = 1000;
const MAX_LINE = 4096;
const MAX_DIAGNOSTICS = 8000;

/** Keep the most recent log entries in chronological order. */
export class LogRing {
  private entries: ExecLogEvent[] = [];
  private start = 0;

  push(event: ExecLogEvent) {
    const line = event.line.length > MAX_LINE ? `…${event.line.slice(-MAX_LINE)}` : event.line;
    this.entries[this.start] = { ...event, line };
    this.start = (this.start + 1) % MAX_LOGS;
  }

  toArray(): ExecLogEvent[] {
    return [...this.entries.slice(this.start), ...this.entries.slice(0, this.start)];
  }
}

export function appendDiagnostic(previous: string, line: string): string {
  return `${previous}${line.slice(-MAX_DIAGNOSTICS)}\n`.slice(-MAX_DIAGNOSTICS);
}
