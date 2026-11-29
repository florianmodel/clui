import { describe, expect, it } from 'vitest';
import { chooseInstallMode } from '../install-mode.js';

const base = { knownTool: true, binaryInstalled: false, managedDownloadAvailable: false, packageManagerAvailable: false, dockerAvailable: false };

describe('chooseInstallMode', () => {
  it('uses native for a known tool even when Docker is running', () => {
    expect(chooseInstallMode({ ...base, packageManagerAvailable: true, dockerAvailable: true })).toBe('native');
    expect(chooseInstallMode({ ...base, binaryInstalled: true, dockerAvailable: true })).toBe('native');
  });

  it('uses an already-installed binary without any package manager or Docker', () => {
    expect(chooseInstallMode({ ...base, binaryInstalled: true })).toBe('native');
  });

  it('uses native when CLUI can download the tool itself, with no package manager or Docker', () => {
    expect(chooseInstallMode({ ...base, managedDownloadAvailable: true })).toBe('native');
  });

  it('falls back to Docker when a known tool cannot be installed natively', () => {
    expect(chooseInstallMode({ ...base, dockerAvailable: true })).toBe('docker');
  });

  it('reports no runtime when neither route is possible', () => {
    expect(chooseInstallMode(base)).toBeNull();
  });

  it('never picks native for unknown repositories', () => {
    expect(chooseInstallMode({ knownTool: false, binaryInstalled: true, managedDownloadAvailable: true, packageManagerAvailable: true, dockerAvailable: false })).toBe('docker');
  });
});
