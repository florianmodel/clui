import { afterEach, describe, expect, it, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { DockerManager } from './DockerManager.js';

afterEach(() => vi.restoreAllMocks());

function fixture() {
  const image = { inspect: vi.fn(async () => ({})), remove: vi.fn(async () => ({})), tag: vi.fn(async () => ({})) };
  const stream = new PassThrough();
  const docker = {
    getImage: vi.fn(() => image),
    buildImage: vi.fn((_context: unknown, _options: unknown, cb: (error: Error | null, stream?: PassThrough) => void) => cb(null, stream)),
    modem: { followProgress: vi.fn((_stream: PassThrough, done: (error?: Error) => void) => done()) },
  };
  const manager = new DockerManager();
  (manager as unknown as { docker: unknown }).docker = docker;
  return { manager, docker, image, stream };
}
describe('Docker image lifecycle', () => {
  it('cancels inspection even if the daemon never responds', async () => {
    const { manager, image } = fixture();
    image.inspect.mockReturnValue(new Promise(() => {}));
    const controller = new AbortController();
    const result = manager.imageExists('image', controller.signal);
    controller.abort();
    await expect(result).rejects.toThrow();
  });
  it('returns false for an inspection deadline', async () => {
    const { manager, image } = fixture();
    image.inspect.mockReturnValue(new Promise(() => {}));
    const timeout = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
    const result = manager.imageExists('image');
    timeout.abort();
    await expect(result).resolves.toBe(false);
  });
  it('destroys a build stream delivered after cancellation', async () => {
    const { manager, docker, stream } = fixture();
    let callback!: (error: Error | null, stream?: PassThrough) => void;
    docker.buildImage.mockImplementation((_context, _options, cb) => { callback = cb; });
    const controller = new AbortController();
    const result = manager.buildImage('image', '/repo/Dockerfile', '/repo', () => {}, controller.signal);
    controller.abort();
    await expect(result).rejects.toThrow();
    callback(null, stream);
    await vi.waitFor(() => expect(stream.destroyed).toBe(true));
  });
  it('cancels while waiting for build progress and closes the stream', async () => {
    const { manager, docker, stream } = fixture();
    docker.modem.followProgress.mockImplementation(() => {});
    const controller = new AbortController();
    const result = manager.buildImage('image', '/repo/Dockerfile', '/repo', () => {}, controller.signal);
    await vi.waitFor(() => expect(docker.modem.followProgress).toHaveBeenCalled());
    controller.abort();
    await expect(result).rejects.toThrow();
    expect(stream.destroyed).toBe(true);
  });
  it('times out a missing build callback and a missing progress completion', async () => {
    for (const phase of ['callback', 'progress']) {
      const { manager, docker, stream } = fixture();
      const timeout = new AbortController();
      vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
      if (phase === 'callback') docker.buildImage.mockImplementation(() => {});
      else docker.modem.followProgress.mockImplementation(() => {});
      const result = manager.buildImage('image', '/repo/Dockerfile', '/repo', () => {});
      if (phase === 'progress') await vi.waitFor(() => expect(docker.modem.followProgress).toHaveBeenCalled());
      timeout.abort();
      await expect(result).resolves.toEqual({ ok: false, error: 'The image build timed out.' });
      if (phase === 'progress') expect(stream.destroyed).toBe(true);
      vi.restoreAllMocks();
    }
  });
  it('finishes a successful build and closes its stream', async () => {
    const { manager, stream } = fixture();
    await expect(manager.buildImage('image', '/repo/Dockerfile', '/repo', () => {})).resolves.toEqual({ ok: true });
    expect(stream.destroyed).toBe(true);
  });
});
