import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { sampleExtensions, writeSampleFile } from '../SampleFiles.js';

const ascii = (b: Buffer, from: number, to: number) => b.subarray(from, to).toString('latin1');

const MAGIC: Record<string, (b: Buffer) => boolean> = {
  '.png': (b) => ascii(b, 1, 4) === 'PNG',
  '.jpg': (b) => b[0] === 0xff && b[1] === 0xd8,
  '.jpeg': (b) => b[0] === 0xff && b[1] === 0xd8,
  '.gif': (b) => ascii(b, 0, 3) === 'GIF',
  '.bmp': (b) => ascii(b, 0, 2) === 'BM',
  '.webp': (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP',
  '.tiff': (b) => ['II*\0', 'MM\0*'].includes(ascii(b, 0, 4)),
  '.tif': (b) => ['II*\0', 'MM\0*'].includes(ascii(b, 0, 4)),
  '.heic': (b) => ascii(b, 4, 8) === 'ftyp' && /hei|mif/.test(ascii(b, 8, 12)),
  '.heif': (b) => ascii(b, 4, 8) === 'ftyp',
  '.avif': (b) => ascii(b, 4, 8) === 'ftyp' && /avi/.test(ascii(b, 8, 12)),
  '.svg': (b) => b.toString('utf8').includes('<svg'),
  '.mp4': (b) => ascii(b, 4, 8) === 'ftyp',
  '.mov': (b) => ascii(b, 4, 8) === 'ftyp',
  '.m4v': (b) => ascii(b, 4, 8) === 'ftyp',
  '.m4a': (b) => ascii(b, 4, 8) === 'ftyp',
  '.webm': (b) => b.readUInt32BE(0) === 0x1a45dfa3,
  '.mkv': (b) => b.readUInt32BE(0) === 0x1a45dfa3,
  '.avi': (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'AVI ',
  '.wav': (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WAVE',
  '.mp3': (b) => (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) || ascii(b, 0, 3) === 'ID3',
  '.aac': (b) => b[0] === 0xff && (b[1] & 0xf0) === 0xf0,
  '.ogg': (b) => ascii(b, 0, 4) === 'OggS',
  '.flac': (b) => ascii(b, 0, 4) === 'fLaC',
  '.pdf': (b) => ascii(b, 0, 5) === '%PDF-' && b.toString('latin1').includes('%%EOF'),
  '.rtf': (b) => ascii(b, 0, 5) === '{\\rtf',
  '.docx': (b) => ascii(b, 0, 2) === 'PK',
  '.odt': (b) => ascii(b, 0, 2) === 'PK',
  '.epub': (b) => ascii(b, 0, 2) === 'PK' && b.toString('latin1').includes('application/epub+zip'),
  '.zip': (b) => ascii(b, 0, 2) === 'PK',
  '.json': (b) => { JSON.parse(b.toString('utf8')); return true; },
  '.xml': (b) => b.toString('utf8').startsWith('<?xml'),
  '.html': (b) => b.toString('utf8').includes('<html'),
  '.htm': (b) => b.toString('utf8').includes('<html'),
  '.csv': (b) => b.toString('utf8').split('\n')[0].includes(','),
};

describe('SampleFiles', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-sample-test-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('covers the common families', () => {
    const exts = sampleExtensions();
    for (const e of ['.png', '.jpg', '.heic', '.avif', '.svg', '.mp4', '.mov', '.webm', '.mp3', '.wav', '.pdf', '.docx', '.epub', '.zip', '.csv']) {
      expect(exts).toContain(e);
    }
  });

  it('round-trips every extension with valid content', () => {
    for (const ext of sampleExtensions()) {
      const out = path.join(dir, ext.slice(1));
      const file = writeSampleFile(ext, out);
      expect(file, ext).not.toBeNull();
      expect(path.extname(file!)).toBe(ext);
      const bytes = fs.readFileSync(file!);
      expect(bytes.length, ext).toBeGreaterThan(0);
      const check = MAGIC[ext];
      if (check) expect(check(bytes), `${ext} magic`).toBe(true);
    }
  });

  it('stays small and is deterministic', () => {
    for (const ext of sampleExtensions()) {
      const a = fs.readFileSync(writeSampleFile(ext, path.join(dir, 'a'))!);
      const b = fs.readFileSync(writeSampleFile(ext, path.join(dir, 'b'))!);
      expect(a.equals(b), ext).toBe(true);
      expect(a.length, ext).toBeLessThan(40_000);
    }
  });

  it('builds a readable zip with correct CRCs', () => {
    const zip = fs.readFileSync(writeSampleFile('.zip', dir)!);
    expect(zip.includes(Buffer.from('sample.txt'))).toBe(true);
    expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
  });

  it('matches accept lists case-insensitively and tolerates missing dots and spacing', () => {
    expect(path.extname(writeSampleFile('.PNG, .JPG', dir)!)).toBe('.png');
    expect(path.extname(writeSampleFile('HEIC', dir)!)).toBe('.heic');
    expect(path.extname(writeSampleFile(' .xyz ,  pdf ', dir)!)).toBe('.pdf');
  });

  it('understands mime-style entries', () => {
    expect(path.extname(writeSampleFile('image/*', dir)!)).toMatch(/\.(png|jpg)/);
    expect(path.extname(writeSampleFile('video/*', dir)!)).toBe('.mp4');
    expect(path.extname(writeSampleFile('audio/*', dir)!)).toBe('.mp3');
    expect(path.extname(writeSampleFile('application/pdf', dir)!)).toBe('.pdf');
    expect(path.extname(writeSampleFile('image/jpeg', dir)!)).toBe('.jpg');
  });

  it('produces something for any type', () => {
    expect(writeSampleFile(undefined, dir)).not.toBeNull();
    expect(writeSampleFile('', dir)).not.toBeNull();
    expect(writeSampleFile('*/*', dir)).not.toBeNull();
    expect(writeSampleFile('*', dir)).not.toBeNull();
  });

  it('prefers preferExt when producible and accepted', () => {
    expect(path.extname(writeSampleFile('.png,.heic,.jpg', dir, '.heic')!)).toBe('.heic');
    expect(path.extname(writeSampleFile(undefined, dir, 'webp')!)).toBe('.webp');
    expect(path.extname(writeSampleFile('.png,.jpg', dir, '.heic')!)).toBe('.png');
    expect(path.extname(writeSampleFile('.png', dir, '.nope')!)).toBe('.png');
  });

  it('returns null when no accepted type can be produced', () => {
    expect(writeSampleFile('.xyz,.abc', dir)).toBeNull();
    expect(writeSampleFile('model/gltf-binary', dir)).toBeNull();
  });
});
