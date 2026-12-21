import { describe, expect, it, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { DockerManager } from './DockerManager.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function fixture() {
  const stream = new PassThrough();
  const container = {
    attach: vi.fn(async () => stream),
    start: vi.fn(async () => {}),
    wait: vi.fn(async () => ({ StatusCode: 0 })),
    remove: vi.fn(async () => {}),
    modem: { demuxStream: vi.fn() },
  };
  const docker = { createContainer: vi.fn(async () => container) };
  const manager = new DockerManager();
  (manager as unknown as { docker: unknown }).docker = docker;
  return { manager, docker, container, stream };
}

describe('Docker run lifecycle', () => {
  it('disposes a container created after cancellation', async () => {
    const { manager, docker, container } = fixture();
    const created = deferred<typeof container>();
    docker.createContainer.mockReturnValue(created.promise);
    const controller = new AbortController();
    const run = manager.runCommand('image', ['tool'], { signal: controller.signal }, () => {});
    controller.abort();
    expect(await run).toMatchObject({ canceled: true, exitCode: -1, outputFiles: [] });
    created.resolve(container);
    await vi.waitFor(() => expect(container.remove).toHaveBeenCalledWith({ force: true }));
    expect(container.start).not.toHaveBeenCalled();
  });
  it('destroys a late attach stream without starting the container', async () => {
    const { manager, container, stream } = fixture();
    const attached = deferred<PassThrough>();
    const entered = deferred<void>();
    container.attach.mockImplementation(() => { entered.resolve(); return attached.promise; });
    const controller = new AbortController();
    const run = manager.runCommand('image', ['tool'], { signal: controller.signal }, () => {});
    await entered.promise;
    controller.abort();
    expect(await run).toMatchObject({ canceled: true, exitCode: -1 });
    expect(container.remove).toHaveBeenCalled();
    attached.resolve(stream);
    await vi.waitFor(() => expect(stream.destroyed).toBe(true));
    expect(container.start).not.toHaveBeenCalled();
  });
  it('removes again when a canceled start completes late', async () => {
    const { manager, container, stream } = fixture();
    const started = deferred<void>();
    const entered = deferred<void>();
    container.start.mockImplementation(() => { entered.resolve(); return started.promise; });
    const run = manager.runCommand('image', ['tool'], {}, () => {});
    await entered.promise;
    await manager.cancelRunning();
    expect(await run).toMatchObject({ canceled: true, exitCode: -1 });
    expect(stream.destroyed).toBe(true);
    expect(container.remove).toHaveBeenCalledTimes(1);
    started.resolve();
    await vi.waitFor(() => expect(container.remove).toHaveBeenCalledTimes(2));
    expect(container.wait).not.toHaveBeenCalled();
  });
  it.each(['create', 'attach', 'start', 'wait'] as const)('times out a hung %s request', async phase => {
    const { manager, docker, container, stream } = fixture();
    if (phase === 'create') docker.createContainer.mockReturnValue(new Promise(() => {}));
    if (phase === 'attach') container.attach.mockReturnValue(new Promise(() => {}));
    if (phase === 'start') container.start.mockReturnValue(new Promise(() => {}));
    if (phase === 'wait') container.wait.mockReturnValue(new Promise(() => {}));
    const result = await manager.runCommand('image', ['tool'], { timeout: 20 }, () => {});
    expect(result).toMatchObject({ exitCode: -1, error: 'The job timed out.', outputFiles: [] });
    expect(result.canceled).toBeUndefined();
    if (phase !== 'create') expect(container.remove).toHaveBeenCalled();
    if (phase === 'start' || phase === 'wait') expect(stream.destroyed).toBe(true);
  });
  it('preserves successful output and default offline container settings', async () => {
    const { manager, docker, container, stream } = fixture();
    const result = await manager.runCommand('image', ['tool', 'arg'], {}, () => {});
    expect(result).toMatchObject({ exitCode: 0, outputFiles: [], stdout: '', stderr: '' });
    expect(docker.createContainer).toHaveBeenCalledWith(expect.objectContaining({
      Cmd: ['tool', 'arg'], HostConfig: expect.objectContaining({ NetworkMode: 'none' }),
    }));
    expect(container.remove).toHaveBeenCalledWith({ force: true });
    expect(stream.destroyed).toBe(true);
  });
});
