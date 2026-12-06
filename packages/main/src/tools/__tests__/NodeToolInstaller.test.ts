import { createHash } from 'crypto';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { gzipSync } from 'zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../paths.js', () => ({ getToolsDir: () => '/nonexistent-clui-tools' }));

import { NodeToolInstaller } from '../NodeToolInstaller.js';
import { MANAGED_NODE_TOOLS, NODE_RUNTIME, type ManagedNodeTool, type ManagedRuntime } from '../ManagedToolRegistry.js';
import { assertSafeRelativePath, extractTarFiles } from '../ToolArchive.js';

// ── Fixtures ────────────────────────────────────────────────────────────────

const TOOL: ManagedNodeTool = { projectKey: 'x--y', package: 'svgo', version: '4.1.0', binary: 'svgo', license: 'MIT' };
const ROOT = 'node-v1.2.3-darwin-arm64';

function machO(cpu = 0x0100000c): Buffer {
  const out = Buffer.alloc(128);
  out.writeUInt32LE(0xfeedfacf, 0);
  out.writeUInt32LE(cpu, 4);
  return out;
}

type TarEntry = { name: string; data?: Buffer; type?: string; link?: string };

function tarGz(entries: TarEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const body = entry.data ?? Buffer.alloc(0);
    if (Buffer.byteLength(entry.name) > 100) {
      // GNU long name entry first.
      const longName = Buffer.from(`${entry.name}\0`);
      const header = Buffer.alloc(512);
      header.write('././@LongLink', 0, 100, 'utf8');
      header.write(longName.length.toString(8).padStart(11, '0'), 124, 11, 'ascii');
      header.write('L', 156, 1, 'ascii');
      blocks.push(header, longName, Buffer.alloc((512 - (longName.length % 512)) % 512));
    }
    const header = Buffer.alloc(512);
    header.write(entry.name.slice(0, 100), 0, 100, 'utf8');
    header.write(body.length.toString(8).padStart(11, '0'), 124, 11, 'ascii');
    header.write(entry.type ?? '0', 156, 1, 'ascii');
    if (entry.link) header.write(entry.link, 157, 100, 'utf8');
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

function runtimeArchive(extra: TarEntry[] = []): Buffer {
  return tarGz([
    { name: `${ROOT}/bin/node`, data: machO() },
    { name: `${ROOT}/bin/npm`, type: '2', link: '../lib/node_modules/npm/bin/npm-cli.js' },
    { name: `${ROOT}/include/node/node.h`, data: Buffer.from('// header') },
    { name: `${ROOT}/lib/node_modules/npm/bin/npm-cli.js`, data: Buffer.from('// npm') },
    { name: `${ROOT}/lib/node_modules/npm/package.json`, data: Buffer.from('{}') },
    ...extra,
  ]);
}

function runtimeFor(archive: Buffer, overrides: Partial<ManagedRuntime['assets']['darwin-arm64']> = {}): ManagedRuntime {
  return {
    name: 'node',
    version: '1.2.3',
    license: 'MIT',
    assets: {
      'darwin-arm64': {
        url: 'https://nodejs.org/dist/v1.2.3/node-v1.2.3-darwin-arm64.tar.gz',
        size: archive.length,
        sha256: createHash('sha256').update(archive).digest('hex'),
        format: 'tar.gz',
        root: ROOT,
        ...overrides,
      },
    },
  };
}

function fetcherFor(body: Buffer) {
  return vi.fn(async () => new Response(new Uint8Array(body), { status: 200, headers: { 'content-length': String(body.length) } })) as unknown as typeof fetch;
}

/** A spawn stand-in: records the call and lets the test decide how the process ends. */
function fakeSpawn(behaviour: (proc: EventEmitter & { kill: ReturnType<typeof vi.fn> }, env: NodeJS.ProcessEnv, args: string[]) => void) {
  const calls: Array<{ command: string; args: string[]; env: NodeJS.ProcessEnv; cwd?: string }> = [];
  const spawn = vi.fn((command: string, args: string[], options: { env: NodeJS.ProcessEnv; cwd?: string }) => {
    calls.push({ command, args, env: options.env, cwd: options.cwd });
    const proc = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: vi.fn(() => { setImmediate(() => proc.emit('close', null)); return true; }),
    });
    setImmediate(() => behaviour(proc, options.env, args));
    return proc;
  });
  return { spawn: spawn as unknown as typeof import('child_process').spawn, calls };
}

