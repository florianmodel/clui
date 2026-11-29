import { spawn as nodeSpawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { getToolsDir } from '../paths.js';
import { MANAGED_PYTHON_TOOLS, UV_RUNTIME, type ManagedPythonTool } from './ManagedToolRegistry.js';
import { managedToolStore, type ManagedToolStore } from './ManagedToolStore.js';

const INSTALL_TIMEOUT_MS = 20 * 60_000;
const PACKAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const VERSION = /^[0-9][A-Za-z0-9.]{0,31}$/;
const PYTHON_VERSION = /^3\.\d{1,2}$/;
/**
 * Leading underscore: ManagedToolStore folder names must start with a letter
 * or digit, so this folder can never collide with a downloaded tool.
 */
const UV_HOME = '_uv';

type SpawnLike = typeof nodeSpawn;

export interface PythonToolInstallerOptions {
  spawn?: SpawnLike;
  tools?: readonly ManagedPythonTool[];
}

/**
 * Installs Python-based tools with CLUI's own pinned `uv`, entirely inside the
 * app's tools folder: uv downloads its own Python, creates one isolated
 * environment per tool, and links the tool's command into a single bin folder.
 * Nothing is installed into the user's system Python or home directory.
 */
export class PythonToolInstaller {
  private readonly home: string;
  private readonly spawn: SpawnLike;
  private readonly tools: readonly ManagedPythonTool[];
  private readonly active = new Map<string, ChildProcess>();
  private readonly canceled = new Set<string>();

  constructor(private readonly store: ManagedToolStore, toolsRoot: string, options: PythonToolInstallerOptions = {}) {
    this.home = path.join(toolsRoot, UV_HOME);
    this.spawn = options.spawn ?? nodeSpawn;
    this.tools = options.tools ?? MANAGED_PYTHON_TOOLS;
  }

  /** True when this machine can run the bundled uv. */
  canInstall(): boolean {
    return this.store.canInstall(UV_RUNTIME);
  }

  /** Folder holding the installed tools' commands. */
  binDir(): string {
    return path.join(this.home, 'bin');
  }

  /** Folders to put on PATH (empty until a Python tool is installed). */
  binDirs(): string[] {
    return this.tools.some((tool) => this.isInstalled(tool)) ? [this.binDir()] : [];
  }

  isInstalled(tool: ManagedPythonTool): boolean {
    try {
      fs.accessSync(path.join(this.binDir(), assertSafe(tool).binary), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  /** Abort an in-flight install started with the same key (uv download or uv itself). */
  cancel(key: string): boolean {
    const proc = this.active.get(key);
    if (proc) {
      this.canceled.add(key);
      try { proc.kill('SIGTERM'); } catch { /* already exited */ }
      return true;
    }
    return this.store.cancel(key);
  }

  /** Environment for uv: everything it writes stays under the tools folder. */
  private uvEnvironment(): NodeJS.ProcessEnv {
    const passthrough = ['HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'USER', 'LOGNAME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'SSL_CERT_FILE'];
    return {
      ...Object.fromEntries(passthrough.flatMap((key) => process.env[key] ? [[key, process.env[key] as string]] : [])),
      PATH: '/usr/bin:/bin',
      UV_TOOL_DIR: path.join(this.home, 'tools'),
      UV_TOOL_BIN_DIR: this.binDir(),
      UV_PYTHON_INSTALL_DIR: path.join(this.home, 'python'),
      UV_CACHE_DIR: path.join(this.home, 'cache'),
      // Never fall back to (or modify) anything outside the tools folder.
      UV_PYTHON_PREFERENCE: 'only-managed',
      UV_NO_MODIFY_PATH: '1',
      UV_NO_CONFIG: '1',
      UV_NO_PROGRESS: '1',
    };
  }

  /**
   * Install `tool` at its pinned version. `key` (usually the project id) lets
   * `cancel` reach this install. Returns the installed command's path.
   */
  async install(tool: ManagedPythonTool, key: string, onLog: (message: string) => void = () => {}, options: { force?: boolean } = {}): Promise<string> {
    assertSafe(tool);
    const command = path.join(this.binDir(), tool.binary);
    // `force` is a repair: the same pinned version is installed again.
    if (this.isInstalled(tool) && !options.force) return command;
    if (this.active.has(key)) throw new Error('An install for this tool is already running');

    const uv = await this.store.install(UV_RUNTIME, key, onLog);
    fs.mkdirSync(this.home, { recursive: true });

    onLog(`Installing ${tool.package} ${tool.version} (this downloads Python the first time)…`);
    const args = ['tool', 'install', ...(options.force ? ['--force'] : []), '--python', tool.python, `${tool.package}==${tool.version}`];
    const exitCode = await new Promise<number>((resolve, reject) => {
      const proc = this.spawn(uv, args, { env: this.uvEnvironment(), stdio: ['ignore', 'pipe', 'pipe'] });
      this.active.set(key, proc);
      const timer = setTimeout(() => {
        onLog('Install timed out.');
        try { proc.kill('SIGTERM'); } catch { /* already exited */ }
      }, INSTALL_TIMEOUT_MS);
      const forward = (data: Buffer) => {
        for (const raw of data.toString().split('\n')) {
          const line = raw.trim();
          // uv suggests editing the shell PATH; CLUI handles PATH itself.
          if (!line || /^warning: `/.test(line) || /is not on your PATH/.test(line)) continue;
          onLog(line);
        }
      };
      proc.stdout?.on('data', forward);
      proc.stderr?.on('data', forward);
      proc.on('error', (err) => { clearTimeout(timer); this.active.delete(key); reject(err); });
      proc.on('close', (code) => { clearTimeout(timer); this.active.delete(key); resolve(code ?? -1); });
    });

    if (this.canceled.delete(key)) throw new Error('Tool install canceled');
    if (exitCode !== 0) throw new Error(`uv could not install ${tool.package} (exit code ${exitCode})`);
    if (!this.isInstalled(tool)) throw new Error(`${tool.package} was installed but its ${tool.binary} command is missing`);
    return command;
  }
}

function assertSafe(tool: ManagedPythonTool): ManagedPythonTool {
  if (!PACKAGE_NAME.test(tool.package) || !VERSION.test(tool.version) || !PYTHON_VERSION.test(tool.python) || !PACKAGE_NAME.test(tool.binary)) {
    throw new Error('Managed Python tool has an unsafe name or version');
  }
  return tool;
}

let shared: PythonToolInstaller | null = null;

/** Process-wide installer rooted at the app's tools folder. */
export function pythonToolInstaller(): PythonToolInstaller {
  shared ??= new PythonToolInstaller(managedToolStore(), getToolsDir());
  return shared;
}
