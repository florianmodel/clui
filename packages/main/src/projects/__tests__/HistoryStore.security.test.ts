import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-history-store-test-'));
vi.mock('../../paths.js', () => ({ getProjectsDir: () => root }));

import { HistoryStore, sanitizeRunInputs } from '../HistoryStore.js';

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

  it('marks only the recovered run as delivered and never recreates cleared history', () => {
    const store = new HistoryStore();
    const key = 'owner--repo';
    store.append(key, { ...record, success: false, exitCode: -1 });
    store.append(key, { ...record, id: 'later' });
    store.markSaved(key, record.id, ['first', 'second']);
    expect(store.list(key)).toEqual([{ ...record, id: 'later' }, { ...record, outputFiles: ['first', 'second'] }]);
    store.clear(key);
    store.markSaved(key, record.id, ['first']);
    expect(store.list(key)).toEqual([]);
    expect(() => store.markSaved('../', record.id, [])).toThrow('Invalid project id');
  });

  it('round-trips records for valid ids', () => {
    const store = new HistoryStore();
    store.append('owner--repo', record);
    expect(store.list('owner--repo')).toHaveLength(1);
    expect(store.list('owner--repo')[0]?.id).toBe('run-1');
    store.clear('owner--repo');
    expect(store.list('owner--repo')).toHaveLength(0);
  });

  it('keeps only bounded primitive inputs when writing', () => {
    const store = new HistoryStore();
    const inputs = {
      ok: 'x', n: 3, b: true, files: ['/a', '/b'],
      'bad key!': 'x', '__proto__': 'x', obj: { a: 1 }, nested: [['x']], mixed: ['a', 1],
      huge: 'y'.repeat(5000), many: Array.from({ length: 51 }, () => 'a'), nan: Number.NaN, nul: null,
    };
    store.append('owner--repo', { ...record, inputs: inputs as never });
    expect(store.list('owner--repo')[0]?.inputs).toEqual({ ok: 'x', n: 3, b: true, files: ['/a', '/b'] });
  });

  it('caps the number of input keys', () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 100; i++) many[`k${i}`] = 'v';
    expect(Object.keys(sanitizeRunInputs(many) ?? {})).toHaveLength(32);
  });

  it('sanitizes inputs again when reading a tampered history file', () => {
    const store = new HistoryStore();
    store.append('owner--repo', record);
    const file = path.join(root, 'owner--repo', 'history.json');
    fs.writeFileSync(file, JSON.stringify([{ ...record, inputs: { a: 'ok', b: { x: 1 }, 'c d': 'x', e: 'z'.repeat(9000) } }, 'junk', null]));
    const list = store.list('owner--repo');
    expect(list).toHaveLength(1);
    expect(list[0]?.inputs).toEqual({ a: 'ok' });
  });

  it('drops inputs that are not an object', () => {
    expect(sanitizeRunInputs('x')).toBeUndefined();
    expect(sanitizeRunInputs([1, 2])).toBeUndefined();
    expect(sanitizeRunInputs(null)).toBeUndefined();
  });
});
