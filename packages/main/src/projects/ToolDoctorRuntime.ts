import { execFile } from 'child_process';
import { promisify } from 'util';
import type { ProjectMeta } from '@gui-bridge/shared';
import { KnownToolRegistry, type NativeInstallManager } from '../native/index.js';
import { executableSearchPath, resolveExecutable } from '../runtime/SystemPath.js';
import { findManagedNodeTool, findManagedPythonTool, findManagedTool, type ManagedToolStore, type NodeToolInstaller, type PythonToolInstaller } from '../tools/index.js';
import { ToolDoctor, type ProbeResult } from './ToolDoctor.js';

const execFileAsync = promisify(execFile);
const PROBE_TIMEOUT_MS = 10_000;

/** The loader could not start the program: a missing or mismatched library. */
const LOADER_FAILURE = /library not loaded|dyld|image not found|symbol not found|cannot open shared object|error while loading shared libraries|version `.+' not found/i;

/**
 * Starts the tool with its verify arguments. A tool is broken when it is gone,
 * cannot be started, crashes, or reports a loader failure. One that is only
 * slow (hits the probe timeout) counts as healthy. A plain
 * non-zero exit is not treated as broken: some tools exit non-zero for
 * `--version`, and reinstalling them forever would help nobody.
 */
export async function probeInstalledTool(binary: string, verifyArgs: string[], timeoutMs = PROBE_TIMEOUT_MS, signal?: AbortSignal): Promise<ProbeResult> {
  let executable: string;
  try {
    executable = resolveExecutable(binary);
  } catch {
    return { status: 'broken', reason: `${binary} was not found on this computer.` };
  }
  try {
    await execFileAsync(executable, verifyArgs, {
      timeout: timeoutMs, signal,
      env: { ...process.env, PATH: executableSearchPath() },
      maxBuffer: 1024 * 1024,
    });
    return { status: 'healthy' };
  } catch (err: unknown) {
    const failure = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null; stderr?: string };
    const stderr = String(failure.stderr ?? '').trim();
    const firstLine = stderr.split('\n').find((line) => line.trim()) ?? '';
    if (failure.code === 'ENOENT' || failure.code === 'EACCES') return { status: 'broken', reason: `${binary} could not be started (${failure.code}).` };
    // Killed by our own timeout: slow to start (a first-launch security scan,
    // a Python tool compiling on first use) is not broken, and a forced
    // reinstall on the way to a run would only make things slower.
    if (failure.killed) return { status: 'healthy' };
    if (failure.signal) return { status: 'broken', reason: firstLine || `${binary} crashed.` };
    if (LOADER_FAILURE.test(stderr)) return { status: 'broken', reason: firstLine.slice(0, 300) };
    return { status: 'healthy' };
  }
}

export interface ToolDoctorRuntimeDeps {
  nativeInstall: NativeInstallManager;
  managedTools: ManagedToolStore;
  pythonTools: PythonToolInstaller;
  nodeTools: NodeToolInstaller;
}

/**
 * Wires the doctor to the real installers. The recipe comes only from main-owned
 * registries (known tools, pinned downloads), in the same order as the original
 * install: CLUI's pinned download first, then the package manager.
 */
export function createToolDoctor(deps: ToolDoctorRuntimeDeps): ToolDoctor<ProjectMeta> {
  return new ToolDoctor<ProjectMeta>({
    idOf: (meta) => meta.projectId,
    async probe(meta, signal) {
      if (meta.executionMode !== 'native') return { status: 'skip' };
      const entry = KnownToolRegistry.lookup(meta.projectId);
      if (!entry) return { status: 'skip' };
      return probeInstalledTool(entry.binary, entry.verifyArgs, PROBE_TIMEOUT_MS, signal);
    },
    async reinstall(meta, onLog, signal) {
      const entry = KnownToolRegistry.lookup(meta.projectId);
      if (!entry) throw new Error('CLUI has no recipe for this tool.');
      const key = meta.projectId;

      const cancel = () => {
        for (const installer of [deps.managedTools, deps.pythonTools, deps.nodeTools, deps.nativeInstall]) {
          if (installer.cancel(key)) break;
        }
      };
      signal?.throwIfAborted();
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        const binary = findManagedTool(entry.projectKey);
        if (binary && deps.managedTools.canInstall(binary)) {
          try {
            await deps.managedTools.install(binary, key, onLog, { force: true });
            return;
          } catch (err: unknown) {
            signal?.throwIfAborted();
            onLog(`Download failed (${err instanceof Error ? err.message : String(err)}).`);
          }
        }
        const python = findManagedPythonTool(entry.projectKey);
        if (python && deps.pythonTools.canInstall()) {
          await deps.pythonTools.install(python, key, onLog, { force: true });
          return;
        }
        const node = findManagedNodeTool(entry.projectKey);
        if (node && deps.nodeTools.canInstall()) {
          await deps.nodeTools.install(node, key, onLog, { force: true });
          return;
        }
        const result = await deps.nativeInstall.install(entry, (_stream, line) => onLog(line), key, undefined, { reinstall: true });
        if (!result.ok) throw new Error(result.error ?? 'The reinstall failed.');
      } finally {
        signal?.removeEventListener('abort', cancel);
      }
    },
  });
}
