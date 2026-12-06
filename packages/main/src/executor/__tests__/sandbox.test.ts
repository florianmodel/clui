import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import type { ResolvedExecution } from '@gui-bridge/shared';
import { buildSandboxProfile, escapeSandboxString, sandboxAvailable } from '../sandbox-profile.js';
import { NativeExecutor } from '../NativeExecutor.js';

describe('sandbox profile', () => {
  it('escapes quotes and backslashes', () => {
    expect(escapeSandboxString('/a"b\\c')).toBe('/a\\"b\\\\c');
  });

  it('rejects control characters', () => {
    expect(() => escapeSandboxString('/a\nb')).toThrow();
    expect(() => escapeSandboxString('/a\0b')).toThrow();
  });

  it('cannot be broken out of by a hostile path', () => {
    const profile = buildSandboxProfile(['/x") (allow file-write* (subpath "/']);
    expect(profile).toContain('\\"');
    expect(profile).not.toContain('(subpath "/x")');
  });

  it('denies network and writes, then allows only the given folders after the deny', () => {
    const profile = buildSandboxProfile(['/tmp/a', '/tmp/a', '/tmp/b']);
    expect(profile).toContain('(allow default)');
    expect(profile).toContain('(deny network*)');
    expect(profile.indexOf('(deny file-write*)')).toBeLessThan(profile.indexOf('(subpath'));
    expect(profile.match(/\(subpath/g)).toHaveLength(2);
  });

  it('keeps sandboxed commands from driving other apps', () => {
    const profile = buildSandboxProfile(['/tmp/a']);
    expect(profile).toContain('(deny appleevent-send)');
    expect(profile).toContain('(deny lsopen)');
    expect(profile).toMatch(/\(deny process-exec[^\n]*"\/usr\/bin\/osascript"[^\n]*"\/usr\/bin\/open"/);
  });

  it('allows no folder writes when none are given', () => {
    expect(buildSandboxProfile([])).not.toContain('(subpath');
  });
});

describe.skipIf(process.platform !== 'darwin' || !sandboxAvailable())('sandboxed execution (macOS)', () => {
  const run = (script: string, outputDir?: string) => {
    const logs: string[] = [];
    const execution: ResolvedExecution = { mode: 'shell', shellScript: script } as ResolvedExecution;
    return new NativeExecutor()
      .run(execution, { outputDir, sandbox: { writableDirs: [] }, timeoutMs: 20_000 }, (_s, l) => logs.push(l))
      .then((r) => ({ r, logs }));
  };

  it('blocks writes outside allowed folders', async () => {
    const probe = path.join(os.homedir(), 'clui-sandbox-probe');
    fs.rmSync(probe, { force: true });
    const { r } = await run(`echo x > '${probe}'`);
    expect(r.sandboxed).toBe(true);
    expect(r.exitCode).not.toBe(0);
    expect(fs.existsSync(probe)).toBe(false);
  });

  it('blocks writes to the shared temp folder', async () => {
    const probe = path.join(os.tmpdir(), `clui-sandbox-probe-${process.pid}`);
    fs.rmSync(probe, { force: true });
    const { r } = await run(`echo x > '${probe}'`);
    expect(r.exitCode).not.toBe(0);
    expect(fs.existsSync(probe)).toBe(false);
  });

  it('cannot start the Apple Events scripting tool', async () => {
    const { r } = await run('/usr/bin/osascript -e 1');
    expect(r.exitCode).not.toBe(0);
  });

  it('allows writing into the output folder', async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-sbx-out-'));
    try {
      const { r } = await run('echo hello > /output/result.txt', out);
      expect(r.exitCode).toBe(0);
      expect(fs.readFileSync(path.join(out, 'result.txt'), 'utf8')).toBe('hello\n');
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });

  it('blocks network access', async () => {
    const plain = spawnSync('/usr/bin/nc', ['-z', '-w', '3', '127.0.0.1', '9'], { timeout: 8000 });
    expect(plain.status).not.toBeNull();
    const server = await import('net').then((n) => new Promise<import('net').Server>((res) => {
      const s = n.createServer().listen(0, '127.0.0.1', () => res(s));
    }));
    try {
      const port = (server.address() as import('net').AddressInfo).port;
      const open = spawnSync('/usr/bin/nc', ['-z', '-w', '3', '127.0.0.1', String(port)], { timeout: 8000 });
      expect(open.status).toBe(0);
      const { r } = await run(`/usr/bin/nc -z -w 3 127.0.0.1 ${port}`);
      expect(r.exitCode).not.toBe(0);
    } finally {
      server.close();
    }
  });
});

describe('without sandbox option', () => {
  it('leaves sandboxed undefined', async () => {
    const r = await new NativeExecutor().run({ mode: 'shell', shellScript: 'true' } as ResolvedExecution, {}, () => {});
    expect(r.sandboxed).toBeUndefined();
  });
});
