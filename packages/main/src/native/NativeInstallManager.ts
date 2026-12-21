import { execFile, spawn, type ChildProcess } from 'child_process';
import { promisify } from 'util';
import type { KnownToolEntry, NativeInstall } from './KnownToolRegistry.js';
import type { LogCallback } from '../docker/DockerManager.js';
import { executableSearchPath, resolveExecutable } from '../runtime/SystemPath.js';

const execFileAsync = promisify(execFile);

export type PackageManager = 'brew' | 'apt' | 'pip' | 'npm' | 'cargo';

/** Default ceiling for a single package-manager invocation. */
const INSTALL_TIMEOUT_MS = 15 * 60_000;

export interface InstallResult {
  ok: boolean;
  error?: string;
}

export interface BinaryCheck {
  installed: boolean;
  path?: string;
  version?: string;
}

export interface Capabilities {
  hasDocker: boolean;
  hasHomebrew: boolean;
  hasPip: boolean;
  hasNpm: boolean;
  hasCargo: boolean;
  platform: string;
}

export class NativeInstallManager {
  /** In-flight install processes keyed by project id, so cancel can reach them. */
  private activeInstalls = new Map<string, ChildProcess>();

  /** Every running install, including those started without a project id. */
  private runningProcesses = new Set<ChildProcess>();

