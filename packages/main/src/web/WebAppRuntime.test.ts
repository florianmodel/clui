import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawn, type ChildProcess } from 'child_process';
import { WebAppRuntime } from './WebAppRuntime.js';

vi.mock('child_process', () => ({ spawn: vi.fn() }));
vi.mock('net', () => ({
  createServer: () => ({
    once: vi.fn(),
    listen: (_port: number, _host: string, callback: () => void) => queueMicrotask(callback),
    address: () => ({ port: 43210 }),
    close: (callback: () => void) => callback(),
  }),
}));
vi.mock('../runtime/SystemPath.js', () => ({
  executableEnvironment: (env: unknown) => env,
  resolveExecutable: () => 'npm',
}));

const definition = { packageManager: 'npm', startScript: 'dev' } as const;

describe('WebAppRuntime', () => {
  const runtime = new WebAppRuntime();

  afterEach(() => {
    runtime.stopAll();
    vi.resetAllMocks();
    vi.unstubAllGlobals();
  });

  function mockChild() {
    const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
    vi.mocked(spawn).mockReturnValue(child as unknown as ChildProcess);
    return child;
  }

  it('shares startup between callers and probes loopback without following redirects', async () => {
    const child = mockChild();
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 302 }));
    vi.stubGlobal('fetch', fetch);

    const [first, second] = await Promise.all([
      runtime.launch('example', '/app', definition),
      runtime.launch('example', '/app', definition),
    ]);

    expect(first).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(second).toBe(first);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(first, expect.objectContaining({ redirect: 'manual' }));
    expect(runtime.ownsUrl('example', first)).toBe(true);
    expect(runtime.ownsUrl('different', first)).toBe(false);
    expect(runtime.ownsUrl('example', first + '/other')).toBe(false);
    runtime.stop('example');
    expect(runtime.ownsUrl('example', first)).toBe(false);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('binds a standalone app to its reserved loopback port', async () => {
    mockChild();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 200 })));
    await runtime.launch('example', '/app', { ...definition, framework: 'astro' });
    expect(vi.mocked(spawn).mock.calls[0][1]).toEqual(['run', 'dev', '--', '--host', '127.0.0.1', '--port', '43210']);
  });

  it('reports spawn errors immediately and permits restarting', async () => {
    const child = mockChild();
    const fetch = vi.fn().mockImplementationOnce((_url, { signal }) => {
      queueMicrotask(() => child.emit('error', new Error('npm unavailable')));
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }).mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetch);

    await expect(runtime.launch('example', '/app', definition)).rejects.toThrow('npm unavailable');
    await expect(runtime.launch('example', '/app', definition)).resolves.toMatch(/^http:\/\/127\.0\.0\.1:/);
    expect(spawn).toHaveBeenCalledTimes(2);
  });
});
