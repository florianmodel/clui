import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A Mac without the Xcode command line tools: the developer-tool shims fail.
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    execFileSync: (command: string, ...rest: unknown[]) => {
      if (/\/(GetFileInfo|SetFile)$/.test(command)) throw new Error('xcode-select: no developer tools were found');
      return (actual.execFileSync as (...args: unknown[]) => unknown)(command, ...rest);
    },
  };
});

import { FileContextService } from './FileContextService.js';

const FINDER_INFO = 'com.apple.FinderInfo';
let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-finder-mac-'));
  file = path.join(dir, 'note.txt');
  fs.writeFileSync(file, 'hello');
});
afterEach(() => {
  if (process.platform === 'darwin') execFileSync('/usr/bin/chflags', ['nouchg', file]);
  fs.rmSync(dir, { recursive: true, force: true });
});

const service = () => new FileContextService({
  recentStore: { list: () => [], remember: () => {} },
  listInstalledProjects: () => [],
});
const value = (context: ReturnType<FileContextService['scan']>, id: string) =>
  context.editableFields.find((field) => field.id === id)?.value;
const finderInfo = () => execFileSync('/usr/bin/xattr', ['-px', FINDER_INFO, file], { encoding: 'utf8' }).replace(/\s/g, '').toLowerCase();

describe.skipIf(process.platform !== 'darwin')('Finder attributes without developer tools', () => {
  it('locks and unlocks, applying other changes around the lock', () => {
    const locked = service().applyChanges(file, { locked: true, hideExtension: true, tags: ['Work'] });
    expect(value(locked, 'locked')).toBe(true);
    expect(value(locked, 'hideExtension')).toBe(true);
    expect(value(locked, 'tags')).toEqual(['Work']);
    expect(() => fs.writeFileSync(file, 'changed')).toThrow();

    const unlocked = service().applyChanges(file, { locked: false, hideExtension: false, tags: [] });
    expect(value(unlocked, 'locked')).toBe(false);
    expect(value(unlocked, 'hideExtension')).toBe(false);
    expect(value(unlocked, 'tags')).toEqual([]);
    expect(() => execFileSync('/usr/bin/xattr', ['-px', FINDER_INFO, file], { stdio: 'pipe' })).toThrow();
  });

  it('changes only the hidden-extension bit of FinderInfo', () => {
    const before = '5445585474747874' + '0400' + '000100020000' + '00000000000000000005000000000007';
    execFileSync('/usr/bin/xattr', ['-wx', FINDER_INFO, before, file]);
    expect(value(service().scan(file), 'hideExtension')).toBe(false);
    expect(value(service().applyChanges(file, { hideExtension: true }), 'hideExtension')).toBe(true);
    expect(finderInfo()).toBe(before.slice(0, 16) + '0410' + before.slice(20));
    service().applyChanges(file, { hideExtension: false });
    expect(finderInfo()).toBe(before);
  });
});
