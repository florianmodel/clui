import * as fs from 'fs';
import * as path from 'path';
import type { RunRecord } from '@gui-bridge/shared';
import { getProjectsDir } from '../paths.js';

const MAX_RECORDS = 100;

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
      return JSON.parse(raw) as RunRecord[];
    } catch {
      return [];
    }
  }

  append(projectId: string, record: RunRecord): void {
    const records = this.readAll(projectId);
    records.unshift(record); // newest first
    const trimmed = records.slice(0, MAX_RECORDS);
    const p = this.historyPath(projectId);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(trimmed, null, 2), 'utf8');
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
