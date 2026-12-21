import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { extname } from 'node:path';

const execFileAsync = promisify(execFile);

/** Cover every job first, then include alternate phrasings up to the target. */
export function queryCases(jobs, target = 50) {
  const primary = jobs.map(job => ({ projectId: job.projectId, id: job.workflow.id, query: job.queries[0] }));
  const aliases = jobs.flatMap(job => job.queries.slice(1).map(query => ({ projectId: job.projectId, id: job.workflow.id, query })));
  return [...primary, ...aliases].slice(0, target);
}

export function outputExtension(workflow) {
  const match = /\*\.([a-z0-9]+)$/i.exec(workflow.execute.outputPattern ?? '');
  if (!match) throw new Error('Missing output extension');
  return '.' + match[1].toLowerCase();
}

/** Check signatures and structure, independently of the app's output checks. */
export async function validateOutput(file, extension, { ffprobe, job } = {}) {
  const b = await readFile(file);
  if (!b.length) throw new Error('Empty output');
  if (extname(file).toLowerCase() !== extension) throw new Error('Unexpected output extension');
  const hex = b.subarray(0, 12).toString('hex');
  const ascii = b.subarray(0, 16).toString('latin1');
  const starts = prefix => hex.startsWith(prefix);
  const checks = {
    '.pdf': () => ascii.startsWith('%PDF-') && b.subarray(-128).includes(Buffer.from('%%EOF')),
    '.png': () => starts('89504e470d0a1a0a'),
    '.jpg': () => starts('ffd8ff') && b.at(-2) === 0xff && b.at(-1) === 0xd9,
    '.gif': () => /^GIF8[79]a/.test(ascii),
    '.webp': () => ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP',
    '.wav': () => ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WAVE',
    '.mp4': () => ascii.slice(4, 8) === 'ftyp',
    '.mov': () => ascii.slice(4, 8) === 'ftyp' || ascii.slice(4, 8) === 'moov',
    '.m4a': () => ascii.slice(4, 8) === 'ftyp',
    '.webm': () => starts('1a45dfa3'),
    '.mkv': () => starts('1a45dfa3'),
    '.mp3': () => ascii.startsWith('ID3') || (b[0] === 255 && (b[1] & 0xe0) === 0xe0),
    '.ogg': () => ascii.startsWith('OggS'),
    '.flac': () => ascii.startsWith('fLaC'),
    '.docx': () => starts('504b0304') && b.includes(Buffer.from('word/document.xml')),
    '.epub': () => starts('504b0304') && b.includes(Buffer.from('META-INF/container.xml')),
    '.json': () => { JSON.parse(b.toString('utf8')); return true; },
    '.html': () => /<(?:html|p|h[1-6]|body|div|ul|ol)\b/i.test(b.toString('utf8')),
    '.csv': () => b.toString('utf8').includes(','),
    '.txt': () => /\S/.test(b.toString('utf8')),
    '.md': () => /\S/.test(b.toString('utf8')),
  };
  if (!checks[extension]) throw new Error('No validator for ' + extension);
  if (!checks[extension]()) throw new Error('Invalid ' + extension + ' content');
  if (['.docx', '.epub'].includes(extension) && process.platform === 'darwin') {
    await execFileAsync('/usr/bin/unzip', ['-t', file], { timeout: 15000 });
  }
  if (ffprobe && ['.mp4', '.mov', '.m4a', '.webm', '.mkv', '.mp3', '.wav', '.ogg', '.flac'].includes(extension)) {
    const { stdout } = await execFileAsync(ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', file], { timeout: 15000 });
    const streams = JSON.parse(stdout).streams;
    const type = ['.mp4', '.mov', '.webm', '.mkv'].includes(extension) ? 'video' : 'audio';
    if (!Array.isArray(streams) || !streams.some(s => s.codec_type === type)) throw new Error('Missing ' + type + ' stream');
    if (job === 'video_720' && !streams.some(s => s.codec_type === 'video' && s.height === 720)) {
      throw new Error('Video resize did not produce 720p');
    }
  }
  if (job === 'png_small' && extension === '.png' && (b.readUInt32BE(16) !== 450 || b.readUInt32BE(20) !== 110)) {
    throw new Error('PNG resize produced unexpected dimensions');
  }
  if (['png_text', 'jpg_text'].includes(job) && !/CLUI/i.test(b.toString('utf8'))) {
    throw new Error('OCR output does not contain the fixture text');
  }
  return { bytes: b.length };
}

/** Follow page references rather than trusting PDF object order. */
export async function verifyPdfPages(files, qpdf) {
  const markers = [];
  for (const file of [...files].sort()) {
    await execFileAsync(qpdf, ['--check', file], { timeout: 15000 });
    const pages = await execFileAsync(qpdf, ['--show-pages', file], { timeout: 15000 });
    for (const match of pages.stdout.matchAll(/content:\s+(\d+) \d+ R/g)) {
      const content = await execFileAsync(qpdf, ['--show-object=' + match[1], '--filtered-stream-data', file], { timeout: 15000 });
      markers.push(content.stdout.match(/PAGE (\d+) TEXT/)?.[1]);
    }
  }
  if (markers.join(',') !== '1,2') throw new Error('Unexpected PDF page count or order');
}
