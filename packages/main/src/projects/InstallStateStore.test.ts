import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-install-state-test-'));
vi.mock('../paths.js', () => ({ getProjectsDir: () => root }));

import { InstallStateStore } from './InstallStateStore.js';

afterEach(() => {
  for (const entry of fs.readdirSync(root)) fs.rmSync(path.join(root, entry), { recursive: true, force: true });
});

describe('InstallStateStore', () => {
  it('persists completed stages and retryable classified failures', () => {
    const store = new InstallStateStore();
    store.update('owner--repo', 'cloning', 'Cloning');
    store.update('owner--repo', 'detecting', 'Detecting');
    store.fail('owner--repo', 'Network timeout', 'network');
    const state = store.get('owner--repo');
    expect(state?.completedStages).toEqual(['cloning', 'detecting']);
    expect(state?.retryable).toBe(true);
    expect(state?.errorCategory).toBe('network');
  });

  it('refuses project ids that escape the project directory', () => {
    expect(() => new InstallStateStore().update('../escape', 'cloning', 'No')).toThrow('Invalid project id');
  });
});
