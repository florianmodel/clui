import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';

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

/** Write JSON via temp file + rename so crashes never leave truncated files. */
export function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = filePath + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } finally { fs.rmSync(tmpPath, { force: true }); }
}

export async function removeStagingDir(stagingDir: string): Promise<void> {
  await fs.promises.rm(stagingDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
}

/** Only remove tags created for this project. A damaged metadata file must
 * never authorize removal of an arbitrary Docker image. */
export function ownedImageTag(projectId: string, image: unknown): image is string {
  if (typeof image !== 'string') return false;
  const base = `gui-bridge-${projectId.toLowerCase()}`;
  if (image === base) return true;
  if (!image.startsWith(base + ':')) return false;
  return /^(?:rollback-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(image.slice(base.length + 1));
}
