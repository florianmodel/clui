import type { InstallProgressEvent } from '@gui-bridge/shared';
import type { DockerManager } from '../docker/DockerManager.js';
import type { NativeInstallManager } from '../native/index.js';
import type { KnownToolEntry } from '../native/KnownToolRegistry.js';
import { findManagedNodeTool, findManagedPythonTool, findManagedTool, type ManagedToolStore, type NodeToolInstaller, type PythonToolInstaller } from '../tools/index.js';
import { chooseInstallMode } from './install-mode.js';

export interface NativeRuntimeHost {
  docker: DockerManager;
  nativeInstall: NativeInstallManager;
  managedTools: ManagedToolStore;
  pythonTools: PythonToolInstaller;
  nodeTools: NodeToolInstaller;
}

/**
 * How CLUI can install this tool by itself on this machine: a pinned binary
 * download, a Python package through the bundled uv, or an npm package
 * through the bundled Node.js. Null when none applies.
 */
function managedInstallFor(runtime: NativeRuntimeHost, projectKey: string): ((key: string, onLog: (message: string) => void) => Promise<string>) | null {
  const binary = findManagedTool(projectKey);
  if (binary && runtime.managedTools.canInstall(binary)) {
    return (key, onLog) => runtime.managedTools.install(binary, key, onLog);
  }
  const python = findManagedPythonTool(projectKey);
  if (python && runtime.pythonTools.canInstall()) {
    return (key, onLog) => runtime.pythonTools.install(python, key, onLog);
  }
  const node = findManagedNodeTool(projectKey);
  if (node && runtime.nodeTools.canInstall()) {
    return (key, onLog) => runtime.nodeTools.install(node, key, onLog);
  }
  return null;
}

/**
 * Native-first runtime setup for known tools. Returns the verified binary,
 * or null when the project should use Docker instead.
 */
export async function prepareNativeRuntime(
  runtime: NativeRuntimeHost,
  knownEntry: KnownToolEntry | null | undefined,
  projectId: string,
  send: (stage: InstallProgressEvent['stage'], message: string) => void,
  signal?: AbortSignal,
): Promise<{ binary: string; version: string } | null> {
  if (!knownEntry) return null;

  send('installing', `Checking if ${knownEntry.binary} is already installed…`);
  signal?.throwIfAborted();
  const alreadyInstalled = await runtime.nativeInstall.isInstalled(knownEntry.binary, knownEntry.verifyArgs, signal);
  signal?.throwIfAborted();
  const download = alreadyInstalled.installed ? null : managedInstallFor(runtime, knownEntry.projectKey);
  const canDownload = !!download;
  const pm = alreadyInstalled.installed ? null : await runtime.nativeInstall.pickPackageManager(knownEntry.install);
  signal?.throwIfAborted();
  const hasNativeRoute = alreadyInstalled.installed || canDownload || !!pm;
  const mode = chooseInstallMode({
    knownTool: true,
    binaryInstalled: alreadyInstalled.installed,
    managedDownloadAvailable: canDownload,
    packageManagerAvailable: !!pm,
    // Only probe Docker when it is actually the fallback.
    dockerAvailable: hasNativeRoute ? false : (await runtime.docker.checkHealth()).ok,
  });

  signal?.throwIfAborted();
  if (mode === 'docker') return null;
  if (mode === null) {
    throw new Error(
      `Cannot install ${knownEntry.binary}: CLUI has no download for it on this computer and found no supported package manager. ` +
      `Install Homebrew (macOS) or Docker Desktop and try again.`,
    );
  }

  if (alreadyInstalled.installed) {
    send('installing', `${knownEntry.binary} already installed (${alreadyInstalled.version ?? 'ok'}) ✓`);
  } else {
    let installed = false;
    if (download) {
      // Order: CLUI's own pinned download first, then a package manager.
      try {
        await download(projectId, (message) => send('installing', message));
        installed = true;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        signal?.throwIfAborted();
        // A cancel must stop the install, not continue into another route.
        if (/cancel/i.test(message) || !pm) throw new Error(`Could not download ${knownEntry.binary}: ${message}`);
        send('installing', `Download failed (${message}) — trying ${pm} instead…`);
      }
    }
    if (!installed) {
      signal?.throwIfAborted();
      send('installing', `Installing ${knownEntry.binary} via ${pm}…`);
      signal?.throwIfAborted();
      const result = await runtime.nativeInstall.install(
        knownEntry,
        (_stream, line) => send('installing', line),
        projectId,
      );
      if (!result.ok) {
        throw new Error(`Installation failed: ${result.error}`);
      }
    }
  }

  signal?.throwIfAborted();
  const verified = await runtime.nativeInstall.verify(knownEntry, signal);
  signal?.throwIfAborted();
  if (!verified) {
    throw new Error(`Could not verify ${knownEntry.binary} after install. Please check your installation.`);
  }
  send('installing', `${knownEntry.binary} ${verified} ready ✓`);
  return { binary: knownEntry.binary, version: verified };
}
