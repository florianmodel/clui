import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'child_process';
import type { ResolvedExecution } from '@gui-bridge/shared';
import { SYSTEM_READ_ROOTS, buildSandboxProfile, escapeSandboxString, sandboxAvailable, toolReadRoots } from '../sandbox-profile.js';
import { workflowNeedsNetwork, type Workflow } from '@gui-bridge/shared';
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
    const profile = buildSandboxProfile({ readableDirs: [], writableDirs: ['/x") (allow file-write* (subpath "/'], network: false });
    expect(profile).toContain('\\"');
    expect(profile).not.toContain('(subpath "/x")');
  });

  it('denies network and writes, then allows only the given folders after the deny', () => {
    const profile = buildSandboxProfile({ readableDirs: [], writableDirs: ['/tmp/a', '/tmp/a', '/tmp/b'], network: false });
    expect(profile).toContain('(allow default)');
    expect(profile).toContain('(deny network*)');
    const writeRules = profile.slice(profile.indexOf('(deny file-write*)'));
    expect(writeRules.indexOf('(deny file-write*)')).toBeLessThan(writeRules.indexOf('(subpath'));
    // Each writable folder appears once in the write allowance.
    expect(writeRules.split('\n').find((line) => line.startsWith('(allow file-write* (subpath'))!.match(/\(subpath/g)).toHaveLength(2);
  });

  it('keeps sandboxed commands from driving other apps', () => {
    const profile = buildSandboxProfile({ readableDirs: [], writableDirs: ['/tmp/a'], network: false });
    expect(profile).toContain('(deny appleevent-send)');
    expect(profile).toContain('(deny lsopen)');
    expect(profile).toMatch(/\(deny process-exec[^\n]*"\/usr\/bin\/osascript"[^\n]*"\/usr\/bin\/open"/);
  });

  it('allows no folder writes when none are given', () => {
    const profile = buildSandboxProfile({ readableDirs: [], writableDirs: [], network: false });
    expect(profile.split('\n').some((line) => line.startsWith('(allow file-write* (subpath'))).toBe(false);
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
    const probe = path.join(os.homedir(), `clui-sandbox-probe-${randomUUID()}`);
    const { r } = await run(`echo x > '${probe}'`);
    expect(r.sandboxed).toBe(true);
    expect(r.exitCode).not.toBe(0);
    expect(fs.existsSync(probe)).toBe(false);
  });

  it('blocks writes to the shared temp folder', async () => {
    const probe = path.join(os.tmpdir(), `clui-sandbox-probe-${randomUUID()}`);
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

describe('native runs', () => {
  it('report whether they were sealed (always on macOS when sandbox-exec exists)', async () => {
    const r = await new NativeExecutor().run({ mode: 'shell', shellScript: 'true' } as ResolvedExecution, {}, () => {});
    expect(r.sandboxed).toBe(sandboxAvailable());
  });
});

describe('sandbox read rules', () => {
  const home = os.homedir();
  const profileFor = (readableDirs: string[], network = false) => buildSandboxProfile({ readableDirs, writableDirs: ['/tmp/w'], network });

  it('denies file reads first, then allows only system roots and the given folders', () => {
    const profile = profileFor(['/data/in']);
    const deny = profile.indexOf('(deny file-read*)');
    const allow = profile.indexOf('(allow file-read* (literal "/")');
    expect(deny).toBeGreaterThan(-1);
    expect(allow).toBeGreaterThan(deny);
    const readLine = profile.split('\n').find((line) => line.startsWith('(allow file-read* (literal "/")'))!;
    for (const root of SYSTEM_READ_ROOTS) expect(readLine).toContain(`(subpath "${root}")`);
    expect(readLine).toContain('(subpath "/data/in")');
    // The home folder is never a readable root on its own.
    expect(readLine).not.toContain(`(subpath "${home}")`);
    expect(readLine).not.toMatch(/\(subpath "\/Users"\)/);
  });

  it('keeps the network denied unless the job is allowed to use it', () => {
    expect(profileFor([])).toContain('(deny network*)');
    const online = profileFor([], true);
    expect(online).not.toContain('(deny network*)');
    // Even an online job may not talk to other programs' local sockets.
    expect(online).toContain('(deny network-outbound (remote unix-socket))');
  });

  it('escapes hostile readable paths', () => {
    const profile = profileFor(['/x") (allow file-read* (subpath "/']);
    expect(profile).not.toContain('(subpath "/x")');
    expect(profile).toContain('(subpath "/x\\") (allow file-read* (subpath \\"")');
  });

  it('opens tool folders on PATH and their code folders, never the home folder or a whole prefix', () => {
    const roots = toolReadRoots([
      home,
      path.dirname(home),
      path.join(home, 'bin'),
      path.join(home, '.cargo', 'bin'),
      path.join(home, '.nvm', 'versions', 'node', 'v22.0.0', 'bin'),
      '/usr/bin',
      '/opt/homebrew/bin',
      'relative/bin',
      '',
    ], home);
    const realHome = fs.realpathSync(home);
    expect(roots).not.toContain(realHome);
    expect(roots).not.toContain(path.dirname(realHome));
    expect(roots).toContain(path.join(realHome, 'bin'));
    // ~/bin's parent is the home folder: only ~/bin itself.
    expect(roots).not.toContain(path.join(realHome, 'lib'));
    expect(roots).toContain(path.join(realHome, '.cargo', 'bin'));
    expect(roots).toContain(path.join(realHome, '.cargo', 'lib'));
    expect(roots).not.toContain(path.join(realHome, '.cargo'));
    expect(roots).toContain(path.join(realHome, '.nvm', 'versions', 'node', 'v22.0.0', 'lib'));
    // System folders are already covered; relative and empty entries are ignored.
    expect(roots.some((root) => root.startsWith('/usr') || root.startsWith('/opt'))).toBe(false);
    expect(roots.some((root) => !path.isAbsolute(root))).toBe(false);
  });
});

describe('sandbox read rules: other apps\' data in the home folder', () => {
  it('does not open ~/.local/share for tools on ~/.local/bin, but keeps it for prefixes outside home', () => {
    const home = fs.realpathSync(os.homedir());
    const roots = toolReadRoots([path.join(home, '.local', 'bin')], home);
    expect(roots).toContain(path.join(home, '.local', 'bin'));
    expect(roots).toContain(path.join(home, '.local', 'lib'));
    expect(roots).not.toContain(path.join(home, '.local', 'share'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-prefix-'));
    try {
      const real = fs.realpathSync(outside);
      expect(toolReadRoots([path.join(real, 'bin')], home)).toContain(path.join(real, 'share'));
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('workflowNeedsNetwork', () => {
  const job = (execute: Partial<Workflow['execute']>, steps: Workflow['steps'] = []): Workflow => ({
    id: 'j', name: 'J', description: '', steps, execute: { executable: 'tool', outputDir: '/output', ...execute },
  });
  const urlStep = { id: 'url', label: 'Link', type: 'text_input', required: true, placeholder: 'https://example.com/video' } as Workflow['steps'][number];

  it('follows an explicit setting', () => {
    expect(workflowNeedsNetwork(job({ network: true }))).toBe(true);
    expect(workflowNeedsNetwork(job({ network: false }, [urlStep]))).toBe(false);
  });

  it('treats older jobs that ask for a web address as needing the internet', () => {
    expect(workflowNeedsNetwork(job({}, [urlStep]))).toBe(true);
    expect(workflowNeedsNetwork(job({}, [{ ...urlStep, placeholder: undefined, validation: { pattern: '^https?://' } }]))).toBe(true);
  });

  it('keeps local-file jobs offline', () => {
    expect(workflowNeedsNetwork(job({}))).toBe(false);
    expect(workflowNeedsNetwork(job({}, [{ id: 'f', label: 'File', type: 'file_input', required: true, placeholder: 'https://x' } as Workflow['steps'][number]]))).toBe(false);
    expect(workflowNeedsNetwork(job({}, [{ ...urlStep, placeholder: 'My report' }]))).toBe(false);
  });
});

describe.skipIf(process.platform !== 'darwin' || !sandboxAvailable())('sealed real runs (macOS)', () => {
  const run = (execution: ResolvedExecution, opts: Parameters<NativeExecutor['run']>[1] = {}) => {
    const logs: string[] = [];
    return new NativeExecutor().run(execution, { timeoutMs: 20_000, ...opts }, (_s, l) => logs.push(l)).then((r) => ({ r, logs }));
  };
  const shell = (shellScript: string) => ({ mode: 'shell', shellScript, inputBindings: [], preview: '' }) as ResolvedExecution;

  it('cannot read files outside the chosen inputs', async () => {
    const secretDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-secret-'));
    try {
      fs.writeFileSync(path.join(secretDir, 'secret.txt'), 'top secret');
      const { r } = await run(shell(`cat '${path.join(secretDir, 'secret.txt')}'`));
      expect(r.sandboxed).toBe(true);
      expect(r.exitCode).not.toBe(0);
      expect(r.stdout).not.toContain('top secret');
    } finally {
      fs.rmSync(secretDir, { recursive: true, force: true });
    }
  });

  it('can read a chosen file input (through its private copy) and write the result', async () => {
    const inDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-in-'));
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-out-'));
    try {
      fs.writeFileSync(path.join(inDir, 'a.txt'), 'hello input');
      const execution: ResolvedExecution = {
        mode: 'argv', executable: '/bin/cp', args: ['/input/file/a.txt', '/output/copy.txt'], preview: '',
        inputBindings: [{ stepId: 'file', type: 'file_input', sourcePaths: [path.join(inDir, 'a.txt')], containerDir: '/input/file', containerValue: '/input/file/a.txt', multiple: false }],
      } as ResolvedExecution;
      const { r } = await run(execution, { inputBindings: execution.inputBindings, outputDir: out });
      expect(r.exitCode).toBe(0);
      expect(fs.readFileSync(path.join(out, 'copy.txt'), 'utf8')).toBe('hello input');
    } finally {
      fs.rmSync(inDir, { recursive: true, force: true });
      fs.rmSync(out, { recursive: true, force: true });
    }
  });

  it('can read a chosen folder input in place, but not write into it', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-folder-'));
    try {
      fs.writeFileSync(path.join(folder, 'note.txt'), 'folder content');
      const execution = {
        mode: 'shell', shellScript: `cat /input/dir/note.txt && ! touch /input/dir/new.txt`, preview: '',
        inputBindings: [{ stepId: 'dir', type: 'directory_input', sourcePaths: [folder], containerDir: '/input/dir', containerValue: '/input/dir', multiple: false }],
      } as ResolvedExecution;
      const { r } = await run(execution, { inputBindings: execution.inputBindings });
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toContain('folder content');
      expect(fs.existsSync(path.join(folder, 'new.txt'))).toBe(false);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('runs with a private home and temp folder', async () => {
    const { r } = await run(shell('echo "$HOME|$TMPDIR" && touch "$HOME/cache/x" "$TMPDIR/y"'));
    expect(r.exitCode).toBe(0);
    const [runHome, runTmp] = r.stdout.trim().split('|');
    expect(runHome).not.toBe(os.homedir());
    expect(runHome).toContain('clui-run-');
    expect(runTmp.startsWith(runHome)).toBe(true);
    expect(fs.existsSync(runHome)).toBe(false);
  });

  it('lets a job reach the network only when allowed', async () => {
    const server = await import('net').then((n) => new Promise<import('net').Server>((res) => {
      const s = n.createServer().listen(0, '127.0.0.1', () => res(s));
    }));
    try {
      const port = (server.address() as import('net').AddressInfo).port;
      const probe = shell(`/usr/bin/nc -z -w 3 127.0.0.1 ${port}`);
      expect((await run(probe)).r.exitCode).not.toBe(0);
      const allowed = await run(probe, { allowNetwork: true });
      expect(allowed.r.exitCode).toBe(0);
      expect(allowed.logs.join('\n')).toMatch(/internet allowed/);
    } finally {
      server.close();
    }
  });

  it('cannot stop programs outside the run, but can stop its own', async () => {
    const outside = spawn('/bin/sleep', ['20']);
    try {
      const { r } = await run(shell(`/bin/kill ${outside.pid}`));
      expect(r.exitCode).not.toBe(0);
      expect(outside.exitCode ?? outside.signalCode).toBeNull();
      expect((await run(shell('sleep 20 & kill $!'))).r.exitCode).toBe(0);
    } finally {
      outside.kill();
    }
  });

  it('cannot reach the clipboard', () => {
    // Checked by rule only: a real probe would read what the person copied.
    const profile = buildSandboxProfile({ readableDirs: [], writableDirs: [], network: false });
    expect(profile).toContain('(deny mach-lookup (global-name "com.apple.pasteboard.1"))');
  });

  it('keeps an online job away from local sockets it did not make', async () => {
    const dir = fs.mkdtempSync('/tmp/clui-sock-');
    const socket = path.join(dir, 's');
    let connections = 0;
    const server = await import('net').then((n) => new Promise<import('net').Server>((res) => {
      const s = n.createServer((c) => { connections += 1; c.end(); }).listen(socket, () => res(s));
    }));
    try {
      await run(shell(`/usr/bin/nc -w 2 -U '${socket}' < /dev/null`), { allowNetwork: true });
      expect(connections).toBe(0);
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