  /** Terminate every in-flight install, for use at quit. */
  cancelAll(): void {
    for (const proc of this.runningProcesses) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // Already exited.
      }
    }
  }

  /** Abort an in-flight install for the given project. Returns true if one was running. */
  cancel(projectId: string): boolean {
    const proc = this.activeInstalls.get(projectId);
    if (!proc) return false;
    try {
      proc.kill('SIGTERM');
    } catch {
      // Already exited.
    }
    return true;
  }

  /** Check if a binary is on PATH and optionally capture its version. */
  async isInstalled(binary: string, versionArgs = ['--version'], signal?: AbortSignal): Promise<BinaryCheck> {
    signal?.throwIfAborted();
    try {
      const binPath = await this.which(binary);
      signal?.throwIfAborted();
      if (!binPath) return { installed: false };

      try {
        const { stdout: ver } = await execFileAsync(binPath, versionArgs, {
          timeout: 15_000,
          signal,
          env: { ...process.env, PATH: executableSearchPath() },
        });
        signal?.throwIfAborted();
        return { installed: true, path: binPath, version: ver.trim().split('\n')[0] || undefined };
      } catch {
        signal?.throwIfAborted();
        return { installed: true, path: binPath };
      }
    } catch {
      signal?.throwIfAborted();
      return { installed: false };
    }
  }

  /** Detect which package managers are available on this system. */
  async detectCapabilities(): Promise<Capabilities> {
    const [docker, brew, pip, npm, cargo] = await Promise.all([
      this.which('docker'),
      this.which('brew'),
      this.whichAny(['pip3', 'pip']),
      this.which('npm'),
      this.which('cargo'),
    ]);

    return {
      hasDocker: !!docker,
      hasHomebrew: !!brew,
      hasPip: !!pip,
      hasNpm: !!npm,
      hasCargo: !!cargo,
      platform: process.platform,
    };
  }

  /** Pick the best available package manager for the given entry. */
  async pickPackageManager(install: NativeInstall): Promise<PackageManager | null> {
    const caps = await this.detectCapabilities();

    // Priority: brew (Mac) > pip > npm > cargo.
    // apt is deliberately excluded: installing it would require non-interactive
    // sudo from a GUI context, which either fails or silently root-installs.
    if (install.brew && caps.hasHomebrew) return 'brew';
    if (install.pip && caps.hasPip) return 'pip';
    if (install.npm && caps.hasNpm) return 'npm';
    if (install.cargo && caps.hasCargo) return 'cargo';
    return null;
  }

  /**
   * Install a known tool using the best available package manager.
   * Streams install output line-by-line via onLog.
   *
   * `projectId` (optional) enables cancellation via cancel().
   */
  async install(
    entry: KnownToolEntry,
    onLog: LogCallback,
    projectId?: string,
    onProgress?: (pct: number) => void,
    options: { reinstall?: boolean } = {},
  ): Promise<InstallResult> {
    const pm = await this.pickPackageManager(entry.install);
    if (!pm) {
      return {
        ok: false,
        error: `No supported package manager found. Install Homebrew (macOS), pip, npm, or cargo first.`,
      };
    }

    const cmd = await this.buildInstallCommand(pm, entry.install, !!options.reinstall);
    onLog('system', `${options.reinstall ? 'Reinstalling' : 'Installing'} via ${pm}: ${cmd.join(' ')}`);
    onProgress?.(5);

    return new Promise((resolve) => {
      const proc = spawn(cmd[0], cmd.slice(1), {
        env: { ...process.env, PATH: executableSearchPath(), HOMEBREW_NO_AUTO_UPDATE: '1' },
      });
      this.runningProcesses.add(proc);
      if (projectId) this.activeInstalls.set(projectId, proc);

      // A hung package-manager invocation must never stall the pipeline forever.
      const timer = setTimeout(() => {
        try { proc.kill('SIGTERM'); } catch { /* already gone */ }
        onLog('system', `[Native] install timed out after ${INSTALL_TIMEOUT_MS / 1000}s`);
      }, INSTALL_TIMEOUT_MS);

      proc.stdout.on('data', (data: Buffer) => {
        for (const line of data.toString().split('\n')) {
          if (line.trim()) onLog('stdout', line);
        }
      });
      proc.stderr.on('data', (data: Buffer) => {
        for (const line of data.toString().split('\n')) {
          if (line.trim()) onLog('stderr', line);
        }
      });

      proc.on('close', (code) => {
        clearTimeout(timer);
        this.runningProcesses.delete(proc);
        if (projectId) this.activeInstalls.delete(projectId);
        onProgress?.(95);
        if (code === 0) {
          resolve({ ok: true });
        } else {
          resolve({ ok: false, error: `${pm} install exited with code ${code}` });
        }
      });

      proc.on('error', (err) => {
        clearTimeout(timer);
        this.runningProcesses.delete(proc);
        if (projectId) this.activeInstalls.delete(projectId);
        resolve({ ok: false, error: err.message });
      });
    });
  }

  /** Verify the binary works after install. Returns version string on success. */
  async verify(entry: KnownToolEntry, signal?: AbortSignal): Promise<string | null> {
    const check = await this.isInstalled(entry.binary, entry.verifyArgs, signal);
    return check.installed ? (check.version ?? 'installed') : null;
  }

  private async buildInstallCommand(pm: PackageManager, install: NativeInstall, reinstall = false): Promise<string[]> {
    switch (pm) {
      case 'brew':
        // A reinstall relinks the formula against the libraries now on disk,
        // which is what repairs a tool another install left half-broken.
        return ['brew', reinstall ? 'reinstall' : 'install', install.brew!];
      case 'apt':
        // Non-interactive sudo from a GUI app cannot prompt for a password and
        // would silently root-install under NOPASSWD — never select apt.
        throw new Error('apt installs require an interactive terminal and are not supported.');
      case 'pip':
        return [await this.detectPipBinary(), 'install', '--user', ...(reinstall ? ['--force-reinstall'] : []), install.pip!];
      case 'npm':
        return ['npm', 'install', '-g', install.npm!];
      case 'cargo':
        return ['cargo', 'install', ...(reinstall ? ['--force'] : []), install.cargo!];
    }
  }

  private async which(binary: string): Promise<string | null> {
    // Searches app-managed tools first, then the extended system path. A
    // Finder-launched app's own PATH misses Homebrew, so `which` is not enough.
    try {
      return resolveExecutable(binary);
    } catch {
      return null;
    }
  }

  private async whichAny(binaries: string[]): Promise<string | null> {
    for (const binary of binaries) {
      const resolved = await this.which(binary);
      if (resolved) return resolved;
    }
    return null;
  }

  private async detectPipBinary(): Promise<string> {
    const pip3 = await this.which('pip3');
    if (pip3) return 'pip3';

    const pip = await this.which('pip');
    if (pip) return 'pip';

    throw new Error('pip is not installed');
  }
}
