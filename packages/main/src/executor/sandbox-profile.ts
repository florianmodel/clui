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

function resolveReal(dir: string): string {
  const absolute = path.resolve(dir);
  try {
    return fs.realpathSync(absolute);
  } catch {
    return absolute;
  }
}

/**
 * Seatbelt profile: everything allowed except network and file writes; writes
 * are allowed only below the given folders (plus a few harmless device files).
 * A sandboxed command must not get another app to act for it outside the
 * sandbox: LaunchServices (`open`) is denied, and so is starting the scripting
 * tools that send Apple Events (`appleevent-send` alone does not stop them on
 * current macOS). Later rules win, so the allow-writes rule must come after the deny.
 */
export function buildSandboxProfile(writableDirs: string[]): string {
  const unique = [...new Set(writableDirs.filter(Boolean).map(resolveReal))];
  const subpaths = unique.map((dir) => `(subpath "${escapeSandboxString(dir)}")`).join(' ');
  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(deny appleevent-send)',
    '(deny lsopen)',
    `(deny process-exec ${SCRIPTING_TOOLS.map((tool) => `(literal "${tool}")`).join(' ')})`,
    '(deny file-write*)',
    '(allow file-write* (literal "/dev/null") (literal "/dev/dtracehelper") (literal "/dev/tty") (regex #"^/dev/fd/"))',
    unique.length > 0 ? `(allow file-write* ${subpaths})` : '',
  ].filter(Boolean).join('\n');
}
