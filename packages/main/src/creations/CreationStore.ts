import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { Creation } from '@gui-bridge/shared';
import { cleanCreationTitle, displayCreationTitle } from './CreationTitle.js';

/** Creation ids are UUIDs minted here; nothing else is ever joined onto the root. */
export const CREATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const MAX_CREATION_BYTES = 1024 * 1024;
const PAGE_FILE = 'index.html';
const META_FILE = 'meta.json';

/**
 * A made page may run its own inline script and styles, but can load or send
 * nothing over the network: no remote scripts, images, fonts, requests or
 * form posts. It is model output, so it is boxed in before it is written.
 */
export const CREATION_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'";

const cleanTitle = cleanCreationTitle;

/**
 * Turn a model's reply into the page that is saved. Model output is untrusted:
 * it must be one complete HTML document of bounded size, and the network
 * lock-down is placed ahead of everything the model wrote.
 */
export function prepareCreationPage(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('Nothing was made. Please try again.');
  const lower = raw.toLowerCase();
  const doctype = lower.indexOf('<!doctype html');
  const open = lower.indexOf('<html');
  const start = doctype !== -1 && (open === -1 || doctype < open) ? doctype : open;
  const close = lower.lastIndexOf('</html>');
  if (start === -1 || close <= start) throw new Error('It came out unfinished. Please try again.');

  let body = raw.slice(start, close + '</html>'.length);
  if (body.toLowerCase().startsWith('<!doctype')) body = body.slice(body.indexOf('>') + 1);
  const page = `<!doctype html>\n<meta http-equiv="Content-Security-Policy" content="${CREATION_CSP}">\n${body.trimStart()}\n`;
  if (Buffer.byteLength(page, 'utf8') > MAX_CREATION_BYTES) throw new Error('It came out too large to keep. Try asking for something simpler.');
  return page;
}

/**
 * Things CLUI made for the person, one folder each:
 * `<root>/<uuid>/index.html` plus `meta.json`.
 */
export class CreationStore {
  constructor(private readonly root: string) {}

  /** Folder of one creation. Rejects anything that is not an id minted here. */
  dirFor(id: unknown): string {
    if (typeof id !== 'string' || !CREATION_ID_PATTERN.test(id)) throw new Error('Unknown item.');
    const root = path.resolve(this.root);
    const dir = path.resolve(root, id);
    if (!dir.startsWith(root + path.sep)) throw new Error('Unknown item.');
    return dir;
  }

  /** The page of an existing creation. */
  pageFor(id: unknown): string {
    const file = path.join(this.dirFor(id), PAGE_FILE);
    if (!fs.existsSync(file)) throw new Error('That item is no longer there.');
    return file;
  }

  save(input: { title: string; page: string }): Creation {
    const creation: Creation = {
      id: randomUUID(),
      title: cleanTitle(input.title) || 'Untitled',
      createdAt: new Date().toISOString(),
    };
    const dir = this.dirFor(creation.id);
    // Written under a temporary name first, so a half-written item is never listed.
    const staging = `${dir}.tmp`;
    fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
    try {
      fs.writeFileSync(path.join(staging, PAGE_FILE), input.page, { mode: 0o600 });
      fs.writeFileSync(path.join(staging, META_FILE), JSON.stringify(creation), { mode: 0o600 });
      fs.renameSync(staging, dir);
    } catch (error) {
      fs.rmSync(staging, { recursive: true, force: true });
      throw error;
    }
    return creation;
  }

  /** Renames one creation. The id is checked; the title is cleaned and must be 1-80 characters. */
  rename(id: unknown, title: unknown): Creation {
    const dir = this.dirFor(id);
    const clean = cleanTitle(title);
    if (!clean) throw new Error('Please enter a name.');
    const file = path.join(dir, META_FILE);
    if (!fs.existsSync(path.join(dir, PAGE_FILE))) throw new Error('That item is no longer there.');
    let meta: Record<string, unknown> = {};
    try {
      meta = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      // A damaged record is replaced below.
    }
    const createdAt = typeof meta.createdAt === 'string' && !Number.isNaN(Date.parse(meta.createdAt))
      ? new Date(meta.createdAt).toISOString()
      : new Date(0).toISOString();
    const creation: Creation = { id: path.basename(dir), title: clean, createdAt };
    const staging = `${file}.tmp`;
    try {
      fs.writeFileSync(staging, JSON.stringify(creation), { mode: 0o600 });
      fs.renameSync(staging, file);
    } catch (error) {
      fs.rmSync(staging, { force: true });
      throw error;
    }
    return creation;
  }

  /** Newest first. Folders that do not look like ours are ignored. */
  list(): Creation[] {
    let names: string[];
    try {
      names = fs.readdirSync(this.root);
    } catch {
      return [];
    }
    const items: Creation[] = [];
    for (const name of names) {
      if (!CREATION_ID_PATTERN.test(name)) continue;
      try {
        const dir = this.dirFor(name);
        if (!fs.existsSync(path.join(dir, PAGE_FILE))) continue;
        const meta = JSON.parse(fs.readFileSync(path.join(dir, META_FILE), 'utf8')) as Record<string, unknown>;
        const createdAt = typeof meta.createdAt === 'string' && !Number.isNaN(Date.parse(meta.createdAt))
          ? new Date(meta.createdAt).toISOString()
          : new Date(0).toISOString();
        // The id always comes from the folder name, never from the file.
        items.push({ id: name, title: displayCreationTitle(meta.title, () => fs.readFileSync(path.join(dir, PAGE_FILE), 'utf8')), createdAt });
      } catch {
        // Unreadable entries are skipped.
      }
    }
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}
