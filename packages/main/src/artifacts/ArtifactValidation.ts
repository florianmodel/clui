import { createHash } from 'crypto';
import yauzl from 'yauzl';

export const MAX_ARTIFACT_BYTES = 128 * 1024 * 1024;
export const MAX_ARCHIVE_EXPANDED_BYTES = 256 * 1024 * 1024;
export const MAX_ARCHIVE_ENTRY_BYTES = 128 * 1024 * 1024;
export const MAX_ARCHIVE_ENTRIES = 512;

export function validatePeX64(data: Uint8Array, label = 'executable'): void {
  if (data.byteLength < 0x40 || data[0] !== 0x4d || data[1] !== 0x5a) throw new Error(`${label} is not a PE executable`);
  const offset = data[0x3c] | (data[0x3d] << 8) | (data[0x3e] << 16) | (data[0x3f] << 24);
  if (offset < 0 || offset + 24 > data.byteLength || data[offset] !== 0x50 || data[offset + 1] !== 0x45 || data[offset + 2] !== 0 || data[offset + 3] !== 0) throw new Error(`${label} has an invalid PE header`);
  const machine = data[offset + 4] | (data[offset + 5] << 8);
  if (machine !== 0x8664) throw new Error(`${label} is not a Windows x64 executable`);
  const optionalSize = data[offset + 20] | (data[offset + 21] << 8);
  if (optionalSize < 2 || offset + 24 + optionalSize > data.byteLength || data[offset + 24] !== 0x0b || data[offset + 24 + 1] !== 0x02) throw new Error(`${label} is not a PE32+ executable`);
  const characteristics = data[offset + 22] | (data[offset + 23] << 8);
  if ((characteristics & 0x0002) === 0) throw new Error(`${label} is not an executable image`);
  if ((characteristics & 0x2000) !== 0) throw new Error(`${label} is a DLL, not an executable`);
}

function validWindowsPath(name: string): void {
  if (!name || name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.includes('\\') || name.split('/').some((p) => p === '..' || p === '' || /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i.test(p))) throw new Error(`Unsafe archive path: ${name}`);
  if (/[<>:"|?*]/.test(name) || [...name].some((character) => character.charCodeAt(0) < 32)) throw new Error(`Invalid Windows archive path: ${name}`);
  if (name.split('/').some((p) => p.endsWith('.') || p.endsWith(' '))) throw new Error(`Invalid Windows archive path: ${name}`);
}

export async function validateZip(data: Buffer, expectedExecutable: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    yauzl.fromBuffer(data, { lazyEntries: true, validateEntrySizes: true }, (openError, zip) => {
      if (openError || !zip) return reject(openError ?? new Error('Invalid ZIP archive'));
      let count = 0; let expanded = 0; let executable: string | undefined;
      const seen = new Set<string>(); const files = new Set<string>();
      const fail = (error: Error) => { zip.close(); reject(error); };
      zip.on('error', fail);
      zip.on('entry', (entry) => {
        try {
          count += 1; if (count > MAX_ARCHIVE_ENTRIES) throw new Error('Archive contains too many entries');
          const isDirectory = /\/$/.test(entry.fileName);
          const pathName = isDirectory ? entry.fileName.slice(0, -1) : entry.fileName;
          validWindowsPath(pathName);
          const key = pathName.toLowerCase(); if (seen.has(key)) throw new Error(`Case-colliding archive path: ${entry.fileName}`);
          const components = key.split('/'); for (let i = 1; i < components.length; i++) if (files.has(components.slice(0, i).join('/'))) throw new Error(`Archive file conflicts with parent path: ${entry.fileName}`);
          if ([...files].some((file) => file.startsWith(`${key}/`))) throw new Error(`Archive file conflicts with child path: ${entry.fileName}`);
          seen.add(key);
          const mode = (entry.externalFileAttributes >>> 16) & 0xffff; if ((mode & 0xf000) === 0xa000) throw new Error(`Archive symlink is not allowed: ${entry.fileName}`);
          if (isDirectory) return zip.readEntry();
          files.add(key);
          if (entry.uncompressedSize > MAX_ARCHIVE_ENTRY_BYTES || expanded + entry.uncompressedSize > MAX_ARCHIVE_EXPANDED_BYTES) throw new Error('Archive expanded size exceeds limit');
          expanded += entry.uncompressedSize;
          if (entry.fileName.toLowerCase().endsWith('.exe')) { if (executable) throw new Error('Archive contains multiple executables'); executable = entry.fileName; }
          zip.openReadStream(entry, (streamError, stream) => {
            if (streamError || !stream) return fail(streamError ?? new Error('Unable to inspect archive entry'));
            let size = 0; const chunks: Buffer[] = [];
            stream.on('data', (chunk: Buffer) => { size += chunk.length; if (size <= MAX_ARCHIVE_ENTRY_BYTES) chunks.push(chunk); else stream.destroy(new Error('Archive entry exceeds limit')); });
            stream.on('error', fail);
            stream.on('end', () => { try { if (entry.fileName.toLowerCase().endsWith('.exe')) validatePeX64(Buffer.concat(chunks), entry.fileName); zip.readEntry(); } catch (e) { fail(e instanceof Error ? e : new Error(String(e))); } });
          });
        } catch (e) { fail(e instanceof Error ? e : new Error(String(e))); }
      });
      zip.on('end', () => { if (!executable) return reject(new Error('Archive contains no executable')); if (executable.toLowerCase().split('/').pop() !== expectedExecutable.toLowerCase()) return reject(new Error(`Archive executable must be ${expectedExecutable}`)); resolve(); });
      zip.readEntry();
    });
  });
}

export function sha256(data: Uint8Array): string { return createHash('sha256').update(data).digest('hex'); }
