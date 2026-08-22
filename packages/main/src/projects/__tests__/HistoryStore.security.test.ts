import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-history-store-test-'));
vi.mock('../../paths.js', () => ({ getProjectsDir: () => root }));

import { HistoryStore } from '../HistoryStore.js';

afterEach(() => {
  for (const entry of fs.readdirSync(root)) fs.rmSync(path.join(root, entry), { recursive: true, force: true });
});

describe('HistoryStore security', () => {
  const record = {
    id: 'run-1', workflowId: 'convert', workflowName: 'Convert',
    startedAt: new Date().toISOString(), durationMs: 5, success: true, exitCode: 0,
    outputFiles: [],
  };

  it('refuses project ids that escape the projects root', () => {
    const store = new HistoryStore();
    expect(() => store.append('../../escape', record)).toThrow('Invalid project id');
    expect(() => store.list('../../escape')).toThrow('Invalid project id');
    expect(() => store.clear('../../escape')).not.toThrow(); // clear swallows and does nothing
  });

  it('never creates files outside the projects root', () => {
    const store = new HistoryStore();
    try {
      store.append('../../outside', record);
    } catch {
      // expected
    }
    expect(fs.existsSync(path.resolve(root, '../../outside/history.json'))).toBe(false);
  });

  it('round-trips records for valid ids', () => {
    const store = new HistoryStore();
    store.append('owner--repo', record);
    expect(store.list('owner--repo')).toHaveLength(1);
    expect(store.list('owner--repo')[0]?.id).toBe('run-1');
    store.clear('owner--repo');
    expect(store.list('owner--repo')).toHaveLength(0);
  });
});
