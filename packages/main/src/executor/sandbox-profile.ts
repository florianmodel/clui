import * as fs from 'fs';
import * as path from 'path';

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/** Programs that drive other apps (Apple Events, Shortcuts, LaunchServices). */
const SCRIPTING_TOOLS = ['/usr/bin/osascript', '/usr/bin/open', '/usr/bin/automator', '/usr/bin/shortcuts'];

/** True when macOS's sandbox-exec is available to wrap a command. */
export function sandboxAvailable(): boolean {
  if (process.platform !== 'darwin') return false;
  try {
    fs.accessSync(SANDBOX_EXEC, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Escape a value for use inside a double-quoted Seatbelt string literal. */
export function escapeSandboxString(value: string): string {
  if (value.includes('\0') || /[\r\n]/.test(value)) {
    throw new Error('Sandbox path contains a control character');
  }
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function resolveReal(dir: string): string {
  const absolute = path.resolve(dir);
  try {
    return fs.realpathSync(absolute);
  } catch {
    return absolute;
  }
}

/**
 * What every sealed run may read besides its own folders: the operating
 * system, system-wide libraries and apps, and system-wide package managers
 * (Homebrew lives under /opt or /usr/local). Real paths: Seatbelt matches the
 * resolved path, and /etc, /var and /tmp are symlinks into /private on macOS.
 * The person's home folder, other users' folders, and external volumes are
 * not on this list.
 */
export const SYSTEM_READ_ROOTS: readonly string[] = [
  '/System',
  '/usr',
  '/bin',
  '/sbin',
  '/Library',
  '/Applications',
  '/opt',
  '/nix',
  '/dev',
  '/private/etc',
  '/private/var/db/timezone',
  '/private/var/select',
  '/private/var/run/resolv.conf',
];

/**
 * Folder names package managers keep a tool's code in, next to its `bin`
 * folder (Homebrew-style `lib`/`share`, nvm's `lib/node_modules`, pip's
 * `lib/python…`, Volta's `tools`, asdf's `installs`, pipx's `pipx`). Only these
 * siblings are opened, never the whole parent: `~/.cargo/bin` must not make
 * `~/.cargo/credentials.toml` readable.
 */
const PREFIX_CODE_DIRS = ['lib', 'lib64', 'libexec', 'share', 'tools', 'installs', 'pipx'];
/**
 * Inside the home folder `share` is other apps' data (`~/.local/share` holds
 * their files and sign-in tokens), so it is not opened there. Tools that live
 * under it are still found: a run's own executable is resolved to its real
 * folder (see NativeExecutor's executableLocations).
 */
const HOME_PREFIX_SKIP = new Set(['share']);
const BIN_DIR_NAMES = new Set(['bin', 'sbin', 'shims']);

function isInsideOrSame(child: string, parent: string): boolean {
  if (parent === '/') return true;
  return child === parent || child.startsWith(parent + path.sep);
}

export function isSystemPath(dir: string): boolean {
  const real = resolveReal(dir);
  return real === '/' || SYSTEM_READ_ROOTS.some((root) => isInsideOrSame(real, root));
}

/**
 * Readable folders for tools that live outside the system roots: for each
 * folder on the run's PATH (and any other executable location), that folder
 * itself plus its package manager's code folders. Never the home folder
 * itself or anything above it.
 */
export function toolReadRoots(binDirs: string[], home: string): string[] {
  const realHome = resolveReal(home);
  const roots = new Set<string>();
  for (const dir of binDirs) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const real = resolveReal(dir);
    if (isSystemPath(real) || isInsideOrSame(realHome, real)) continue;
    roots.add(real);
    if (!BIN_DIR_NAMES.has(path.basename(real))) continue;
    const prefix = path.dirname(real);
    if (prefix === '/' || isInsideOrSame(realHome, prefix)) continue;
    const inHome = isInsideOrSame(prefix, realHome);
    for (const name of PREFIX_CODE_DIRS) {
      if (inHome && HOME_PREFIX_SKIP.has(name)) continue;
      roots.add(path.join(prefix, name));
    }
  }
  return [...roots];
}

export interface SandboxPolicy {
  /** Folders (or single files) the run may read, besides the system roots. */
  readableDirs: string[];
  /** Folders the run may write to. They are readable too. */
  writableDirs: string[];
  /** Outgoing and incoming network access. Off unless the job says it needs it. */
  network: boolean;
}

function subpaths(dirs: string[]): string {
  return dirs.map((dir) => `(subpath "${escapeSandboxString(dir)}")`).join(' ');
}

/**
 * Seatbelt profile for a sealed run. Everything else is allowed, but:
 *   - no network, unless `network` is set;
 *     (even then, no local sockets outside the run's own folders);
 *   - no signals to processes outside the run, and no clipboard;
 *   - no getting another app to act outside the sandbox: LaunchServices
 *     (`open`) is denied, and so is starting the scripting tools that send
 *     Apple Events (`appleevent-send` alone does not stop them on current macOS);
 *   - file contents are readable only from the system roots, the given
 *     readable folders, and the writable folders (names and sizes of other
 *     files stay visible: path lookups need them);
 *   - writes go only to the writable folders (plus a few harmless devices).
 * Later rules win, so each allow comes after its deny.
 */
export function buildSandboxProfile(policy: SandboxPolicy): string {
  const writable = [...new Set(policy.writableDirs.filter(Boolean).map(resolveReal))];
  const readable = [...new Set([...SYSTEM_READ_ROOTS, ...policy.readableDirs.filter(Boolean).map(resolveReal), ...writable])];
  return [
    '(version 1)',
    '(allow default)',
    policy.network
      ? [
        // The internet, but not other programs' local sockets (Docker's would
        // hand over the whole computer). Name lookup goes through mDNSResponder.
        '(deny network-outbound (remote unix-socket))',
        '(allow network-outbound (literal "/private/var/run/mDNSResponder"))',
        writable.length > 0 ? `(allow network-outbound ${subpaths(writable)})` : '',
      ].filter(Boolean).join('\n')
      : '(deny network*)',
    // Other programs may not be stopped, and the clipboard not read.
    '(deny signal)',
    '(allow signal (target same-sandbox))',
    '(deny mach-lookup (global-name "com.apple.pasteboard.1"))',
    '(deny appleevent-send)',
    '(deny lsopen)',
    `(deny process-exec ${SCRIPTING_TOOLS.map((tool) => `(literal "${tool}")`).join(' ')})`,
    '(deny file-read*)',
    '(allow file-read-metadata)',
    `(allow file-read* (literal "/") ${subpaths(readable)})`,
    '(deny file-write*)',
    '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (literal "/dev/tty") (regex #"^/dev/fd/"))',
    writable.length > 0 ? `(allow file-write* ${subpaths(writable)})` : '',
    // Apple's developer-tool shims (/usr/bin/python3, git, …) keep a lookup
    // cache in the per-user temp folder; only that file pattern is allowed.
    '(allow file-read* file-write* (regex #"^/private/var/folders/[^/]+/[^/]+/T/xcrun_db"))',
  ].filter(Boolean).join('\n');
}
