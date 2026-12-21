import * as fs from 'fs';
import * as path from 'path';

/** Leave backups available for recovery if the filesystem also rejects rollback. */
export class ProjectRollbackError extends AggregateError {}

/** Replace project files in one synchronous operation, with metadata published last. */
export function publishProjectFiles(
  stagingDir: string,
  files: { staged?: string; target: string }[],
  backupDir = stagingDir,
): void {
  const undo: { from: string; to: string }[] = [];
  try {
    for (const [index, { staged, target }] of files.entries()) {
      const backup = path.join(backupDir, `previous-${index}`);
      try {
        fs.renameSync(target, backup);
        undo.push({ from: backup, to: target });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }

      if (staged) {
        fs.renameSync(staged, target);
        undo.push({ from: target, to: staged });
      }
    }
  } catch (error) {
    const failures: unknown[] = [];
    for (const { from, to } of undo.reverse()) {
      try {
        fs.renameSync(from, to);
      } catch (rollbackError) {
        failures.push(rollbackError);
      }
    }
    if (failures.length) {
      throw new ProjectRollbackError([error, ...failures], `Could not restore the project. Recovery files are in ${stagingDir}.`);
    }
    throw error;
  }
}
