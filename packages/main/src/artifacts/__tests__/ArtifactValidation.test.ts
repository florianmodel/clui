import { describe, expect, it } from 'vitest';
import { validatePeX64, validateZip } from '../ArtifactValidation.js';

function pe(machine = 0x8664, characteristics = 0x0002): Buffer {
  const out = Buffer.alloc(128); out.write('MZ', 0, 'ascii'); out.writeUInt32LE(64, 0x3c); out.write('PE\0\0', 64, 'ascii'); out.writeUInt16LE(machine, 68); out.writeUInt16LE(24, 84); out.writeUInt16LE(characteristics, 86); out.writeUInt16LE(0x20b, 88); return out;
}

function crc32(input: Buffer): number { let c = 0xffffffff; for (const byte of input) { c ^= byte; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); } return (c ^ 0xffffffff) >>> 0; }
function zip(entries: Array<{ name: string; data?: Buffer; mode?: number }>): Buffer {
  const local: Buffer[] = []; const central: Buffer[] = []; let offset = 0;
  for (const item of entries) { const name = Buffer.from(item.name); const body = item.data ?? Buffer.alloc(0); const head = Buffer.alloc(30 + name.length); head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt32LE(crc32(body), 14); head.writeUInt32LE(body.length, 18); head.writeUInt32LE(body.length, 22); head.writeUInt16LE(name.length, 26); name.copy(head, 30); local.push(head, body); const dir = Buffer.alloc(46 + name.length); dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt32LE(item.mode ?? 0, 38); dir.writeUInt32LE(body.length, 24); dir.writeUInt32LE(body.length, 20); dir.writeUInt32LE(crc32(body), 16); dir.writeUInt16LE(name.length, 28); dir.writeUInt32LE(offset, 42); name.copy(dir, 46); central.push(dir); offset += head.length + body.length; }
  const cd = Buffer.concat(central); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16); return Buffer.concat([...local, cd, end]);
}

describe('artifact validation', () => {
  it('accepts PE x64 and rejects non-PE and other architectures', () => {
    expect(() => validatePeX64(pe())).not.toThrow();
    expect(() => validatePeX64(Buffer.from('MZ'))).toThrow(/PE/);
    expect(() => validatePeX64(pe(0x14c))).toThrow(/x64/);
    expect(() => validatePeX64(pe(0x8664, 0x2002))).toThrow(/DLL/);
  });
  it('accepts a normal bundle with directories and notices', async () => {
    await expect(validateZip(zip([{ name: 'ripgrep-1.0.0/' }, { name: 'ripgrep-1.0.0/rg.exe', data: pe() }, { name: 'ripgrep-1.0.0/LICENSE', data: Buffer.from('MIT') }]), 'rg.exe')).resolves.toBeUndefined();
  });
  it.each(['../rg.exe', 'folder/../rg.exe', 'Folder/rg.exe'])('rejects unsafe or mismatched archive entry %s', async (name) => {
    const archive = zip([{ name, data: pe() }]);
    await expect(validateZip(archive, 'expected.exe')).rejects.toThrow();
  });
  it('rejects case collisions and multiple executables', async () => {
    await expect(validateZip(zip([{ name: 'rg.exe', data: pe() }, { name: 'RG.EXE', data: pe() }]), 'rg.exe')).rejects.toThrow(/multiple|Case/);
  });
  it('rejects symlinks and file/parent conflicts', async () => {
    await expect(validateZip(zip([{ name: 'link', data: Buffer.from('target'), mode: 0xa0000000 }]), 'rg.exe')).rejects.toThrow(/symlink/);
    await expect(validateZip(zip([{ name: 'folder', data: Buffer.from('file') }, { name: 'folder/rg.exe', data: pe() }]), 'rg.exe')).rejects.toThrow(/parent/);
    await expect(validateZip(zip([{ name: 'folder/rg.exe', data: pe() }, { name: 'folder', data: Buffer.from('file') }]), 'rg.exe')).rejects.toThrow(/child|Case/);
  });
});
