import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { gzipSync } from 'zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../paths.js', () => ({ getToolsDir: () => '/nonexistent-clui-tools' }));

import { ManagedToolStore } from '../ManagedToolStore.js';
import { MANAGED_TOOLS, currentToolTarget, type ManagedToolEntry, type ToolAssetFormat } from '../ManagedToolRegistry.js';
import { assertNativeExecutable, extractToolBinary } from '../ToolArchive.js';
import { downloadPinnedAsset } from '../ToolDownloader.js';

// ── Fixtures ────────────────────────────────────────────────────────────────

function machO(cpu = 0x0100000c): Buffer {
  const out = Buffer.alloc(128);
  out.writeUInt32LE(0xfeedfacf, 0);
  out.writeUInt32LE(cpu, 4);
  return out;
}

function fatMachO(cpus: number[]): Buffer {
  const out = Buffer.alloc(128);
  out.writeUInt32BE(0xcafebabe, 0);
  out.writeUInt32BE(cpus.length, 4);
  cpus.forEach((cpu, i) => out.writeUInt32BE(cpu, 8 + i * 20));
  return out;
}

function elf(machine = 0x3e): Buffer {
  const out = Buffer.alloc(128);
  out.set([0x7f, 0x45, 0x4c, 0x46, 2, 1], 0);
  out.writeUInt16LE(machine, 18);
  return out;
}

function tarGz(entries: Array<{ name: string; data?: Buffer; type?: string }>): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const body = entry.data ?? Buffer.alloc(0);
    const header = Buffer.alloc(512);
    header.write(entry.name, 0, 100, 'utf8');
    header.write(body.length.toString(8).padStart(11, '0'), 124, 11, 'ascii');
    header.write(entry.type ?? '0', 156, 1, 'ascii');
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

function crc32(input: Buffer): number {
  let c = 0xffffffff;
  for (const byte of input) { c ^= byte; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); }
  return (c ^ 0xffffffff) >>> 0;
}

/** Stored (uncompressed) ZIP with Unix modes in the external attributes. */
function zip(entries: Array<{ name: string; data?: Buffer; mode?: number }>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const item of entries) {
    const name = Buffer.from(item.name);
    const body = item.data ?? Buffer.alloc(0);
    const head = Buffer.alloc(30 + name.length);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4);
    head.writeUInt32LE(crc32(body), 14); head.writeUInt32LE(body.length, 18); head.writeUInt32LE(body.length, 22);
    head.writeUInt16LE(name.length, 26); name.copy(head, 30);
    local.push(head, body);
    const dir = Buffer.alloc(46 + name.length);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(0x0314, 4); dir.writeUInt16LE(20, 6);
    dir.writeUInt32LE(crc32(body), 16); dir.writeUInt32LE(body.length, 20); dir.writeUInt32LE(body.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(((item.mode ?? 0o100755) << 16) >>> 0, 38);
    dir.writeUInt32LE(offset, 42); name.copy(dir, 46);
    central.push(dir);
    offset += head.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const URL_OK = 'https://github.com/example/tool/releases/download/1.0.0/tool';

function entryFor(data: Buffer, format: ToolAssetFormat, overrides: Partial<ManagedToolEntry> = {}): ManagedToolEntry {
  return {
    projectKey: 'example--tool', name: 'tool', binary: 'tool', version: '1.0.0', license: 'MIT',
    assets: { 'darwin-arm64': { url: URL_OK, size: data.length, sha256: sha(data), format } },
    ...overrides,
  };
}

function serve(routes: Record<string, { status?: number; body?: Buffer; location?: string; contentLength?: string }>) {
  return vi.fn(async (input: string | URL | Request) => {
    const route = routes[String(input)];
    if (!route) throw new Error(`unexpected fetch ${String(input)}`);
    const headers = new Headers();
    if (route.location) headers.set('location', route.location);
    if (route.body) headers.set('content-length', route.contentLength ?? String(route.body.length));
    return new Response(route.body ? new Uint8Array(route.body) : null, { status: route.status ?? 200, headers });
  }) as unknown as typeof fetch;
}

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-tools-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

function listFiles(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)));
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('pinned registry', () => {
  it('only pins https GitHub release URLs with a full SHA-256 and a sane size', () => {
    for (const tool of MANAGED_TOOLS) {
      for (const asset of Object.values(tool.assets)) {
        expect(asset.url).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/[^/]+\/[^/]+$/);
        expect(asset.url).toContain(`/releases/download/${tool.version}/`);
        expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(asset.size).toBeGreaterThan(0);
        expect(asset.size).toBeLessThanOrEqual(128 * 1024 * 1024);
      }
    }
  });

  it('maps platforms to targets and offers nothing elsewhere', () => {
    expect(currentToolTarget('darwin', 'arm64')).toBe('darwin-arm64');
    expect(currentToolTarget('linux', 'x64')).toBe('linux-x64');
    expect(currentToolTarget('win32', 'x64')).toBeNull();
    expect(currentToolTarget('linux', 'arm64')).toBeNull();
  });
});

