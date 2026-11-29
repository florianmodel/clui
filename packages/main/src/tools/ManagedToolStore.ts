import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { getToolsDir } from '../paths.js';
import { MANAGED_TOOLS, currentToolTarget, type ManagedToolEntry, type ToolTarget } from './ManagedToolRegistry.js';
import { assertNativeExecutable, extractToolBinary } from './ToolArchive.js';
import { downloadPinnedAsset } from './ToolDownloader.js';

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export interface ManagedToolStoreOptions {
  target?: ToolTarget | null;
  fetcher?: typeof fetch;
  entries?: readonly ManagedToolEntry[];
}

/**
 * App-owned folder of downloaded tools: `<root>/<name>/<version>/<binary>`.
 *
 * A tool only ever appears at its final path after its download matched the
 * pinned size and SHA-256 and passed the executable-format check.
 */
export class ManagedToolStore {
  private readonly target: ToolTarget | null;
  private readonly fetcher: typeof fetch;
  private readonly entries: readonly ManagedToolEntry[];
  private readonly active = new Map<string, AbortController>();

  constructor(private readonly root: string, options: ManagedToolStoreOptions = {}) {
    this.target = options.target === undefined ? currentToolTarget() : options.target;
    this.fetcher = options.fetcher ?? fetch;
    this.entries = options.entries ?? MANAGED_TOOLS;
  }

  /** True when this machine can download `entry`. */
  canInstall(entry: ManagedToolEntry): boolean {
    return this.target !== null && !!entry.assets[this.target];
  }

  /** True when any managed tool is offered on this machine. */
  isSupportedPlatform(): boolean {
    return this.entries.some((entry) => this.canInstall(entry));
  }

  binaryPath(entry: ManagedToolEntry): string {
    for (const segment of [entry.name, entry.version, entry.binary]) {
      if (!SAFE_SEGMENT.test(segment) || segment === '.' || segment === '..') {
        throw new Error('Managed tool has an unsafe name');
      }
    }
    const resolved = path.resolve(this.root, entry.name, entry.version, entry.binary);
    if (!resolved.startsWith(path.resolve(this.root) + path.sep)) throw new Error('Managed tool path escapes the tools folder');
    return resolved;
  }

  isInstalled(entry: ManagedToolEntry): boolean {
    try {
      fs.accessSync(this.binaryPath(entry), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  /** Folders to put on PATH: one per installed tool at its pinned version. */
  binDirs(): string[] {
    return this.entries.filter((entry) => this.isInstalled(entry)).map((entry) => path.dirname(this.binaryPath(entry)));
  }

  /** Abort an in-flight download started with the same key. */
  cancel(key: string): boolean {
    const controller = this.active.get(key);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  /**
   * Download, verify and install `entry`. Returns the installed binary path.
   * `key` (usually the project id) lets `cancel` reach this download.
   */
  async install(entry: ManagedToolEntry, key: string, onLog: (message: string) => void = () => {}, options: { force?: boolean } = {}): Promise<string> {
    const asset = this.target ? entry.assets[this.target] : undefined;
    if (!this.target || !asset) throw new Error(`${entry.binary} cannot be downloaded for this computer`);
    const destination = this.binaryPath(entry);
    // `force` is a repair: the same pinned, verified download replaces the file.
    if (this.isInstalled(entry) && !options.force) return destination;
    if (this.active.has(key)) throw new Error('A download for this tool is already running');

    const controller = new AbortController();
    this.active.set(key, controller);
    try {
      const megabytes = (asset.size / (1024 * 1024)).toFixed(1);
      onLog(`Downloading ${entry.binary} ${entry.version} (${megabytes} MB)…`);
      let lastTenth = 0;
      const data = await downloadPinnedAsset(asset, controller.signal, (received, total) => {
        const tenth = Math.floor((received / total) * 10);
        if (tenth > lastTenth && tenth < 10) { lastTenth = tenth; onLog(`Downloading ${entry.binary}… ${tenth * 10}%`); }
      }, this.fetcher);
      onLog('Download verified ✓');

      const binary = await extractToolBinary(data, asset.format, entry.binary);
      assertNativeExecutable(binary, this.target);
      if (controller.signal.aborted) throw new Error('Tool download canceled');

      const directory = path.dirname(destination);
      fs.mkdirSync(directory, { recursive: true });
      const partial = path.join(directory, `.partial-${randomUUID()}`);
      try {
        fs.writeFileSync(partial, binary, { mode: 0o755, flag: 'wx' });
        fs.chmodSync(partial, 0o755);
        fs.renameSync(partial, destination);
      } finally {
        fs.rmSync(partial, { force: true });
      }
      return destination;
    } catch (err: unknown) {
      // An aborted fetch surfaces as a generic AbortError; callers need to tell
      // a user cancel apart from a failed download.
      if (controller.signal.aborted) throw new Error('Tool download canceled');
      throw err;
    } finally {
      this.active.delete(key);
    }
  }
}

let shared: ManagedToolStore | null = null;

/** Process-wide store rooted at the app's tools folder. */
export function managedToolStore(): ManagedToolStore {
  shared ??= new ManagedToolStore(getToolsDir());
  return shared;
}
