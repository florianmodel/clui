import { spawn as nodeSpawn, type ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { getToolsDir } from '../paths.js';
import {
  MANAGED_NODE_TOOLS,
  NODE_RUNTIME,
  currentToolTarget,
  type ManagedNodeTool,
  type ManagedRuntime,
  type ToolTarget,
} from './ManagedToolRegistry.js';
import { assertNativeExecutable, assertSafeRelativePath, extractTarFiles } from './ToolArchive.js';
import { downloadPinnedAsset } from './ToolDownloader.js';

const INSTALL_TIMEOUT_MS = 10 * 60_000;
/** npm package names: optional `@scope/`, lowercase, no path tricks. */
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]{0,63}\/)?[a-z0-9][a-z0-9._-]{0,127}$/;
/** Exact versions only: never a range, tag, URL, or git reference. */
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.]{1,32})?$/;
const BINARY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/**
 * Leading underscore: ManagedToolStore folder names must start with a letter
 * or digit, so this folder can never collide with a downloaded tool.
 */
const NODE_HOME = '_node';
const NPM_REGISTRY = 'https://registry.npmjs.org/';
/** The Node archive has ~6,000 entries (headers, docs, npm); npm itself ~2,400 files. */
const MAX_RUNTIME_ENTRIES = 12_000;
const MAX_RUNTIME_FILES = 6_000;
const NPM_PREFIX = 'lib/node_modules/npm/';

type SpawnLike = typeof nodeSpawn;
type FetchLike = typeof fetch;

export interface NodeToolInstallerOptions {
  spawn?: SpawnLike;
  fetcher?: FetchLike;
  target?: ToolTarget | null;
  runtime?: ManagedRuntime;
  tools?: readonly ManagedNodeTool[];
}

/**
 * Installs Node-based tools with CLUI's own pinned Node.js runtime, entirely
 * inside `<tools>/_node`:
 *
 *   runtime/<version>/bin/node                  the pinned node binary
 *   runtime/<version>/lib/node_modules/npm/     the npm that ships with it
 *   prefix/                                     npm's global prefix (packages + links)
 *   bin/<command>                               CLUI's launchers (what lands on PATH)
 *   home/, cache/, tmp/, logs/                  npm's HOME, cache, temp and logs
 *
 * npm runs with an allowlisted environment, a fake HOME, no user or global
 * npmrc, and lifecycle scripts off (`--ignore-scripts`): an install never runs
 * code from the package or its dependencies. Nothing is written to the
 * person's home folder or any global npm location.
 */
export class NodeToolInstaller {
  private readonly home: string;
  private readonly spawn: SpawnLike;
  private readonly fetcher: FetchLike;
  private readonly target: ToolTarget | null;
  private readonly runtime: ManagedRuntime;
  private readonly tools: readonly ManagedNodeTool[];
  private readonly activeProcs = new Map<string, ChildProcess>();
  private readonly activeDownloads = new Map<string, AbortController>();
  private readonly canceled = new Set<string>();

  constructor(toolsRoot: string, options: NodeToolInstallerOptions = {}) {
    this.home = path.join(toolsRoot, NODE_HOME);
    this.spawn = options.spawn ?? nodeSpawn;
    this.fetcher = options.fetcher ?? fetch;
    this.target = options.target === undefined ? currentToolTarget() : options.target;
    this.runtime = options.runtime ?? NODE_RUNTIME;
    this.tools = options.tools ?? MANAGED_NODE_TOOLS;
    if (!VERSION.test(this.runtime.version)) throw new Error('Managed Node runtime has an unsafe version');
  }

  /** True when this machine can run the pinned Node runtime. */
  canInstall(): boolean {
    return this.target !== null && !!this.runtime.assets[this.target];
  }

  /** Folder holding CLUI's launchers for installed Node tools. */
  binDir(): string {
    return path.join(this.home, 'bin');
  }

  /** Folders to put on PATH (empty until a Node tool is installed). Node itself is never put on PATH. */
  binDirs(): string[] {
    return this.tools.some((tool) => this.isInstalled(tool)) ? [this.binDir()] : [];
  }

  runtimeDir(): string {
    return path.join(this.home, 'runtime', this.runtime.version);
  }

  nodePath(): string {
    return path.join(this.runtimeDir(), 'bin', 'node');
  }

  private npmCli(): string {
    return path.join(this.runtimeDir(), NPM_PREFIX, 'bin', 'npm-cli.js');
  }

  private prefix(): string {
    return path.join(this.home, 'prefix');
  }

  isRuntimeInstalled(): boolean {
    try {
      fs.accessSync(this.nodePath(), fs.constants.X_OK);
      fs.accessSync(this.npmCli(), fs.constants.R_OK);
      return true;
    } catch {
      return false;
    }
  }

  isInstalled(tool: ManagedNodeTool): boolean {
    try {
      fs.accessSync(path.join(this.binDir(), assertSafe(tool).binary), fs.constants.X_OK);
      return this.isRuntimeInstalled();
    } catch {
      return false;
    }
  }