/** What `npm install --global --prefix P svgo@x` leaves behind. */
function fakeNpmInstall(env: NodeJS.ProcessEnv, options: { linkTarget?: string } = {}) {
  const prefix = env.npm_config_prefix as string;
  const pkg = path.join(prefix, 'lib', 'node_modules', 'svgo');
  fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'bin', 'svgo.js'), '#!/usr/bin/env node\n');
  fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true });
  fs.symlinkSync(options.linkTarget ?? '../lib/node_modules/svgo/bin/svgo.js', path.join(prefix, 'bin', 'svgo'));
}

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-node-')); });
afterEach(() => {
  delete process.env.CLUI_TEST_SECRET;
  fs.rmSync(root, { recursive: true, force: true });
});

function installer(options: { archive?: Buffer; runtime?: ManagedRuntime; spawn?: typeof import('child_process').spawn; fetcher?: typeof fetch } = {}) {
  const archive = options.archive ?? runtimeArchive();
  return new NodeToolInstaller(root, {
    target: 'darwin-arm64',
    runtime: options.runtime ?? runtimeFor(archive),
    fetcher: options.fetcher ?? fetcherFor(archive),
    spawn: options.spawn,
    tools: [TOOL],
  });
}

// ── Registry pins ───────────────────────────────────────────────────────────

