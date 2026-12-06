import { gunzipSync } from 'zlib';
import yauzl from 'yauzl';
import type { ToolAssetFormat, ToolTarget } from './ManagedToolRegistry.js';

export const MAX_TOOL_DOWNLOAD_BYTES = 128 * 1024 * 1024;
export const MAX_TOOL_EXPANDED_BYTES = 512 * 1024 * 1024;
export const MAX_TOOL_BINARY_BYTES = 256 * 1024 * 1024;
export const MAX_TOOL_ARCHIVE_ENTRIES = 4096;

const CPU_ARM64 = 0x0100000c;
const CPU_X86_64 = 0x01000007;

/**
 * Confirm the bytes are a native executable for `target`: Mach-O (thin or
 * universal, containing the right CPU) on macOS, x86-64 ELF on Linux.
 * A hash match already pins the content; this guards the registry itself
 * against pointing at the wrong platform's file.
 */
export function assertNativeExecutable(data: Uint8Array, target: ToolTarget): void {
  const view = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (view.length < 64) throw new Error('Downloaded tool is too small to be an executable');

  if (target === 'linux-x64') {
    const isElf = view[0] === 0x7f && view[1] === 0x45 && view[2] === 0x4c && view[3] === 0x46;
    if (!isElf) throw new Error('Downloaded tool is not a Linux executable');
    // EI_CLASS 2 = 64-bit, EI_DATA 1 = little endian, e_machine 0x3e = x86-64
    if (view[4] !== 2 || view[5] !== 1 || view.readUInt16LE(18) !== 0x3e) {
      throw new Error('Downloaded tool is not built for 64-bit Intel Linux');
    }
    return;
  }

  const wanted = target === 'darwin-arm64' ? CPU_ARM64 : CPU_X86_64;
  const magicLE = view.readUInt32LE(0);
  if (magicLE === 0xfeedfacf) {
    if (view.readUInt32LE(4) !== wanted) throw new Error('Downloaded tool is built for a different Mac processor');
    return;
  }
  const magicBE = view.readUInt32BE(0);
  if (magicBE === 0xcafebabe || magicBE === 0xcafebabf) {
    const entrySize = magicBE === 0xcafebabf ? 32 : 20;
    const count = view.readUInt32BE(4);
    if (count < 1 || count > 16 || 8 + count * entrySize > view.length) {
      throw new Error('Downloaded tool has an invalid universal-binary header');
    }
    for (let i = 0; i < count; i++) {
      if (view.readUInt32BE(8 + i * entrySize) === wanted) return;
    }
    throw new Error('Downloaded tool is built for a different Mac processor');
  }
  throw new Error('Downloaded tool is not a macOS executable');
}

/**
 * Pull exactly one executable out of a download, in memory.
 *
 * Nothing is unpacked to disk: only the single regular file whose base name
 * equals `binary` is returned, so archive paths (`../`, absolute paths,
 * symlinks) can never choose where anything is written.
 */
export async function extractToolBinary(data: Buffer, format: ToolAssetFormat, binary: string): Promise<Buffer> {
  if (format === 'binary') return data;
  const matches = format === 'zip' ? await zipEntries(data, binary) : tarEntries(data, binary);
  if (matches.length === 0) throw new Error(`Archive does not contain ${binary}`);
  if (matches.length > 1) throw new Error(`Archive contains more than one ${binary}`);
  return matches[0];
}

function baseName(entryPath: string): string {
  const parts = entryPath.split('/');
  return parts[parts.length - 1];
}

function tarEntries(data: Buffer, binary: string): Buffer[] {
  let tar: Buffer;
  try {
    tar = gunzipSync(data, { maxOutputLength: MAX_TOOL_EXPANDED_BYTES });
  } catch {
    throw new Error('Archive could not be unpacked (invalid or too large)');
  }

  const matches: Buffer[] = [];
  let offset = 0;
  let count = 0;
  let overrideName: string | null = null;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    if (++count > MAX_TOOL_ARCHIVE_ENTRIES) throw new Error('Archive contains too many entries');

    const sizeField = header.subarray(124, 136).toString('latin1').replace(/\0.*$/, '').trim();
    if (!/^[0-7]*$/.test(sizeField)) throw new Error('Archive has an unsupported entry size encoding');
    const size = sizeField === '' ? 0 : parseInt(sizeField, 8);
    const bodyStart = offset + 512;
    const bodyEnd = bodyStart + size;
    if (!Number.isSafeInteger(size) || bodyEnd > tar.length) throw new Error('Archive is truncated');

    const type = String.fromCharCode(header[156]);
    const field = (start: number, end: number) => header.subarray(start, end).toString('utf8').replace(/\0.*$/, '');

    if (type === 'L') {
      // GNU long name: the body is the next entry's path.
      overrideName = tar.subarray(bodyStart, bodyEnd).toString('utf8').replace(/\0.*$/, '');
    } else if (type === 'x') {
      // pax extended header: may carry `path=` for the next entry.
      const match = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(tar.subarray(bodyStart, bodyEnd).toString('utf8'));
      if (match) overrideName = match[1];
    } else if (type === 'g') {
      // pax global header — irrelevant here.
    } else {
      const prefix = field(345, 500);
      const name = overrideName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
      overrideName = null;
      // '0' or NUL = regular file. Links, devices and directories never match.
      if ((type === '0' || type === '\0') && baseName(name) === binary) {
        if (size > MAX_TOOL_BINARY_BYTES) throw new Error(`${binary} in the archive exceeds the size limit`);
        matches.push(Buffer.from(tar.subarray(bodyStart, bodyEnd)));
      }
    }

    offset = bodyStart + Math.ceil(size / 512) * 512;
  }
  return matches;
}

function zipEntries(data: Buffer, binary: string): Promise<Buffer[]> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(data, { lazyEntries: true, validateEntrySizes: true }, (openError, zip) => {
      if (openError || !zip) return reject(new Error('Archive could not be unpacked (invalid ZIP)'));
      const matches: Buffer[] = [];
      let count = 0;
      const fail = (error: Error) => { zip.close(); reject(error); };
      zip.on('error', fail);
      zip.on('end', () => resolve(matches));
      zip.on('entry', (entry: yauzl.Entry) => {
        if (++count > MAX_TOOL_ARCHIVE_ENTRIES) return fail(new Error('Archive contains too many entries'));
        const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
        const fileType = mode & 0xf000;
        const isRegular = fileType === 0x8000 || fileType === 0;
        if (entry.fileName.endsWith('/') || !isRegular || baseName(entry.fileName) !== binary) {
          return zip.readEntry();
        }
        if (entry.uncompressedSize > MAX_TOOL_BINARY_BYTES) {
          return fail(new Error(`${binary} in the archive exceeds the size limit`));
        }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) return fail(new Error('Archive entry could not be read'));
          const chunks: Buffer[] = [];
          let size = 0;
          stream.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_TOOL_BINARY_BYTES) stream.destroy(new Error(`${binary} in the archive exceeds the size limit`));
            else chunks.push(chunk);
          });
          stream.on('error', fail);
          stream.on('end', () => { matches.push(Buffer.concat(chunks)); zip.readEntry(); });
        });
      });
      zip.readEntry();
    });
  });
}
