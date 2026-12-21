import * as fs from 'fs';
import * as path from 'path';
import { pipeline } from 'stream/promises';

/** Every regular file below `dir`, recursively. Symlinks are skipped. */
export function listFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(fullPath));
    else if (entry.isFile()) files.push(fullPath);
  }
  return files;
}

/** Async variant for walking a private run directory on the main process. */
export async function listFilesAsync(dir: string, signal?: AbortSignal): Promise<string[]> {
  const files: string[] = [];
  const pendingDirs = [dir];
  while (pendingDirs.length > 0) {
    signal?.throwIfAborted();
    const currentDir = pendingDirs.pop()!;
    for (const entry of await fs.promises.readdir(currentDir, { withFileTypes: true })) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) pendingDirs.push(fullPath);
      else if (entry.isFile()) files.push(fullPath);
    }
  }
  return files;
}

function destinationName(fileName: string, n: number): string {
  if (n === 1) return fileName;
  const ext = path.extname(fileName);
  const stem = fileName.slice(0, fileName.length - ext.length);
  return `${stem} ${n}${ext}`;
}

/** Claim a free name using an exclusive filesystem operation. */
export async function writeUnique(
  dir: string,
  fileName: string,
  write: (destination: string) => Promise<void>,
  signal?: AbortSignal,
): Promise<string> {
  for (let n = 1; ; n++) {
    signal?.throwIfAborted();
    const destination = path.join(dir, destinationName(fileName, n));
    try {
      await write(destination);
      return destination;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

/**
 * The destination belongs to the caller's private staging directory. Input
 * picks can be links to regular files, while links made by a tool are refused.
 */
export async function copyRegularFile(
  source: string,
  destination: string,
  signal?: AbortSignal,
  allowSymlink = false,
): Promise<void> {
  signal?.throwIfAborted();
  if (!allowSymlink && !(await fs.promises.lstat(source)).isFile()) {
    throw new Error(`Not a regular result file: ${path.basename(source)}`);
  }
  const flags = fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | (allowSymlink ? 0 : fs.constants.O_NOFOLLOW);
  const file = await fs.promises.open(source, flags);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error(`Not a regular file: ${path.basename(source)}`);
    signal?.throwIfAborted();
    await pipeline(
      file.createReadStream(),
      fs.createWriteStream(destination, { flags: 'wx', mode: stat.mode & 0o777 }),
      { signal },
    );
  } finally {
    await file.close();
  }
}

/** Main-owned state retained with a pending save. Never accepted over IPC. */
export interface DeliveryLocation {
  sourceRoot: string;
  tree?: boolean;
  destinationRoot?: string;
  folder?: string;
}

async function destinationFor(source: string, destination: string, location?: DeliveryLocation): Promise<string> {
  if (!location) return destination;
  const relative = path.relative(location.sourceRoot, source);
  if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) {
    throw new Error('Result is outside its private folder.');
  }
  const parts = relative.split(path.sep);
  const root = await fs.promises.realpath(location.sourceRoot);
  if (await fs.promises.realpath(source) !== path.join(root, ...parts)) {
    throw new Error('A result changed. Saving stopped.');
  }
  if (parts.length === 1 && !location.tree) return destination;
  const base = await fs.promises.realpath(destination);
  if (location.destinationRoot !== base || !location.folder) {
    location.folder = await fs.promises.mkdtemp(path.join(base, 'CLUI results '));
    location.destinationRoot = base;
  }
  if (!(await fs.promises.lstat(location.folder)).isDirectory() ||
      await fs.promises.realpath(location.folder) !== location.folder ||
      path.dirname(location.folder) !== base) throw new Error('The result folder changed.');
  let current = location.folder;
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part);
    try { await fs.promises.mkdir(current); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    if (!(await fs.promises.lstat(current)).isDirectory() || await fs.promises.realpath(current) !== current) {
      throw new Error('A result folder changed.');
    }
  }
  return current;
}

/**
 * Stream each result into a private file on the destination volume before
 * publishing it. Linking the completed file claims its final name without
 * replacing a concurrent writer. On volumes without links, an exclusive copy
 * commits the already staged file.
 */
export async function deliverFiles(
  sources: string[],
  destinationDir: string,
  signal?: AbortSignal,
  onProgress?: (completed: number, total: number) => void,
  location?: DeliveryLocation,
): Promise<{ delivered: string[]; remaining: string[]; error?: string }> {
  const delivered: string[] = [];
  let stagingDir: string | undefined;
  try {
    signal?.throwIfAborted();
    onProgress?.(0, sources.length);
    if (sources.length === 0) return { delivered, remaining: [] };
    await fs.promises.mkdir(destinationDir, { recursive: true });
    stagingDir = await fs.promises.mkdtemp(path.join(destinationDir, '.clui-save-'));
    if (location && sources.some(source => path.dirname(path.relative(location.sourceRoot, source)) !== '.')) location.tree = true;

    for (const source of sources) {
      const target = await destinationFor(source, destinationDir, location);
      const stagedFile = path.join(stagingDir, String(delivered.length));
      await copyRegularFile(source, stagedFile, signal);
      const saved = await writeUnique(target, path.basename(source), async (destination) => {
        try {
          await fs.promises.link(stagedFile, destination);
        } catch (error) {
          if (!['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) {
            throw error;
          }
          signal?.throwIfAborted();
          await fs.promises.copyFile(stagedFile, destination, fs.constants.COPYFILE_EXCL);
        }
      }, signal);
      delivered.push(saved);
      await fs.promises.unlink(stagedFile);
      onProgress?.(delivered.length, sources.length);
    }
    return { delivered, remaining: [] };
  } catch (error) {
    const remaining = sources.slice(delivered.length);
    return { delivered, remaining, error: signal?.aborted ? 'Saving canceled.' : error instanceof Error ? error.message : String(error) };
  } finally {
    if (stagingDir) await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}