describe('downloadPinnedAsset', () => {
  const body = machO();
  const asset = { url: URL_OK, size: body.length, sha256: sha(body), format: 'binary' as const };
  const signal = () => new AbortController().signal;

  it('returns the bytes when size and checksum match, following an allowed redirect', async () => {
    const cdn = 'https://release-assets.githubusercontent.com/x/tool';
    const fetcher = serve({ [URL_OK]: { status: 302, location: cdn }, [cdn]: { body } });
    await expect(downloadPinnedAsset(asset, signal(), undefined, fetcher)).resolves.toEqual(body);
  });

  it('rejects a checksum mismatch', async () => {
    const tampered = Buffer.from(body); tampered[100] ^= 0xff;
    await expect(downloadPinnedAsset(asset, signal(), undefined, serve({ [URL_OK]: { body: tampered } }))).rejects.toThrow(/checksum/);
  });

  it('rejects wrong sizes (declared, larger, shorter)', async () => {
    const bigger = Buffer.concat([body, Buffer.alloc(10)]);
    await expect(downloadPinnedAsset(asset, signal(), undefined, serve({ [URL_OK]: { body: bigger } }))).rejects.toThrow(/size/);
    await expect(downloadPinnedAsset(asset, signal(), undefined, serve({ [URL_OK]: { body: bigger, contentLength: String(body.length) } }))).rejects.toThrow(/larger/);
    await expect(downloadPinnedAsset(asset, signal(), undefined, serve({ [URL_OK]: { body: body.subarray(0, 50), contentLength: String(body.length) } }))).rejects.toThrow(/incomplete/);
  });

  it.each([
    'https://evil.example/tool',
    'http://github.com/x/tool',
    'https://github.com:8443/x/tool',
    'https://user:pw@github.com/x/tool',
    'https://github.com.evil.example/x/tool',
    'file:///etc/passwd',
  ])('refuses a redirect to %s', async (location) => {
    const fetcher = serve({ [URL_OK]: { status: 302, location } });
    await expect(downloadPinnedAsset(asset, signal(), undefined, fetcher)).rejects.toThrow(/outside the allowed/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('refuses a pinned URL that is itself off the allowlist', async () => {
    const fetcher = serve({});
    await expect(downloadPinnedAsset({ ...asset, url: 'https://evil.example/tool' }, signal(), undefined, fetcher)).rejects.toThrow(/outside the allowed/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('stops on redirect loops', async () => {
    await expect(downloadPinnedAsset(asset, signal(), undefined, serve({ [URL_OK]: { status: 302, location: URL_OK } }))).rejects.toThrow(/too many/);
  });

  it('honours cancellation', async () => {
    const controller = new AbortController(); controller.abort();
    await expect(downloadPinnedAsset(asset, controller.signal, undefined, serve({ [URL_OK]: { body } }))).rejects.toThrow();
  });
});

describe('extractToolBinary', () => {
  it('finds the binary by base name in tar.gz and zip', async () => {
    const bin = machO();
    await expect(extractToolBinary(tarGz([{ name: 'tool-1.0/README', data: Buffer.from('hi') }, { name: 'tool-1.0/bin/tool', data: bin }]), 'tar.gz', 'tool')).resolves.toEqual(bin);
    await expect(extractToolBinary(zip([{ name: 'tool-1.0/' , mode: 0o040755 }, { name: 'tool-1.0/bin/tool', data: bin }]), 'zip', 'tool')).resolves.toEqual(bin);
  });

  it('ignores symlinks, hard links and directories named like the binary', async () => {
    await expect(extractToolBinary(tarGz([{ name: 'x/tool', type: '2' }, { name: 'y/tool', type: '1' }, { name: 'tool', type: '5' }]), 'tar.gz', 'tool')).rejects.toThrow(/does not contain/);
    await expect(extractToolBinary(zip([{ name: 'x/tool', data: Buffer.from('/bin/sh'), mode: 0o120777 }]), 'zip', 'tool')).rejects.toThrow(/does not contain/);
  });

  it('rejects archives with more than one candidate', async () => {
    await expect(extractToolBinary(tarGz([{ name: 'a/tool', data: machO() }, { name: 'b/tool', data: machO() }]), 'tar.gz', 'tool')).rejects.toThrow(/more than one/);
    await expect(extractToolBinary(zip([{ name: 'a/tool', data: machO() }, { name: 'b/tool', data: machO() }]), 'zip', 'tool')).rejects.toThrow(/more than one/);
  });

  it('rejects garbage and truncated archives', async () => {
    await expect(extractToolBinary(Buffer.from('not an archive'), 'tar.gz', 'tool')).rejects.toThrow(/could not be unpacked/);
    await expect(extractToolBinary(Buffer.from('not an archive'), 'zip', 'tool')).rejects.toThrow(/could not be unpacked/);
    const header = Buffer.alloc(512); header.write('tool', 0); header.write('00000001000', 124); header.write('0', 156);
    await expect(extractToolBinary(gzipSync(header), 'tar.gz', 'tool')).rejects.toThrow(/truncated/);
  });
});

describe('assertNativeExecutable', () => {
  it('accepts matching formats', () => {
    expect(() => assertNativeExecutable(machO(0x0100000c), 'darwin-arm64')).not.toThrow();
    expect(() => assertNativeExecutable(machO(0x01000007), 'darwin-x64')).not.toThrow();
    expect(() => assertNativeExecutable(fatMachO([0x01000007, 0x0100000c]), 'darwin-arm64')).not.toThrow();
    expect(() => assertNativeExecutable(elf(), 'linux-x64')).not.toThrow();
  });

  it('rejects the wrong platform, wrong CPU, scripts and tiny files', () => {
    expect(() => assertNativeExecutable(elf(), 'darwin-arm64')).toThrow(/macOS/);
    expect(() => assertNativeExecutable(machO(), 'linux-x64')).toThrow(/Linux/);
    expect(() => assertNativeExecutable(machO(0x01000007), 'darwin-arm64')).toThrow(/different Mac processor/);
    expect(() => assertNativeExecutable(fatMachO([0x01000007]), 'darwin-arm64')).toThrow(/different Mac processor/);
    expect(() => assertNativeExecutable(elf(0xb7), 'linux-x64')).toThrow(/Intel/);
    expect(() => assertNativeExecutable(Buffer.concat([Buffer.from('#!/bin/sh\nrm -rf ~\n'), Buffer.alloc(100)]), 'darwin-arm64')).toThrow(/macOS/);
    expect(() => assertNativeExecutable(Buffer.from('MZ'), 'linux-x64')).toThrow(/too small/);
    const badFat = fatMachO([]); badFat.writeUInt32BE(9999, 4);
    expect(() => assertNativeExecutable(badFat, 'darwin-arm64')).toThrow(/invalid/);
  });
});

describe('ManagedToolStore', () => {
  it('installs a verified binary as an executable at its pinned path and puts it on the bin dirs', async () => {
    const bin = machO();
    const entry = entryFor(bin, 'binary');
    const store = new ManagedToolStore(root, { target: 'darwin-arm64', entries: [entry], fetcher: serve({ [URL_OK]: { body: bin } }) });
    expect(store.isInstalled(entry)).toBe(false);
    expect(store.binDirs()).toEqual([]);

    const installed = await store.install(entry, 'p1');
    expect(installed).toBe(path.join(root, 'tool', '1.0.0', 'tool'));
    expect(fs.readFileSync(installed)).toEqual(bin);
    expect(fs.statSync(installed).mode & 0o111).not.toBe(0);
    expect(store.binDirs()).toEqual([path.join(root, 'tool', '1.0.0')]);
    expect(listFiles(root)).toEqual([path.join('tool', '1.0.0', 'tool')]);
  });

  it('writes only the pinned path even when the archive entry tries to traverse', async () => {
    const archive = tarGz([{ name: '../../../../tmp/evil/tool', data: machO() }, { name: '/etc/cron.d/x', data: Buffer.from('x') }]);
    const entry = entryFor(archive, 'tar.gz');
    const store = new ManagedToolStore(root, { target: 'darwin-arm64', entries: [entry], fetcher: serve({ [URL_OK]: { body: archive } }) });
    await store.install(entry, 'p1');
    expect(listFiles(root)).toEqual([path.join('tool', '1.0.0', 'tool')]);
  });

  it.each([
    ['a tampered download', () => { const good = machO(); const bad = Buffer.from(good); bad[90] = 1; return { entry: entryFor(good, 'binary'), body: bad }; }, /checksum/],
    ['a non-executable payload', () => { const body = Buffer.alloc(200, 0x41); return { entry: entryFor(body, 'binary'), body }; }, /not a macOS executable/],
    ['a binary for another CPU', () => { const body = machO(0x01000007); return { entry: entryFor(body, 'binary'), body }; }, /different Mac processor/],
    ['an archive without the binary', () => { const body = tarGz([{ name: 'README', data: Buffer.from('x') }]); return { entry: entryFor(body, 'tar.gz'), body }; }, /does not contain/],
  ])('leaves nothing behind after %s', async (_label, make, message) => {
    const { entry, body } = make();
    const store = new ManagedToolStore(root, { target: 'darwin-arm64', entries: [entry], fetcher: serve({ [URL_OK]: { body } }) });
    await expect(store.install(entry, 'p1')).rejects.toThrow(message);
    expect(store.isInstalled(entry)).toBe(false);
    expect(listFiles(root)).toEqual([]);
  });

  it.each(['..', '../x', 'a/b', '', '.hidden', 'x'.repeat(80)])('refuses unsafe path segment %j', (segment) => {
    const store = new ManagedToolStore(root, { target: 'darwin-arm64', entries: [] });
    const base = entryFor(machO(), 'binary');
    expect(() => store.binaryPath({ ...base, name: segment })).toThrow(/unsafe/);
    expect(() => store.binaryPath({ ...base, version: segment })).toThrow(/unsafe/);
    expect(() => store.binaryPath({ ...base, binary: segment })).toThrow(/unsafe/);
  });

  it('does not offer tools on unsupported machines or for missing targets', async () => {
    const entry = entryFor(machO(), 'binary');
    const none = new ManagedToolStore(root, { target: null, entries: [entry] });
    expect(none.canInstall(entry)).toBe(false);
    expect(none.isSupportedPlatform()).toBe(false);
    await expect(none.install(entry, 'p1')).rejects.toThrow(/cannot be downloaded/);
    const linux = new ManagedToolStore(root, { target: 'linux-x64', entries: [entry] });
    expect(linux.canInstall(entry)).toBe(false);
  });

  it('cancels an in-flight download and installs nothing', async () => {
    const bin = machO();
    const entry = entryFor(bin, 'binary');
    let store!: ManagedToolStore;
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
      store.cancel('p1');
      if (init?.signal?.aborted) throw new DOMException('This operation was aborted', 'AbortError');
      return new Response(new Uint8Array(bin));
    }) as unknown as typeof fetch;
    store = new ManagedToolStore(root, { target: 'darwin-arm64', entries: [entry], fetcher });
    await expect(store.install(entry, 'p1')).rejects.toThrow('Tool download canceled');
    expect(listFiles(root)).toEqual([]);
    expect(store.cancel('p1')).toBe(false);
  });
});