describe('Node registry pins', () => {
  it('pins the runtime to exact nodejs.org downloads with full checksums', () => {
    expect(NODE_RUNTIME.version).toMatch(/^\d+\.\d+\.\d+$/);
    for (const [target, asset] of Object.entries(NODE_RUNTIME.assets)) {
      expect(asset.url).toBe(`https://nodejs.org/dist/v${NODE_RUNTIME.version}/${asset.root}.tar.gz`);
      expect(asset.root).toBe(`node-v${NODE_RUNTIME.version}-${target}`);
      expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(asset.size).toBeGreaterThan(10_000_000);
      expect(asset.format).toBe('tar.gz');
    }
    expect(Object.keys(NODE_RUNTIME.assets).sort()).toEqual(['darwin-arm64', 'darwin-x64', 'linux-x64']);
  });

  it('pins Node tools to exact versions and safe names', () => {
    for (const tool of MANAGED_NODE_TOOLS) {
      expect(tool.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(tool.package).toMatch(/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/);
      expect(tool.binary).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
    }
  });
});

// ── Archive selection ───────────────────────────────────────────────────────

describe('extractTarFiles', () => {
  const select = (name: string) => (name.startsWith('r/') ? name.slice(2) : null);

  it('returns only selected regular files, never links or directories', () => {
    const files = extractTarFiles(tarGz([
      { name: 'r/a.js', data: Buffer.from('a') },
      { name: 'r/dir/', type: '5' },
      { name: 'r/link', type: '2', link: '/etc/passwd' },
      { name: 'r/hard', type: '1', link: 'r/a.js' },
      { name: 'other/b.js', data: Buffer.from('b') },
    ]), { select, maxEntries: 100, maxFiles: 100 });
    expect(files.map((f) => f.path)).toEqual(['a.js']);
  });

  it.each([
    'r/../../etc/passwd',
    'r/a/../../x',
    'r//double',
    'r/./x',
    'r//etc/x',
  ])('rejects the unsafe archive path %s', (name) => {
    expect(() => extractTarFiles(tarGz([{ name, data: Buffer.from('x') }]), { select, maxEntries: 100, maxFiles: 100 })).toThrow(/unsafe file path/);
  });

  it('rejects an unsafe path hidden in a GNU long name', () => {
    const name = `r/${'a/'.repeat(60)}../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../../tmp/x`;
    expect(() => extractTarFiles(tarGz([{ name, data: Buffer.from('x') }]), { select, maxEntries: 100, maxFiles: 100 })).toThrow(/unsafe file path/);
  });

  it('rejects duplicates and enforces entry and file limits', () => {
    expect(() => extractTarFiles(tarGz([{ name: 'r/a' }, { name: 'r/a' }]), { select, maxEntries: 100, maxFiles: 100 })).toThrow(/same file twice/);
    expect(() => extractTarFiles(tarGz([{ name: 'r/a' }, { name: 'r/b' }]), { select, maxEntries: 1, maxFiles: 100 })).toThrow(/too many entries/);
    expect(() => extractTarFiles(tarGz([{ name: 'r/a' }, { name: 'r/b' }]), { select, maxEntries: 100, maxFiles: 1 })).toThrow(/too many files/);
  });

  it('accepts plain relative paths only', () => {
    expect(assertSafeRelativePath('lib/node_modules/npm/bin/npm-cli.js')).toBe('lib/node_modules/npm/bin/npm-cli.js');
    for (const bad of ['', '/abs', 'a/../b', '..', 'a\\b', 'a\nb', 'a\0b']) {
      expect(() => assertSafeRelativePath(bad)).toThrow();
    }
  });
});

// ── Runtime install ─────────────────────────────────────────────────────────

describe('NodeToolInstaller runtime', () => {
  it('writes only node and npm, verified, into runtime/<version>', async () => {
    const node = await installer().installRuntime('p1');
    expect(node).toBe(path.join(root, '_node', 'runtime', '1.2.3', 'bin', 'node'));
    expect(fs.statSync(node).mode & 0o777).toBe(0o755);
    const runtimeDir = path.join(root, '_node', 'runtime', '1.2.3');
    expect(fs.existsSync(path.join(runtimeDir, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'))).toBe(true);
    expect(fs.statSync(path.join(runtimeDir, 'lib', 'node_modules', 'npm', 'package.json')).mode & 0o111).toBe(0);
    // Headers, symlinks and anything outside the selection are not written.
    expect(fs.existsSync(path.join(runtimeDir, 'include'))).toBe(false);
    expect(fs.existsSync(path.join(runtimeDir, 'bin', 'npm'))).toBe(false);
    expect(fs.readdirSync(path.join(root, '_node', 'runtime'))).toEqual(['1.2.3']);
  });

  it('installs nothing when the checksum does not match', async () => {
    const archive = runtimeArchive();
    const runtime = runtimeFor(archive, { sha256: 'f'.repeat(64) });
    await expect(installer({ archive, runtime }).installRuntime('p1')).rejects.toThrow(/checksum/);
    expect(fs.existsSync(path.join(root, '_node', 'runtime', '1.2.3'))).toBe(false);
  });

  it('refuses downloads from anywhere but the allowed hosts', async () => {
    const archive = runtimeArchive();
    const runtime = runtimeFor(archive, { url: 'https://evil.example/node.tar.gz' });
    await expect(installer({ archive, runtime }).installRuntime('p1')).rejects.toThrow(/allowed download hosts/);
  });

  it('rejects a path-traversal entry inside the npm folder and leaves no partial runtime', async () => {
    const archive = runtimeArchive([{ name: `${ROOT}/lib/node_modules/npm/../../../../../escape.txt`, data: Buffer.from('x') }]);
    await expect(installer({ archive }).installRuntime('p1')).rejects.toThrow(/unsafe file path/);
    expect(fs.existsSync(path.join(root, 'escape.txt'))).toBe(false);
    expect(fs.existsSync(path.join(root, '_node', 'runtime', '1.2.3'))).toBe(false);
    const runtimeParent = path.join(root, '_node', 'runtime');
    expect(fs.existsSync(runtimeParent) ? fs.readdirSync(runtimeParent) : []).toEqual([]);
  });

  it('rejects a node binary built for another platform', async () => {
    const archive = tarGz([
      { name: `${ROOT}/bin/node`, data: machO(0x01000007) },
      { name: `${ROOT}/lib/node_modules/npm/bin/npm-cli.js`, data: Buffer.from('// npm') },
    ]);
    await expect(installer({ archive }).installRuntime('p1')).rejects.toThrow(/different Mac processor/);
  });

  it('rejects an archive without npm', async () => {
    const archive = tarGz([{ name: `${ROOT}/bin/node`, data: machO() }]);
    await expect(installer({ archive }).installRuntime('p1')).rejects.toThrow(/does not contain npm/);
  });

  it('is not offered where no runtime build exists', () => {
    expect(new NodeToolInstaller(root, { target: null }).canInstall()).toBe(false);
    expect(new NodeToolInstaller(root, { target: 'darwin-arm64' }).canInstall()).toBe(true);
  });
});

// ── Package install ─────────────────────────────────────────────────────────

describe('NodeToolInstaller packages', () => {
  it('runs npm with the pinned node, an exact version, scripts off, and an isolated allowlisted environment', async () => {
    process.env.CLUI_TEST_SECRET = 'do-not-leak';
    const { spawn, calls } = fakeSpawn((proc, env) => { fakeNpmInstall(env); proc.emit('close', 0); });
    const nodeTools = installer({ spawn });
    expect(nodeTools.binDirs()).toEqual([]);

    const launcher = await nodeTools.install(TOOL, 'p1');
    const home = path.join(root, '_node');
    expect(launcher).toBe(path.join(home, 'bin', 'svgo'));
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call.command).toBe(path.join(home, 'runtime', '1.2.3', 'bin', 'node'));
    expect(call.args[0]).toBe(path.join(home, 'runtime', '1.2.3', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
    expect(call.args).toEqual(expect.arrayContaining(['install', '--global', '--ignore-scripts', 'svgo@4.1.0']));
    expect(call.args[call.args.indexOf('--prefix') + 1]).toBe(path.join(home, 'prefix'));
    expect(call.args[call.args.indexOf('--registry') + 1]).toBe('https://registry.npmjs.org/');

    // Everything npm writes stays under <tools>/_node.
    for (const key of ['HOME', 'TMPDIR', 'npm_config_cache', 'npm_config_prefix', 'npm_config_logs_dir', 'npm_config_userconfig', 'npm_config_globalconfig']) {
      expect(String(call.env[key]).startsWith(home + path.sep)).toBe(true);
    }
    expect(call.env.npm_config_ignore_scripts).toBe('true');
    expect(call.env.CLUI_TEST_SECRET).toBeUndefined();
    expect(call.env.NODE_OPTIONS).toBeUndefined();
    expect(Object.keys(call.env).every((key) => /^(PATH|HOME|TMPDIR|LANG|LC_ALL|npm_config_[a-z_]+|https?_proxy|no_proxy|HTTPS?_PROXY|NO_PROXY|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS)$/.test(key))).toBe(true);
    expect(call.env.PATH).toBe(`${path.join(home, 'runtime', '1.2.3', 'bin')}:/usr/bin:/bin`);
    expect(call.cwd).toBe(home);

    // The launcher starts the package script with the pinned node by absolute path.
    const body = fs.readFileSync(launcher, 'utf8');
    expect(body).toContain(`exec '${path.join(home, 'runtime', '1.2.3', 'bin', 'node')}'`);
    expect(body).toContain(fs.realpathSync(path.join(home, 'prefix', 'lib', 'node_modules', 'svgo', 'bin', 'svgo.js')));
    expect(fs.statSync(launcher).mode & 0o111).not.toBe(0);
    // Node itself is never put on PATH, only CLUI's launchers.
    expect(nodeTools.binDirs()).toEqual([path.join(home, 'bin')]);
    expect(nodeTools.isInstalled(TOOL)).toBe(true);
  });

  it('skips the install when the tool is already there, and reinstalls on repair', async () => {
    const { spawn, calls } = fakeSpawn((proc, env) => {
      fs.rmSync(path.join(env.npm_config_prefix as string, 'bin', 'svgo'), { force: true });
      fakeNpmInstall(env);
      proc.emit('close', 0);
    });
    const fetcher = fetcherFor(runtimeArchive());
    const nodeTools = installer({ spawn, fetcher });
    await nodeTools.install(TOOL, 'p1');
    await nodeTools.install(TOOL, 'p1');
    expect(calls).toHaveLength(1);
    await nodeTools.install(TOOL, 'p1', () => {}, { force: true });
    expect(calls).toHaveLength(2);
    // A repair also puts the runtime back.
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('refuses a launcher for a command that points outside its package', async () => {
    const outside = path.join(root, 'outside.js');
    fs.writeFileSync(outside, '');
    const { spawn } = fakeSpawn((proc, env) => { fakeNpmInstall(env, { linkTarget: outside }); proc.emit('close', 0); });
    await expect(installer({ spawn }).install(TOOL, 'p1')).rejects.toThrow(/points outside the package/);
    expect(fs.existsSync(path.join(root, '_node', 'bin', 'svgo'))).toBe(false);
  });

  it('reports a failed or empty npm install', async () => {
    const failing = fakeSpawn((proc) => proc.emit('close', 1));
    await expect(installer({ spawn: failing.spawn }).install(TOOL, 'p1')).rejects.toThrow(/could not install svgo \(exit code 1\)/);
    const empty = fakeSpawn((proc) => proc.emit('close', 0));
    await expect(installer({ spawn: empty.spawn }).install(TOOL, 'p2')).rejects.toThrow(/command is missing/);
  });

  it('can cancel a running npm install', async () => {
    let nodeTools!: NodeToolInstaller;
    const { spawn } = fakeSpawn(() => { expect(nodeTools.cancel('p1')).toBe(true); });
    nodeTools = installer({ spawn });
    await expect(nodeTools.install(TOOL, 'p1')).rejects.toThrow(/canceled/);
  });

  it.each([
    { package: 'svgo', version: '^4.1.0' },
    { package: 'svgo', version: 'latest' },
    { package: 'svgo', version: '4.1.0 || 5' },
    { package: 'git+https://example.com/x.git', version: '1.0.0' },
    { package: '../svgo', version: '1.0.0' },
    { package: 'svgo --registry=https://evil', version: '1.0.0' },
    { package: '@scope/../../x', version: '1.0.0' },
  ])('refuses unsafe package specs ($package@$version)', async (spec) => {
    const { spawn, calls } = fakeSpawn((proc) => proc.emit('close', 0));
    await expect(installer({ spawn }).install({ ...TOOL, ...spec }, 'p1')).rejects.toThrow(/unsafe name or version/);
    expect(calls).toHaveLength(0);
  });

  it('refuses an unsafe command name', async () => {
    await expect(installer().install({ ...TOOL, binary: '../sh' }, 'p1')).rejects.toThrow(/unsafe name or version/);
  });
});

describe('NodeToolInstaller npm config', () => {
  it('points npm at two distinct empty config files (npm refuses one file for both)', async () => {
    const { spawn, calls } = fakeSpawn((proc, env) => { fakeNpmInstall(env); proc.emit('close', 0); });
    await installer({ spawn }).install(TOOL, 'p1');
    const { npm_config_userconfig: user, npm_config_globalconfig: global } = calls[0].env;
    expect(user).not.toBe(global);
    expect(fs.readFileSync(user as string, 'utf8')).toBe('');
    expect(fs.readFileSync(global as string, 'utf8')).toBe('');
  });
});
