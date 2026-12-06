import * as fs from 'fs';
import * as path from 'path';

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

/** `name.ext`, then `name 2.ext`, `name 3.ext`, … — the first that doesn't exist yet. */
export function uniqueDestination(dir: string, fileName: string): string {
  const ext = path.extname(fileName);
  const stem = fileName.slice(0, fileName.length - ext.length);
  let candidate = path.join(dir, fileName);
  for (let n = 2; fs.existsSync(candidate); n++) {
    candidate = path.join(dir, `${stem} ${n}${ext}`);
  }
  return candidate;
}

/**
 * Copy what a run wrote into its private output folder to the folder the
 * person chose. Existing files are never overwritten (a new name is picked),
 * and only the files this run produced are returned, so the result screen
 * never confuses old files in that folder with new ones.
 */
export function deliverOutputs(sources: string[], destinationDir: string): string[] {
  if (sources.length === 0) return [];
  fs.mkdirSync(destinationDir, { recursive: true });
  return sources.map((src) => {
    const dest = uniqueDestination(destinationDir, path.basename(src));
    fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
    return dest;
  });
}
