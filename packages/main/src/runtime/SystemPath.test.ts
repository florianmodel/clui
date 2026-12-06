import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { executableSearchPath, resolveExecutable } from './SystemPath.js';

describe('SystemPath', () => {
  it('preserves the inherited path and adds standard executable locations', () => {
    const result = executableSearchPath('/custom/bin').split(path.delimiter);
    expect(result).toContain('/custom/bin');
    expect(result).toContain('/usr/local/bin');
    expect(result).toContain('/usr/bin');
  });

  it('resolves an executable from an explicit search path', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-system-path-'));
    const executable = path.join(directory, process.platform === 'win32' ? 'npm.cmd' : 'npm');
    try {
      fs.writeFileSync(executable, '#!/bin/sh\nexit 0\n');
      fs.chmodSync(executable, 0o755);
      expect(resolveExecutable('npm', directory)).toBe(executable);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('returns a helpful error instead of spawn ENOENT', () => {
    expect(() => resolveExecutable('npm', '/definitely/missing')).toThrow('npm was not found');
  });
});
