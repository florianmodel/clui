import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-pm-native-'));
vi.mock('../../paths.js', () => ({
  getProjectsDir: () => path.join(root, 'projects'),
  getToolsDir: () => path.join(root, 'tools'),
  getUserDataDir: () => root,
}));

import { ProjectManager } from '../ProjectManager.js';
import { KnownToolRegistry } from '../../native/KnownToolRegistry.js';
import type { DockerManager } from '../../docker/DockerManager.js';

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

type Internals = {
  nativeInstall: {
    isInstalled: ReturnType<typeof vi.fn>;
    pickPackageManager: ReturnType<typeof vi.fn>;
    install: ReturnType<typeof vi.fn>;
    verify: ReturnType<typeof vi.fn>;
  };
  managedTools: { canInstall: ReturnType<typeof vi.fn>; install: ReturnType<typeof vi.fn> };
  pythonTools: { canInstall: ReturnType<typeof vi.fn>; install: ReturnType<typeof vi.fn> };
  nodeTools: { canInstall: ReturnType<typeof vi.fn>; install: ReturnType<typeof vi.fn> };
  prepareNativeRuntime: (entry: unknown, projectId: string, send: (stage: string, message: string) => void) => Promise<{ binary: string; version: string } | null>;
};

function setup(options: { installed?: boolean; canDownload?: boolean; canUv?: boolean; canNode?: boolean; pm?: string | null; dockerOk?: boolean; downloadError?: string }) {
  const checkHealth = vi.fn(async () => ({ ok: options.dockerOk ?? false }));
  const manager = new ProjectManager({ checkHealth } as unknown as DockerManager, '/scripts') as unknown as Internals;
  manager.nativeInstall = {
    isInstalled: vi.fn(async () => ({ installed: options.installed ?? false, version: '1.0' })),
    pickPackageManager: vi.fn(async () => options.pm ?? null),
    install: vi.fn(async () => ({ ok: true })),
    verify: vi.fn(async () => '1.0'),
  };
  manager.managedTools = {
    canInstall: vi.fn(() => options.canDownload ?? false),
    install: options.downloadError
      ? vi.fn(async () => { throw new Error(options.downloadError); })
      : vi.fn(async () => '/tools/rg'),
  };
  manager.pythonTools = {
    canInstall: vi.fn(() => options.canUv ?? false),
    install: vi.fn(async () => '/tools/_uv/bin/vd'),
  };
  manager.nodeTools = {
    canInstall: vi.fn(() => options.canNode ?? false),
    install: vi.fn(async () => '/tools/_node/bin/svgo'),
  };
  const messages: string[] = [];
  const run = (projectKey: string) =>
    manager.prepareNativeRuntime(KnownToolRegistry.lookup(projectKey), projectKey, (_stage, message) => messages.push(message));
  return { manager, run, messages, checkHealth };
}

const RIPGREP = 'burntsushi--ripgrep';
const FFMPEG = 'ffmpeg--ffmpeg';

