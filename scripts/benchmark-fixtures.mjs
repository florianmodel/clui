import { deflateSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const glyphs = {
  C: ['01111','10000','10000','10000','10000','10000','01111'],
  L: ['10000','10000','10000','10000','10000','10000','11111'],
  U: ['10001','10001','10001','10001','10001','10001','01110'],
  I: ['11111','00100','00100','00100','00100','00100','11111'],
  S: ['01111','10000','10000','01110','00001','00001','11110'],
  A: ['01110','10001','10001','11111','10001','10001','10001'],
  M: ['10001','11011','10101','10101','10001','10001','10001'],
  P: ['11110','10001','10001','11110','10000','10000','10000'],
  E: ['11111','10000','10000','11110','10000','10000','11111'],
};

function crc32(data) {
  let c = 0xffffffff;
  for (const byte of data) {
    c ^= byte;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type);
  const size = Buffer.alloc(4);
  const crc = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([size, name, data, crc]);
}

/** A legible raster fixture for OCR, also useful for image conversion. */
export function textPng() {
  const width = 900, height = 220, scale = 12;
  const pixels = Buffer.alloc((width + 1) * height, 255);
  for (let y = 0; y < height; y++) pixels[y * (width + 1)] = 0;
  let x = 70;
  for (const char of 'CLUI SAMPLE') {
    if (char === ' ') { x += scale * 4; continue; }
    glyphs[char].forEach((row, gy) => [...row].forEach((bit, gx) => {
      if (bit !== '1') return;
      for (let dy = 0; dy < scale; dy++) {
        const start = (38 + gy * scale + dy) * (width + 1) + 1 + x + gx * scale;
        pixels.fill(0, start, start + scale);
      }
    }));
    x += scale * 6;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

/** sampleWriter is writeSampleFile compiled from the app's TypeScript. */
export function createFixture(sampleWriter, extension, dir) {
  mkdirSync(dir, { recursive: true });
  const target = join(dir, 'Résumé 東京 sample' + extension);
  if (extension === '.png' || extension === '.jpg') {
    const png = extension === '.png' ? target : join(dir, 'source.png');
    writeFileSync(png, textPng());
    if (extension === '.jpg') {
      if (process.platform !== 'darwin') throw new Error('JPEG fixture generation requires macOS sips');
      execFileSync('/usr/bin/sips', ['-s', 'format', 'jpeg', png, '--out', target], { stdio: 'pipe' });
    }
    return target;
  }
  const sample = sampleWriter(extension, dir, extension);
  if (!sample) throw new Error('No sample for ' + extension);
  copyFileSync(sample, target);
  return target;
}

/** Distinct pages make swapped, missing and duplicated inputs observable. */
export function createPdfInputs(sampleWriter, dir, job, qpdf) {
  const file = createFixture(sampleWriter, '.pdf', join(dir, 'first'));
  const second = createFixture(sampleWriter, '.pdf', join(dir, 'second'));
  for (const [index, page] of [file, second].entries()) {
    // Replace a fixed-width field without changing the PDF cross-reference offsets.
    const content = readFileSync(page, 'latin1');
    if (!content.includes('CLUI sample')) throw new Error('PDF fixture has no page marker');
    writeFileSync(page, content.replace('CLUI sample', 'PAGE ' + (index + 1) + ' TEXT'), 'latin1');
  }
  if (job === 'pdf_merge') return { file, second };
  const joined = join(dir, 'two pages.pdf');
  execFileSync(qpdf, ['--empty', '--pages', file, second, '--', joined], { timeout: 15000 });
  return { file: joined };
}
