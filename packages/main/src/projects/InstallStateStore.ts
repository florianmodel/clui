import * as fs from 'fs';
import * as path from 'path';
import type { InstallStage, InstallState } from '@gui-bridge/shared';
import { getProjectsDir } from '../paths.js';

export class InstallStateStore {
  update(projectId: string, stage: InstallStage, message: string): InstallState {
    const existing = this.get(projectId);
    const now = new Date().toISOString();
    const completedStages = [...(existing?.completedStages ?? [])];
    if (existing && existing.stage !== stage && !['error', 'complete'].includes(existing.stage) && !completedStages.includes(existing.stage)) completedStages.push(existing.stage);
    const state: InstallState = {
      projectId, stage, message,
      startedAt: existing?.startedAt ?? now,
      updatedAt: now,
      completedStages,
      retryable: stage === 'error',
      error: stage === 'error' ? message : undefined,
    };
    this.write(projectId, state);
    return state;
  }

  fail(projectId: string, message: string, errorCategory: InstallState['errorCategory']): InstallState {
    const failed = { ...this.update(projectId, 'error', message), retryable: true, error: message, errorCategory };
    this.write(projectId, failed);
    return failed;
  }

  get(projectId: string): InstallState | null {
    try { return JSON.parse(fs.readFileSync(this.pathFor(projectId), 'utf8')) as InstallState; }
    catch { return null; }
  }

  private write(projectId: string, state: InstallState): void {
    const target = this.pathFor(projectId);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(temp, target);
  }

  private pathFor(projectId: string): string {
    const root = path.resolve(getProjectsDir());
    const target = path.resolve(root, projectId, 'install-state.json');
    if (!target.startsWith(root + path.sep)) throw new Error('Invalid project id.');
    return target;
  }
}