describe('ProjectManager.prepareNativeRuntime', () => {
  beforeEach(() => vi.clearAllMocks());

  it('uses an installed binary without downloading, installing, or probing Docker', async () => {
    const { manager, run, checkHealth } = setup({ installed: true, canDownload: true, pm: 'brew' });
    await expect(run(RIPGREP)).resolves.toEqual({ binary: 'rg', version: '1.0' });
    expect(manager.managedTools.install).not.toHaveBeenCalled();
    expect(manager.nativeInstall.install).not.toHaveBeenCalled();
    expect(checkHealth).not.toHaveBeenCalled();
  });

  it('prefers CLUI\'s own download over a package manager', async () => {
    const { manager, run } = setup({ canDownload: true, pm: 'brew' });
    await expect(run(RIPGREP)).resolves.toEqual({ binary: 'rg', version: '1.0' });
    expect(manager.managedTools.install).toHaveBeenCalledTimes(1);
    expect(manager.nativeInstall.install).not.toHaveBeenCalled();
  });

  it('works with no package manager and no Docker when a download exists', async () => {
    const { run, checkHealth } = setup({ canDownload: true, pm: null, dockerOk: false });
    await expect(run(RIPGREP)).resolves.toEqual({ binary: 'rg', version: '1.0' });
    expect(checkHealth).not.toHaveBeenCalled();
  });

  it('falls back to the package manager when the download fails', async () => {
    const { manager, run, messages } = setup({ canDownload: true, pm: 'brew', downloadError: 'Tool download failed its checksum' });
    await expect(run(RIPGREP)).resolves.toEqual({ binary: 'rg', version: '1.0' });
    expect(manager.nativeInstall.install).toHaveBeenCalledTimes(1);
    expect(messages.join('\n')).toMatch(/trying brew instead/);
  });

  it('stops on cancel instead of continuing into another install route', async () => {
    const { manager, run } = setup({ canDownload: true, pm: 'brew', downloadError: 'Tool download canceled' });
    await expect(run(RIPGREP)).rejects.toThrow(/canceled/);
    expect(manager.nativeInstall.install).not.toHaveBeenCalled();
  });

  it('reports a failed download when there is nothing to fall back to', async () => {
    const { run } = setup({ canDownload: true, pm: null, downloadError: 'Tool download failed (HTTP 500)' });
    await expect(run(RIPGREP)).rejects.toThrow(/Could not download rg/);
  });

  it('installs Python tools through the bundled uv, ahead of a package manager', async () => {
    const { manager, run } = setup({ canUv: true, pm: 'pip' });
    await expect(run('saulpw--visidata')).resolves.toEqual({ binary: 'vd', version: '1.0' });
    expect(manager.pythonTools.install).toHaveBeenCalledTimes(1);
    expect(manager.managedTools.install).not.toHaveBeenCalled();
    expect(manager.nativeInstall.install).not.toHaveBeenCalled();
  });

  it('does not use uv on machines where it cannot run', async () => {
    const { manager, run } = setup({ canUv: false, pm: 'pip' });
    await expect(run('saulpw--visidata')).resolves.toEqual({ binary: 'vd', version: '1.0' });
    expect(manager.pythonTools.install).not.toHaveBeenCalled();
    expect(manager.nativeInstall.install).toHaveBeenCalledTimes(1);
  });

  it('installs Node tools through the bundled Node.js, ahead of a global npm', async () => {
    const { manager, run, checkHealth } = setup({ canNode: true, pm: 'npm' });
    await expect(run('svg--svgo')).resolves.toEqual({ binary: 'svgo', version: '1.0' });
    expect(manager.nodeTools.install).toHaveBeenCalledTimes(1);
    expect(manager.nativeInstall.install).not.toHaveBeenCalled();
    expect(checkHealth).not.toHaveBeenCalled();
  });

  it('needs neither npm nor Docker for a Node tool when the bundled Node.js can run', async () => {
    const { manager, run, checkHealth } = setup({ canNode: true, pm: null, dockerOk: false });
    await expect(run('svg--svgo')).resolves.toEqual({ binary: 'svgo', version: '1.0' });
    expect(manager.nodeTools.install).toHaveBeenCalledTimes(1);
    expect(checkHealth).not.toHaveBeenCalled();
  });

  it('falls back to a global npm on machines where the bundled Node.js cannot run', async () => {
    const { manager, run } = setup({ canNode: false, pm: 'npm' });
    await expect(run('svg--svgo')).resolves.toEqual({ binary: 'svgo', version: '1.0' });
    expect(manager.nodeTools.install).not.toHaveBeenCalled();
    expect(manager.nativeInstall.install).toHaveBeenCalledTimes(1);
  });

  it('does not offer a download for tools CLUI has no pinned build of', async () => {
    const { manager, run } = setup({ canDownload: true, canUv: true, canNode: true, pm: 'brew' });
    await expect(run(FFMPEG)).resolves.toEqual({ binary: 'ffmpeg', version: '1.0' });
    expect(manager.managedTools.install).not.toHaveBeenCalled();
    expect(manager.nodeTools.install).not.toHaveBeenCalled();
    expect(manager.nativeInstall.install).toHaveBeenCalledTimes(1);
  });

  it('returns null (Docker) only when no native route exists and Docker is up', async () => {
    const withDocker = setup({ dockerOk: true });
    await expect(withDocker.run(FFMPEG)).resolves.toBeNull();
    const without = setup({ dockerOk: false });
    await expect(without.run(FFMPEG)).rejects.toThrow(/Cannot install ffmpeg/);
  });

  it('never treats an unknown repository as native', async () => {
    const { manager } = setup({ installed: true, canDownload: true, pm: 'brew' });
    await expect(manager.prepareNativeRuntime(null, 'someone--thing', () => {})).resolves.toBeNull();
  });
});

it('uses the pinned Python recipe without Docker for pdf2docx', async () => {
  const { manager, run, checkHealth } = setup({ canUv: true });
  await expect(run('ArtifexSoftware--pdf2docx')).resolves.toMatchObject({ binary: 'pdf2docx' });
  expect(manager.pythonTools.install).toHaveBeenCalledWith(
    expect.objectContaining({ package: 'pdf2docx', version: '0.5.13' }),
    'ArtifexSoftware--pdf2docx', expect.any(Function),
  );
  expect(checkHealth).not.toHaveBeenCalled();
});
