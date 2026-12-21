import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('child_process', async (importOriginal) => ({ ...await importOriginal<typeof import('child_process')>(), spawn }));

import { ImageBuilder } from '../ImageBuilder.js';

afterEach(() => vi.unstubAllEnvs());

describe('docker build environment', () => {
  it('finds docker and its credential helpers with the short PATH of a Finder launch', async () => {
    vi.stubEnv('PATH', '/usr/bin:/bin:/usr/sbin:/sbin');
    vi.stubEnv('DOCKER_HOST', 'unix:///tmp/docker.sock');
    spawn.mockImplementation(() => {
      const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn() });
      setImmediate(() => proc.emit('close', 0));
      return proc;
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-builder-path-'));
    try {
      await new ImageBuilder().buildForProject('owner--tool', dir,
        { language: 'unknown', framework: 'unknown', keyFiles: [], entrypointConfidence: 0 }, () => {});
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const env = spawn.mock.calls[0][2].env as NodeJS.ProcessEnv;
    expect(env.PATH?.split(path.delimiter)).toContain('/usr/local/bin');
    expect(env.DOCKER_HOST).toBe('unix:///tmp/docker.sock');
  });
});
