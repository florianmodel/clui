import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../paths.js', () => ({ getToolsDir: () => '/nonexistent-clui-tools' }));

import { PythonToolInstaller } from '../PythonToolInstaller.js';
import { UV_RUNTIME, MANAGED_PYTHON_TOOLS, type ManagedPythonTool } from '../ManagedToolRegistry.js';
import type { ManagedToolStore } from '../ManagedToolStore.js';

const TOOL: ManagedPythonTool = { projectKey: 'x--y', package: 'visidata', version: '3.5', binary: 'vd', python: '3.12', license: 'GPL-3.0-only' };

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-uv-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

function fakeStore(overrides: Partial<Record<'canInstall' | 'install' | 'cancel', unknown>> = {}) {
  return {
    canInstall: vi.fn(() => true),
    install: vi.fn(async () => '/tools/uv/0.0.0/uv'),
    cancel: vi.fn(() => false),
    ...overrides,
  } as unknown as ManagedToolStore & { install: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn> };
}

/** A spawn stand-in: records the call and lets the test decide how the process ends. */
function fakeSpawn(behaviour: (proc: EventEmitter & { kill: ReturnType<typeof vi.fn> }, env: NodeJS.ProcessEnv) => void) {
  const calls: Array<{ command: string; args: string[]; env: NodeJS.ProcessEnv }> = [];
  const spawn = vi.fn((command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    calls.push({ command, args, env: options.env });
    const proc = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: vi.fn(() => { setImmediate(() => proc.emit('close', null)); return true; }),
    });
    setImmediate(() => behaviour(proc, options.env));
    return proc;
  });
  return { spawn: spawn as unknown as typeof import('child_process').spawn, calls };
}

function createCommand(env: NodeJS.ProcessEnv, name = 'vd') {
  fs.mkdirSync(env.UV_TOOL_BIN_DIR as string, { recursive: true });
  fs.writeFileSync(path.join(env.UV_TOOL_BIN_DIR as string, name), '#!/bin/sh\n', { mode: 0o755 });
}

