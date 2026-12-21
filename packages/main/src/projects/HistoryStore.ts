import { randomUUID } from 'node:crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { RunRecord } from '@gui-bridge/shared';
import { getProjectsDir } from '../paths.js';

const MAX_RECORDS = 100;
const MAX_INPUT_KEYS = 32;
const MAX_INPUT_STRING = 4096;
const MAX_INPUT_ARRAY = 50;
const INPUT_KEY_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * Run inputs come from the renderer, so they are untrusted both when written
 * and when read back. Keep only bounded primitives (and arrays of strings).
 */
export function sanitizeRunInputs(raw: unknown): RunRecord['inputs'] | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string | number | boolean | string[]> = Object.create(null) as Record<string, string | number | boolean | string[]>;
  let count = 0;
  for (const key of Object.keys(raw)) {
    if (count >= MAX_INPUT_KEYS) break;
    if (!INPUT_KEY_PATTERN.test(key)) continue;
    const v = (raw as Record<string, unknown>)[key];
    if (typeof v === 'string') {
      if (v.length > MAX_INPUT_STRING) continue;
      out[key] = v;
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v)) continue;
      out[key] = v;
    } else if (typeof v === 'boolean') {
      out[key] = v;
    } else if (Array.isArray(v)) {
      if (v.length > MAX_INPUT_ARRAY) continue;
      if (!v.every((x) => typeof x === 'string' && x.length <= MAX_INPUT_STRING)) continue;
      out[key] = [...(v as string[])];
    } else continue;
    count++;
  }
  return count > 0 ? { ...out } : undefined;
}

function sanitizeRecord(record: RunRecord): RunRecord {
  const { inputs, ...rest } = record;
  const clean = sanitizeRunInputs(inputs);
  return clean ? { ...rest, inputs: clean } : rest;
}

export class HistoryStore {
  private projectsDir: string;

  constructor() {
    this.projectsDir = getProjectsDir();
  }

  /**
   * Resolve the history file for a project, refusing ids that would escape the
   * projects root. projectId arrives from the renderer, so it is untrusted —
   * "../x" must never turn into a read/write/delete outside our data dir.
   */
  private historyPath(projectId: string): string {
    const root = path.resolve(this.projectsDir);
    const resolved = path.resolve(root, projectId, 'history.json');
    if (resolved !== root && resolved.startsWith(root + path.sep)) {
      return resolved;
    }
    throw new Error('Invalid project id.');
  }

  private readAll(projectId: string): RunRecord[] {
    // Guard first (outside try): an invalid project id must be rejected, not
    // silently treated as "no history".
    const p = this.historyPath(projectId);
    try {
      const raw = fs.readFileSync(p, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return (parsed as RunRecord[])
        .filter((r) => r && typeof r === 'object')
        .map(sanitizeRecord);
    } catch {
      return [];
    }
  }

  private write(projectId: string, records: RunRecord[]): void {
    const target = this.historyPath(projectId);
    const dir = path.dirname(target);
    fs.mkdirSync(dir, { recursive: true });
    const temp = path.join(dir, '.' + randomUUID() + '.tmp');
    try {
      fs.writeFileSync(temp, JSON.stringify(records, null, 2), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, target);
    } finally { fs.rmSync(temp, { force: true }); }
  }

  append(projectId: string, record: RunRecord): void {
    const records = this.readAll(projectId);
    records.unshift(sanitizeRecord(record)); // newest first
    const trimmed = records.slice(0, MAX_RECORDS);
    this.write(projectId, trimmed);
  }

  markSaved(projectId: string, runId: string, outputFiles: string[]): void {
    const records = this.readAll(projectId);
    const record = records.find(r => r.id === runId);
    if (!record) return;
    Object.assign(record, { success: true, exitCode: 0, outputFiles });
    this.write(projectId, records);
  }

  list(projectId: string): RunRecord[] {
    return this.readAll(projectId);
  }

  clear(projectId: string): void {
    try {
      fs.unlinkSync(this.historyPath(projectId));
    } catch {
      // file didn't exist or id was invalid — either way there is nothing to clear
    }
  }
}
