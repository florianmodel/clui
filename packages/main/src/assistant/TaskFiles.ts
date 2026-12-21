import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

/** One file handed to the model for an "assistant" task. */
export type TaskAttachment =
  | { name: string; kind: 'text'; text: string; truncated: boolean }
  | { name: string; kind: 'pdf'; dataUrl: string }
  | { name: string; kind: 'image'; dataUrl: string };

export const MAX_TASK_FILES = 5;
/** Per file, as read from disk. */
export const MAX_TASK_FILE_BYTES = 15 * 1024 * 1024;
/** All files together, as sent. */
export const MAX_TASK_TOTAL_BYTES = 25 * 1024 * 1024;
/** Text from all files together. */
export const MAX_TASK_TEXT_CHARS = 200_000;

const PLAIN_TEXT = new Set(['.txt', '.text', '.md', '.markdown', '.csv', '.tsv', '.json', '.xml', '.yaml', '.yml', '.log', '.ics', '.vcf', '.eml', '.srt', '.vtt', '.tex']);
/** Converted to plain text with macOS's own `textutil`. */
const CONVERTIBLE = new Set(['.rtf', '.doc', '.docx', '.odt', '.html', '.htm', '.webarchive', '.wordml']);
const IMAGES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const TEXTUTIL = '/usr/bin/textutil';

export interface TaskFileDeps {
  platform?: NodeJS.Platform;
  /** Converts a document to plain text (textutil on macOS). */
  convertToText?: (file: string) => Promise<string>;
}

async function textutil(file: string): Promise<string> {
  const { stdout } = await execFileAsync(TEXTUTIL, ['-convert', 'txt', '-stdout', '--', file], {
    timeout: 20_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
  });
  return stdout;
}

/** What CLUI can read for a task, for the open dialog's filter. */
export function taskFileExtensions(platform: NodeJS.Platform = process.platform): string[] {
  const all = [...PLAIN_TEXT, ...(platform === 'darwin' ? CONVERTIBLE : []), '.pdf', ...Object.keys(IMAGES)];
  return all.map((ext) => ext.slice(1));
}

function cleanText(text: string): string {
  // NUL and other control characters (except tab and line breaks) carry no meaning here.
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

/**
 * Read the files the person picked in CLUI's own open dialog. Paths never come
 * from the renderer or the model. Only regular files of known kinds are read,
 * symlinks are judged by their target, and every size is bounded. Anything
 * CLUI cannot read is an error naming the file, never silently skipped.
 */
export async function readTaskFiles(paths: string[], deps: TaskFileDeps = {}): Promise<TaskAttachment[]> {
  const platform = deps.platform ?? process.platform;
  const convert = deps.convertToText ?? textutil;
  if (paths.length === 0) throw new Error('No files were chosen.');
  if (paths.length > MAX_TASK_FILES) throw new Error(`Please choose at most ${MAX_TASK_FILES} files.`);

  const attachments: TaskAttachment[] = [];
  let totalBytes = 0;
  let textBudget = MAX_TASK_TEXT_CHARS;
  for (const chosen of paths) {
    if (typeof chosen !== 'string' || !path.isAbsolute(chosen)) throw new Error('A chosen file could not be read.');
    const name = path.basename(chosen);
    let real: string;
    let size: number;
    try {
      real = fs.realpathSync(chosen);
      const stats = fs.statSync(real);
      if (!stats.isFile()) throw new Error('not a file');
      size = stats.size;
    } catch {
      throw new Error(`“${name}” could not be read. Choose files, not folders.`);
    }
    if (size > MAX_TASK_FILE_BYTES) throw new Error(`“${name}” is too large. Choose a file under ${MAX_TASK_FILE_BYTES / 1024 / 1024} MB.`);
    totalBytes += size;
    if (totalBytes > MAX_TASK_TOTAL_BYTES) throw new Error('These files are too large together. Choose fewer or smaller files.');

    // The kind is decided by the real file's extension, so a link cannot disguise one.
    const ext = path.extname(real).toLowerCase();
    if (ext === '.pdf') {
      attachments.push({ name, kind: 'pdf', dataUrl: `data:application/pdf;base64,${fs.readFileSync(real).toString('base64')}` });
    } else if (IMAGES[ext]) {
      attachments.push({ name, kind: 'image', dataUrl: `data:${IMAGES[ext]};base64,${fs.readFileSync(real).toString('base64')}` });
    } else if (PLAIN_TEXT.has(ext) || (platform === 'darwin' && CONVERTIBLE.has(ext))) {
      let text: string;
      try {
        text = PLAIN_TEXT.has(ext) ? fs.readFileSync(real, 'utf8') : await convert(real);
      } catch {
        throw new Error(`“${name}” could not be read.`);
      }
      text = cleanText(text).trim();
      if (!text) throw new Error(`“${name}” has no text CLUI can read.`);
      if (textBudget <= 0) throw new Error('These files contain too much text together. Choose fewer files.');
      const truncated = text.length > textBudget;
      if (truncated) text = text.slice(0, textBudget);
      textBudget -= text.length;
      attachments.push({ name, kind: 'text', text, truncated });
    } else {
      throw new Error(`CLUI can’t read “${name}” yet. Choose a document, a PDF, or a picture.`);
    }
  }
  return attachments;
}
