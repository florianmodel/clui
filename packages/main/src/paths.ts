import { app } from 'electron';
import * as path from 'path';

/**
 * All app-level path helpers in one place.
 * Use these everywhere instead of hardcoding os.homedir() + '/.gui-bridge'.
 *
 * Platform defaults for userData:
 *   macOS:   ~/Library/Application Support/CLUI
 *   Linux:   ~/.config/CLUI
 *   Windows: %APPDATA%\CLUI
 */

export function getUserDataDir(): string {
  return app.getPath('userData');
}

export function getProjectsDir(): string {
  return path.join(getUserDataDir(), 'projects');
}

/** Export jobs are separate from installed projects and never routed to executors. */
export function getExportsDir(): string {
  return path.join(getUserDataDir(), 'exports');
}

/** App-managed CLI tools downloaded by CLUI (pinned and checksum-verified). */
export function getToolsDir(): string {
  return path.join(getUserDataDir(), 'tools');
}

/** Things CLUI made for the person (pages built from a spoken request). */
export function getCreationsDir(): string {
  return path.join(getUserDataDir(), 'creations');
}

export function getConfigPath(): string {
  return path.join(getUserDataDir(), 'config.json');
}

/** Local encryption key for secrets on builds that cannot use the Keychain quietly. */
export function getSecretKeyPath(): string {
  return path.join(getUserDataDir(), 'secret.key');
}

export function getFinderRecentsPath(): string {
  return path.join(getUserDataDir(), 'finder-recents.json');
}

/**
 * Path to Python analyzer scripts.
 * - Dev:      packages/main/src/analyzer/analyzer-scripts/ (source tree)
 * - Packaged: Contents/Resources/analyzer-scripts/ (via electron-builder extraResources)
 */
export function getScriptsDir(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'analyzer-scripts');
  }
  return path.join(app.getAppPath(), 'packages/main/src/analyzer/analyzer-scripts');
}
