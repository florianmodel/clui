import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

/** The OS credential store (Electron safeStorage), injected so the vault is testable. */
export interface Keychain {
  isAvailable(): boolean;
  encrypt(plaintext: string): Buffer;
  decrypt(ciphertext: Buffer): string;
}

export interface SecretVaultOptions {
  /** Where the local key file lives (owner-only). */
  keyPath: string;
  keychain: Keychain;
  /**
   * True when the OS credential store can be used without nagging the user.
   * On macOS that requires a Developer ID signature; see `shouldUseKeychain`.
   */
  useKeychain: boolean;
}

export interface OpenedSecret {
  value: string;
  /** The value was stored in the other backend's format and should be saved again. */
  needsResave: boolean;
}

/**
 * Encrypts secrets at rest with one of two backends:
 *
 * - **Keychain** (`enc:`): Electron safeStorage. Strongest, and silent on a
 *   properly signed app.
 * - **Local key** (`local:`): AES-256-GCM with a random key in an owner-only
 *   file beside the config. Used when the app is not Developer-ID signed
 *   (development and ad-hoc builds), because macOS cannot remember Keychain
 *   access for such apps and would ask for the login password on every launch.
 *   This protects the config file on its own (backups, sync, screenshots of
 *   the JSON) but not against another program running as the same user.
 *
 * Values written by either backend can always be read; reading one in the
 * "wrong" format reports `needsResave` so the caller migrates it.
 */
export class SecretVault {
  private cachedKey: Buffer | null = null;

  constructor(private readonly options: SecretVaultOptions) {}

  seal(plaintext: string): string {
    if (this.options.useKeychain && this.options.keychain.isAvailable()) {
      try {
        return 'enc:' + this.options.keychain.encrypt(plaintext).toString('base64');
      } catch {
        // Fall through to the local key rather than losing the secret.
      }
    }
    return this.sealLocally(plaintext);
  }

  open(stored: string): OpenedSecret {
    if (stored.startsWith('local:')) {
      return { value: this.openLocally(stored.slice(6)), needsResave: this.options.useKeychain };
    }
    if (stored.startsWith('enc:')) {
      try {
        const value = this.options.keychain.decrypt(Buffer.from(stored.slice(4), 'base64'));
        // On an unsigned app this read is the last Keychain prompt: once the
        // value is saved again it lives under the local key.
        return { value, needsResave: !this.options.useKeychain && value !== '' };
      } catch {
        // Denied or corrupted — return empty so the user is asked to re-enter.
        return { value: '', needsResave: false };
      }
    }
    if (stored.startsWith('plain:')) return { value: stored.slice(6), needsResave: true };
    // Legacy plaintext value (no prefix).
    return { value: stored, needsResave: true };
  }

  private sealLocally(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.localKey(true), iv);
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return 'local:' + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  }

  private openLocally(encoded: string): string {
    try {
      const data = Buffer.from(encoded, 'base64');
      if (data.length < 28) return '';
      const decipher = createDecipheriv('aes-256-gcm', this.localKey(false), data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
    } catch {
      // Missing key file, tampered data, or wrong key.
      return '';
    }
  }

  private localKey(createIfMissing: boolean): Buffer {
    if (this.cachedKey) return this.cachedKey;
    try {
      const existing = fs.readFileSync(this.options.keyPath);
      if (existing.length === 32) {
        this.cachedKey = existing;
        return existing;
      }
    } catch {
      // Not there yet.
    }
    if (!createIfMissing) throw new Error('Local secret key is missing.');
    // A key file of the wrong size is damaged. Keep it aside rather than
    // overwriting it, so it can still be recovered by hand.
    if (fs.existsSync(this.options.keyPath)) {
      try { fs.renameSync(this.options.keyPath, `${this.options.keyPath}.damaged-${Date.now()}`); } catch { /* replaced below */ }
    }
    const key = randomBytes(32);
    fs.mkdirSync(path.dirname(this.options.keyPath), { recursive: true });
    const partial = `${this.options.keyPath}.${process.pid}.tmp`;
    fs.writeFileSync(partial, key, { mode: 0o600 });
    fs.renameSync(partial, this.options.keyPath);
    try { fs.chmodSync(this.options.keyPath, 0o600); } catch { /* non-POSIX filesystem */ }
    this.cachedKey = key;
    return key;
  }
}

/**
 * Whether the OS credential store can be used without repeated password
 * prompts. Windows (DPAPI) and Linux are left as they were. On macOS the
 * Keychain only stays quiet for an app with a Developer ID signature; an
 * unpackaged or ad-hoc-signed app is asked for the login password every launch.
 */
export function shouldUseKeychain(info: { platform: string; isPackaged: boolean; execPath: string }, inspect: (appPath: string) => string = inspectSignature): boolean {
  if (info.platform !== 'darwin') return true;
  if (!info.isPackaged) return false;
  // …/CLUI.app/Contents/MacOS/CLUI → …/CLUI.app
  const appPath = path.resolve(info.execPath, '..', '..', '..');
  try {
    const details = inspect(appPath);
    const team = /^TeamIdentifier=(.+)$/m.exec(details)?.[1]?.trim();
    return !!team && team !== 'not set' && /^Authority=Developer ID Application/m.test(details);
  } catch {
    return false;
  }
}

function inspectSignature(appPath: string): string {
  // codesign prints its report on stderr.
  try {
    execFileSync('/usr/bin/codesign', ['-dv', '--verbose=2', appPath], { timeout: 5_000, stdio: ['ignore', 'pipe', 'pipe'] });
    return '';
  } catch (error: unknown) {
    const stderr = (error as { stderr?: Buffer | string }).stderr;
    if (stderr) return stderr.toString();
    throw error;
  }
}
