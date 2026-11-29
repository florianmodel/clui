import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { safeStorage } from 'electron';
import type { SourceBuildConfigureRequest, SourceBuildSettings } from '@gui-bridge/shared';

export function validBuildRepository(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 200 && /^[A-Za-z0-9][A-Za-z0-9_-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value);
}
export function validBuildRef(value: unknown): value is string {
  return typeof value === 'string' && /^(?!-)[A-Za-z0-9._/-]{1,200}$/.test(value) &&
    !value.includes('..') && !value.includes('//') && !value.endsWith('/') && !value.endsWith('.') &&
    value.split('/').every(segment => segment && !segment.startsWith('.') && !segment.endsWith('.lock'));
}
interface StoredSettings { repository: string; ref: string; encryptedToken?: string }

/** Separate encrypted credential storage; no config IPC can expose this token. */
export class BuildSettingsStore {
  constructor(private readonly configPath: string) {}

  settings(): SourceBuildSettings | null {
    const raw = this.read();
    return raw ? { repository: raw.repository, ref: raw.ref, hasToken: !!this.token() } : null;
  }
  configure(req: SourceBuildConfigureRequest): SourceBuildSettings {
    if (!req || !validBuildRepository(req.repository) || !validBuildRef(req.ref)) throw new Error('Enter a valid owner/repository and workflow branch or tag.');
    if (req.token !== undefined && (typeof req.token !== 'string' || req.token.length > 1024 || /\s/.test(req.token))) throw new Error('Enter a GitHub token without whitespace.');
    const existing = this.read();
    let encryptedToken = existing?.encryptedToken;
    if (req.token) {
      if (!this.encryptionAvailable()) throw new Error('Secure token storage is unavailable. Unlock your operating system’s credential store and try again.');
      try { encryptedToken = `enc:${safeStorage.encryptString(req.token).toString('base64')}`; }
      catch { throw new Error('Could not securely store the GitHub token.'); }
    }
    const value: StoredSettings = { repository: req.repository, ref: req.ref, ...(encryptedToken ? { encryptedToken } : {}) };
    const parent = path.dirname(this.configPath);
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(parent).isSymbolicLink()) throw new Error('Build settings directory must be a real directory.');
    const tmp = `${this.configPath}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
      fs.renameSync(tmp, this.configPath);
    } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
    return { repository: value.repository, ref: value.ref, hasToken: !!this.token() };
  }
  token(): string | null {
    const value = this.read()?.encryptedToken;
    if (!value || !this.encryptionAvailable()) return null;
    try { return safeStorage.decryptString(Buffer.from(value.slice(4), 'base64')); }
    catch { return null; }
  }
  private encryptionAvailable(): boolean {
    return safeStorage.isEncryptionAvailable() &&
      !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text');
  }
  private read(): StoredSettings | null {
    try {
      const stat = fs.lstatSync(this.configPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8192) return null;
      const value = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as StoredSettings;
      return value && validBuildRepository(value.repository) && validBuildRef(value.ref) &&
        (value.encryptedToken === undefined || (typeof value.encryptedToken === 'string' && /^enc:[A-Za-z0-9+/]+=*$/.test(value.encryptedToken))) ? value : null;
    } catch { return null; }
  }
}