describe('PythonToolInstaller', () => {
  it('pins the registry: exact versions and safe names only', () => {
    for (const tool of MANAGED_PYTHON_TOOLS) {
      expect(tool.version).toMatch(/^[0-9][0-9A-Za-z.]*$/);
      expect(tool.package).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
      expect(tool.python).toMatch(/^3\.\d+$/);
    }
  });

  it('runs the pinned uv with an exact version and keeps everything inside the tools folder', async () => {
    const store = fakeStore();
    const { spawn, calls } = fakeSpawn((proc, env) => { createCommand(env); proc.emit('close', 0); });
    const installer = new PythonToolInstaller(store, root, { spawn, tools: [TOOL] });
    expect(installer.binDirs()).toEqual([]);

    const logs: string[] = [];
    const command = await installer.install(TOOL, 'p1', (m) => logs.push(m));

    expect(store.install).toHaveBeenCalledWith(UV_RUNTIME, 'p1', expect.any(Function));
    expect(calls).toHaveLength(1);
    expect(calls[0].command).toBe('/tools/uv/0.0.0/uv');
    expect(calls[0].args).toEqual(['tool', 'install', '--python', '3.12', 'visidata==3.5']);
    const env = calls[0].env;
    for (const key of ['UV_TOOL_DIR', 'UV_TOOL_BIN_DIR', 'UV_PYTHON_INSTALL_DIR', 'UV_CACHE_DIR']) {
      expect((env[key] as string).startsWith(path.join(root, '_uv') + path.sep)).toBe(true);
    }
    expect(env.UV_PYTHON_PREFERENCE).toBe('only-managed');
    expect(env.UV_NO_MODIFY_PATH).toBe('1');
    expect(env.UV_NO_CONFIG).toBe('1');
    expect(command).toBe(path.join(root, '_uv', 'bin', 'vd'));
    expect(installer.isInstalled(TOOL)).toBe(true);
    expect(installer.binDirs()).toEqual([path.join(root, '_uv', 'bin')]);
  });

  it('does not leak the app environment (secrets, PATH) to uv', async () => {
    process.env.CLUI_TEST_SECRET = 'sk-should-not-leak';
    try {
      const { spawn, calls } = fakeSpawn((proc, env) => { createCommand(env); proc.emit('close', 0); });
      await new PythonToolInstaller(fakeStore(), root, { spawn, tools: [TOOL] }).install(TOOL, 'p1');
      expect(calls[0].env.CLUI_TEST_SECRET).toBeUndefined();
      expect(calls[0].env.PATH).toBe('/usr/bin:/bin');
      expect(Object.values(calls[0].env).join(' ')).not.toContain('sk-should-not-leak');
    } finally {
      delete process.env.CLUI_TEST_SECRET;
    }
  });

  it('skips uv entirely when the tool is already installed', async () => {
    const store = fakeStore();
    const { spawn, calls } = fakeSpawn((proc) => proc.emit('close', 0));
    const installer = new PythonToolInstaller(store, root, { spawn, tools: [TOOL] });
    createCommand({ UV_TOOL_BIN_DIR: installer.binDir() });
    await installer.install(TOOL, 'p1');
    expect(store.install).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it('fails when uv exits non-zero or the command never appears', async () => {
    const failing = fakeSpawn((proc) => proc.emit('close', 2));
    await expect(new PythonToolInstaller(fakeStore(), root, { spawn: failing.spawn, tools: [TOOL] }).install(TOOL, 'p1')).rejects.toThrow(/could not install visidata \(exit code 2\)/);
    const empty = fakeSpawn((proc) => proc.emit('close', 0));
    await expect(new PythonToolInstaller(fakeStore(), root, { spawn: empty.spawn, tools: [TOOL] }).install(TOOL, 'p2')).rejects.toThrow(/command is missing/);
  });

  it('propagates a failed uv download without running anything', async () => {
    const store = fakeStore({ install: vi.fn(async () => { throw new Error('Tool download failed its checksum — the file was not installed'); }) });
    const { spawn, calls } = fakeSpawn((proc) => proc.emit('close', 0));
    await expect(new PythonToolInstaller(store, root, { spawn, tools: [TOOL] }).install(TOOL, 'p1')).rejects.toThrow(/checksum/);
    expect(calls).toHaveLength(0);
  });

  it('cancels a running install and reports it as canceled', async () => {
    let installer!: PythonToolInstaller;
    const { spawn } = fakeSpawn(() => { expect(installer.cancel('p1')).toBe(true); });
    installer = new PythonToolInstaller(fakeStore(), root, { spawn, tools: [TOOL] });
    await expect(installer.install(TOOL, 'p1')).rejects.toThrow('Tool install canceled');
    expect(installer.isInstalled(TOOL)).toBe(false);
  });

  it('forwards cancel to the uv download when no process is running yet', () => {
    const store = fakeStore({ cancel: vi.fn(() => true) });
    const installer = new PythonToolInstaller(store, root, { tools: [TOOL] });
    expect(installer.cancel('p1')).toBe(true);
    expect(store.cancel).toHaveBeenCalledWith('p1');
  });

  it.each([
    { package: 'visidata; rm -rf ~' },
    { package: '--index-url=https://evil.example/simple' },
    { package: 'git+https://evil.example/x.git' },
    { version: '3.5 --index-url https://evil.example' },
    { version: '>=0' },
    { python: '/usr/bin/python3' },
    { binary: '../../bin/sh' },
  ])('refuses unsafe registry values %j before touching uv', async (override) => {
    const store = fakeStore();
    const { spawn, calls } = fakeSpawn((proc) => proc.emit('close', 0));
    const installer = new PythonToolInstaller(store, root, { spawn, tools: [] });
    await expect(installer.install({ ...TOOL, ...override }, 'p1')).rejects.toThrow(/unsafe/);
    expect(store.install).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it('is unavailable where uv cannot be downloaded', () => {
    const installer = new PythonToolInstaller(fakeStore({ canInstall: vi.fn(() => false) }), root, { tools: [TOOL] });
    expect(installer.canInstall()).toBe(false);
  });
});
