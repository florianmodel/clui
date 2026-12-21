import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./paths.js', () => ({ getUserDataDir: () => '/unused' }));
import { ErrorLogger } from './ErrorLogger.js';

let root: string;
let logPath: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'clui-error-log-'));
  logPath = join(root, 'log.jsonl');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('ErrorLogger', () => {
  it('rewrites legacy records and persists only minimized diagnostics for new records', async () => {
    await writeFile(logPath, JSON.stringify({
      id: 'legacy-record',
      timestamp: new Date().toISOString(),
      category: 'run-failure',
      projectId: 'private-project',
      message: 'A private filename caused this failure',
      detail: 'Permission denied opening /Users/alex/private.pdf',
      metadata: { exitCode: 23, command: 'tool --secret fulltoken' },
    }) + '\n', { mode: 0o644 });
    const logger = new ErrorLogger(logPath);
    logger.logRunFailure({
      projectId: 'another-project',
      command: 'tool confidential.mov',
      exitCode: 2,
      stderrTail: 'Unknown argument: private-text',
    });

    const list = await logger.getAll();
    expect(list.map((record) => record.metadata?.exitCode)).toEqual([2, 23]);
    expect(list.map((record) => record.detail)).toEqual(['bad-argument', 'permission-denied']);
    expect(await readFile(logPath, 'utf8')).not.toMatch(/private|fulltoken|confidential|another-project/);
    if (process.platform !== 'win32') expect((await stat(logPath)).mode & 0o777).toBe(0o600);
  });

  it('caps bursts, serializes clear with new records and reloads the same order', async () => {
    const logger = new ErrorLogger(logPath);
    for (let exitCode = 1; exitCode <= 600; exitCode += 1) logger.logRunFailure({ exitCode });
    const capped = await logger.getAll();
    expect(capped).toHaveLength(500);
    expect(capped[0]?.metadata?.exitCode).toBe(600);
    expect(capped[499]?.metadata?.exitCode).toBe(101);

    logger.logRunFailure({ exitCode: 601 });
    const clearing = logger.clear();
    logger.logRunFailure({ exitCode: 602 });
    await clearing;
    const records = await logger.getAll();
    expect(records.map((record) => record.metadata?.exitCode)).toEqual([602]);
    expect(await new ErrorLogger(logPath).getAll()).toEqual(records);
  });
});
