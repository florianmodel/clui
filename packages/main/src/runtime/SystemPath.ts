import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

function childDirectories(parent: string): string[] {
  try {
    return fs.readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(parent, entry.name));
  } catch {
    return [];
  }
}

let managedBinDirs: () => string[] = () => [];

/**
 * Register the app-managed tool folders (see tools/ManagedToolStore). They are
 * searched before any system location so a tool CLUI downloaded is the one
 * that runs.
 */
export function setManagedBinDirProvider(provider: () => string[]): void {
  managedBinDirs = provider;
}

let managedToolRoots: () => string[] = () => [];

/**
 * Register the folders that hold app-managed tools and runtimes (the whole
 * tools folder). Sealed runs may read them: a managed tool's launcher, its
 * runtime and its packages all live there.
 */
export function setManagedToolRootProvider(provider: () => string[]): void {
  managedToolRoots = provider;
}

export function managedToolReadRoots(): string[] {
  try {
    return managedToolRoots();
  } catch {
    return [];
  }
}

function safeManagedBinDirs(): string[] {
  try {
    return managedBinDirs();
  } catch {
    return [];
  }
}

/**
 * Finder-launched macOS apps receive a much smaller PATH than Terminal shells.
 * Include conventional package-manager and Node version-manager locations so
 * packaged CLUI builds can find tools the user already installed.
 */
export function executableSearchPath(basePath = process.env.PATH ?? ''): string {
  const userHome = os.homedir();
  const candidates = [
    ...safeManagedBinDirs(),
    ...basePath.split(path.delimiter),
    ...(process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : []),
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    path.join(userHome, '.local', 'bin'),
    path.join(userHome, '.volta', 'bin'),
    path.join(userHome, '.asdf', 'shims'),
    path.join(userHome, '.nodenv', 'shims'),
    path.join(userHome, '.local', 'share', 'mise', 'shims'),
  ];

  for (const versionDir of childDirectories(path.join(userHome, '.nvm', 'versions', 'node'))) {
    candidates.push(path.join(versionDir, 'bin'));
  }
  for (const versionDir of childDirectories(path.join(userHome, '.local', 'share', 'fnm', 'node-versions'))) {
    candidates.push(path.join(versionDir, 'installation', 'bin'));
  }

  return [...new Set(candidates.filter(Boolean))].join(path.delimiter);
}

export function resolveExecutable(binary: string, searchPath = executableSearchPath()): string {
  const names = process.platform === 'win32' && !/\.(?:exe|cmd)$/i.test(binary)
    ? [`${binary}.exe`, `${binary}.cmd`] : [binary];
  for (const directory of searchPath.split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(directory, name);
      try {
        fs.accessSync(candidate, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // Keep searching.
      }
    }
  }
  if (binary !== 'npm' && binary !== 'node' && binary !== 'npx') {
    throw new Error(`${binary} was not found on this computer.`);
  }
  throw new Error(
    `${binary} was not found. Install Node.js, then restart CLUI. ` +
    'CLUI checked Homebrew, Volta, nvm, fnm, asdf, mise, and standard system locations.',
  );
}

/**
 * Environment for spawned third-party processes: a computed PATH plus only the
 * variables those processes genuinely need. Spreading the full parent
 * environment would leak every variable (tokens, secrets, agent sockets) to
 * repository-controlled scripts.
 */
export function executableEnvironment(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const allowed = ['HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'SHELL', 'USER', 'LOGNAME'];
  return {
    ...Object.fromEntries(allowed.flatMap((key) => process.env[key] ? [[key, process.env[key] as string]] : [])),
    PATH: executableSearchPath(),
    ...(extra ?? {}),
  };
}
