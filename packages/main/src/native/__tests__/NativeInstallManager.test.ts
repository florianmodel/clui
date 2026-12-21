import { describe, expect, it, vi } from 'vitest';
import { NativeInstallManager } from '../NativeInstallManager.js';

describe('NativeInstallManager', () => {
  it('detects pip support when only pip is installed', async () => {
    const manager = new NativeInstallManager();
    const whichSpy = vi.spyOn(
      manager as unknown as { which: (binary: string) => Promise<string | null> },
      'which',
    );

    whichSpy.mockImplementation(async (binary: string) => {
      if (binary === 'pip') return '/usr/bin/pip';
      return null;
    });

    const capabilities = await manager.detectCapabilities();

    expect(capabilities.hasPip).toBe(true);
    expect(whichSpy).toHaveBeenCalledWith('pip3');
    expect(whichSpy).toHaveBeenCalledWith('pip');
  });

  it('uses pip when pip3 is unavailable', async () => {
    const manager = new NativeInstallManager();
    const detectPipBinary = vi.spyOn(
      manager as unknown as { detectPipBinary: () => Promise<string> },
      'detectPipBinary',
    ).mockResolvedValue('pip');

    const command = await (manager as unknown as { buildInstallCommand: (pm: 'pip', install: { pip: string }) => Promise<string[]> })
      .buildInstallCommand('pip', { pip: 'yt-dlp' });

    expect(command).toEqual(['pip', 'install', '--user', 'yt-dlp']);
    expect(detectPipBinary).toHaveBeenCalled();
  });
});

it('accepts a successful check when help is written only to stderr', async () => {
  const manager = new NativeInstallManager();
  vi.spyOn(manager as unknown as { which: (binary: string) => Promise<string | null> }, 'which')
    .mockResolvedValue(process.execPath);
  await expect(manager.verify({
    projectKey: 'example--tool', binary: 'tool', install: {}, dockerfile: '',
    verifyArgs: ['-e', 'console.error("usage: tool")'],
  })).resolves.toBe('installed');
});

it('terminates every in-flight install, with or without a project id', async () => {
  const manager = new NativeInstallManager();
  const internals = manager as unknown as {
    pickPackageManager: () => Promise<string>;
    buildInstallCommand: () => Promise<string[]>;
  };
  vi.spyOn(internals, 'pickPackageManager').mockResolvedValue('npm');
  vi.spyOn(internals, 'buildInstallCommand').mockResolvedValue([process.execPath, '-e', 'setTimeout(() => {}, 4000)']);
  const entry = { projectKey: 'example--tool', binary: 'tool', install: {}, dockerfile: '', verifyArgs: [] };
  let started = 0;
  const runs = [undefined, 'example--tool'].map((id) => manager.install(entry, () => { started += 1; }, id));
  await vi.waitFor(() => expect(started).toBe(2));
  await new Promise((resolve) => setImmediate(resolve));
  manager.cancelAll();
  for (const result of await Promise.all(runs)) expect(result.ok).toBe(false);
});
