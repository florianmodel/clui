export type InstallMode = 'native' | 'docker';

export interface InstallModeInputs {
  /** The repository maps to an entry in KnownToolRegistry. */
  knownTool: boolean;
  /** The tool's binary is already on PATH. */
  binaryInstalled: boolean;
  /**
   * CLUI can install the tool by itself on this machine: a pinned binary
   * download, or a pinned package through its own uv (Python) or Node.js runtime.
   */
  managedDownloadAvailable: boolean;
  /** A package manager that can install the tool (brew/pip/npm/cargo) is present. */
  packageManagerAvailable: boolean;
  /** The Docker daemon is reachable. */
  dockerAvailable: boolean;
}

/**
 * Decide how a project is installed and run.
 *
 * Known tools are native-first: Docker is only the fallback when the binary is
 * neither installed, installable by CLUI itself (pinned download, or its own
 * uv / Node.js runtime), nor installable via a package manager. Unknown repositories have no native route
 * and always use Docker. Returns null when a known tool has no usable runtime.
 */
export function chooseInstallMode(inputs: InstallModeInputs): InstallMode | null {
  if (!inputs.knownTool) return 'docker';
  if (inputs.binaryInstalled || inputs.managedDownloadAvailable || inputs.packageManagerAvailable) return 'native';
  return inputs.dockerAvailable ? 'docker' : null;
}