  /** Abort an in-flight install started with the same key (runtime download or npm). */
  cancel(key: string): boolean {
    const download = this.activeDownloads.get(key);
    if (download) {
      download.abort();
      return true;
    }
    const proc = this.activeProcs.get(key);
    if (proc) {
      this.canceled.add(key);
      try { proc.kill('SIGTERM'); } catch { /* already exited */ }
      return true;
    }
    return false;
  }

  /**
   * Download the pinned Node archive, check size and SHA-256, and write only
   * `bin/node` and npm's files into a staging folder that is renamed into
   * place once everything is in. Returns the node binary's path.
   */
  async installRuntime(key: string, onLog: (message: string) => void = () => {}, options: { force?: boolean } = {}): Promise<string> {
    const asset = this.target ? this.runtime.assets[this.target] : undefined;
    if (!this.target || !asset) throw new Error('Node.js cannot be downloaded for this computer');
    if (this.isRuntimeInstalled() && !options.force) return this.nodePath();
    if (this.activeDownloads.has(key)) throw new Error('A download for this tool is already running');
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(asset.root)) throw new Error('Managed Node runtime has an unsafe archive folder');

    const controller = new AbortController();
    this.activeDownloads.set(key, controller);
    const runtimeParent = path.dirname(this.runtimeDir());
    const staging = path.join(runtimeParent, `.partial-${randomUUID()}`);
    try {
      onLog(`Downloading Node.js ${this.runtime.version} (${(asset.size / (1024 * 1024)).toFixed(1)} MB)…`);
      let lastTenth = 0;
      const data = await downloadPinnedAsset(asset, controller.signal, (received, total) => {
        const tenth = Math.floor((received / total) * 10);
        if (tenth > lastTenth && tenth < 10) { lastTenth = tenth; onLog(`Downloading Node.js… ${tenth * 10}%`); }
      }, this.fetcher);
      onLog('Download verified ✓');

      const root = `${asset.root}/`;
      const files = extractTarFiles(data, {
        maxEntries: MAX_RUNTIME_ENTRIES,
        maxFiles: MAX_RUNTIME_FILES,
        select: (entryPath) => {
          if (entryPath === `${root}bin/node`) return 'bin/node';
          if (entryPath.startsWith(`${root}${NPM_PREFIX}`) && entryPath.length > root.length + NPM_PREFIX.length) {
            return entryPath.slice(root.length);
          }
          return null;
        },
      });
      const node = files.find((file) => file.path === 'bin/node');
      if (!node) throw new Error('The Node.js download does not contain node');
      if (!files.some((file) => file.path === `${NPM_PREFIX}bin/npm-cli.js`)) throw new Error('The Node.js download does not contain npm');
      assertNativeExecutable(node.data, this.target);
      if (controller.signal.aborted) throw new Error('Tool download canceled');

      fs.mkdirSync(staging, { recursive: true });
      const stagingRoot = path.resolve(staging) + path.sep;
      for (const file of files) {
        const destination = path.resolve(staging, assertSafeRelativePath(file.path));
        if (!destination.startsWith(stagingRoot)) throw new Error('Archive path escapes the runtime folder');
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        // Only node is executable; npm's files are run through node.
        const mode = file.path === 'bin/node' ? 0o755 : 0o644;
        fs.writeFileSync(destination, file.data, { mode, flag: 'wx' });
        fs.chmodSync(destination, mode);
      }
      if (controller.signal.aborted) throw new Error('Tool download canceled');
      fs.rmSync(this.runtimeDir(), { recursive: true, force: true });
      fs.renameSync(staging, this.runtimeDir());
      return this.nodePath();
    } catch (err: unknown) {
      if (controller.signal.aborted) throw new Error('Tool download canceled');
      throw err;
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
      this.activeDownloads.delete(key);
    }
  }

  /** Environment for npm: an allowlist, with HOME, cache, config and logs inside the tools folder. */
  private npmEnvironment(): NodeJS.ProcessEnv {
    const passthrough = ['LANG', 'LC_ALL', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS'];
    return {
      ...Object.fromEntries(passthrough.flatMap((key) => process.env[key] ? [[key, process.env[key] as string]] : [])),
      PATH: `${path.dirname(this.nodePath())}:/usr/bin:/bin`,
      HOME: path.join(this.home, 'home'),
      TMPDIR: path.join(this.home, 'tmp'),
      // Two empty files CLUI owns: npm never reads ~/.npmrc or a global npmrc.
      npm_config_userconfig: path.join(this.home, 'npmrc-user'),
      npm_config_globalconfig: path.join(this.home, 'npmrc-global'),
      npm_config_prefix: this.prefix(),
      npm_config_cache: path.join(this.home, 'cache'),
      npm_config_logs_dir: path.join(this.home, 'logs'),
      npm_config_registry: NPM_REGISTRY,
      npm_config_ignore_scripts: 'true',
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
      npm_config_audit: 'false',
      npm_config_strict_ssl: 'true',
      npm_config_progress: 'false',
    };
  }

  /**
   * Install `tool` at its pinned version (and the Node runtime first, if
   * needed). `key` (usually the project id) lets `cancel` reach this install.
   * Returns the launcher's path.
   */
  async install(tool: ManagedNodeTool, key: string, onLog: (message: string) => void = () => {}, options: { force?: boolean } = {}): Promise<string> {
    assertSafe(tool);
    const launcher = path.join(this.binDir(), tool.binary);
    // `force` is a repair: the runtime and the same pinned version are put back.
    if (this.isInstalled(tool) && !options.force) return launcher;
    if (this.activeProcs.has(key)) throw new Error('An install for this tool is already running');

    const node = await this.installRuntime(key, onLog, { force: options.force });
    for (const dir of ['home', 'cache', 'tmp', 'logs', 'prefix', 'bin']) fs.mkdirSync(path.join(this.home, dir), { recursive: true });
    for (const config of ['npmrc-user', 'npmrc-global']) fs.writeFileSync(path.join(this.home, config), '', { mode: 0o644 });

    const packageDir = this.packageDir(tool);
    if (options.force) fs.rmSync(packageDir, { recursive: true, force: true });

    onLog(`Installing ${tool.package} ${tool.version}…`);
    const args = [
      this.npmCli(), 'install', '--global', '--prefix', this.prefix(),
      '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier',
      '--registry', NPM_REGISTRY,
      `${tool.package}@${tool.version}`,
    ];
    const exitCode = await new Promise<number>((resolve, reject) => {
      const proc = this.spawn(node, args, { env: this.npmEnvironment(), cwd: this.home, stdio: ['ignore', 'pipe', 'pipe'] });
      this.activeProcs.set(key, proc);
      const timer = setTimeout(() => {
        onLog('Install timed out.');
        try { proc.kill('SIGTERM'); } catch { /* already exited */ }
      }, INSTALL_TIMEOUT_MS);
      const forward = (data: Buffer) => {
        for (const raw of data.toString().split('\n')) {
          const line = raw.trim();
          if (line) onLog(line);
        }
      };
      proc.stdout?.on('data', forward);
      proc.stderr?.on('data', forward);
      proc.on('error', (err) => { clearTimeout(timer); this.activeProcs.delete(key); reject(err); });
      proc.on('close', (code) => { clearTimeout(timer); this.activeProcs.delete(key); resolve(code ?? -1); });
    });

    if (this.canceled.delete(key)) throw new Error('Tool install canceled');
    if (exitCode !== 0) throw new Error(`npm could not install ${tool.package} (exit code ${exitCode})`);
    this.writeLauncher(tool);
    if (!this.isInstalled(tool)) throw new Error(`${tool.package} was installed but its ${tool.binary} command is missing`);
    return launcher;
  }

  private packageDir(tool: ManagedNodeTool): string {
    const prefix = path.resolve(this.prefix(), 'lib', 'node_modules');
    const dir = path.resolve(prefix, tool.package);
    if (!dir.startsWith(prefix + path.sep)) throw new Error('Managed Node tool path escapes the tools folder');
    return dir;
  }

  /**
   * The command on PATH is a small launcher CLUI writes itself: it starts the
   * package's script with the pinned node by absolute path, so neither the
   * person's own `node` nor a `#!/usr/bin/env node` lookup is involved, and
   * node never has to be on PATH.
   */
  private writeLauncher(tool: ManagedNodeTool): void {
    const link = path.join(this.prefix(), 'bin', tool.binary);
    let script: string;
    try {
      script = fs.realpathSync(link);
    } catch {
      throw new Error(`${tool.package} was installed but its ${tool.binary} command is missing`);
    }
    const packageDir = fs.realpathSync(this.packageDir(tool));
    if (!script.startsWith(packageDir + path.sep)) throw new Error(`${tool.package}'s ${tool.binary} command points outside the package`);

    const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
    const body = `#!/bin/sh\n# Written by CLUI: runs ${tool.package} ${tool.version} with CLUI's own Node.js.\nexec ${quote(this.nodePath())} ${quote(script)} "$@"\n`;
    const destination = path.join(this.binDir(), tool.binary);
    const partial = path.join(this.binDir(), `.partial-${randomUUID()}`);
    try {
      fs.writeFileSync(partial, body, { mode: 0o755, flag: 'wx' });
      fs.chmodSync(partial, 0o755);
      fs.renameSync(partial, destination);
    } finally {
      fs.rmSync(partial, { force: true });
    }
  }
}

function assertSafe(tool: ManagedNodeTool): ManagedNodeTool {
  if (!PACKAGE_NAME.test(tool.package) || !VERSION.test(tool.version) || !BINARY.test(tool.binary)) {
    throw new Error('Managed Node tool has an unsafe name or version');
  }
  return tool;
}

let shared: NodeToolInstaller | null = null;

/** Process-wide installer rooted at the app's tools folder. */
export function nodeToolInstaller(): NodeToolInstaller {
  shared ??= new NodeToolInstaller(getToolsDir());
  return shared;
}
