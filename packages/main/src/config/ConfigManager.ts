import * as fs from 'fs';
import * as path from 'path';
import { app, safeStorage } from 'electron';
import type { AppConfig } from '@gui-bridge/shared';
import { getConfigPath, getSecretKeyPath } from '../paths.js';
import { SecretVault, shouldUseKeychain } from './SecretVault.js';
import { hasLLMKey, SECRET_CONFIG_FIELDS } from './llm-config.js';

type ConfigFile =
  | { kind: 'ok'; raw: Record<string, unknown> }
  | { kind: 'missing' | 'unreadable' | 'damaged' };

const READ_ATTEMPTS = 3;
const READ_RETRY_MS = 50;

/** Synchronous wait: settings are saved from handlers that cannot await. */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Persists app configuration to disk.
 *
 * API keys are encrypted by SecretVault before being written to the JSON
 * config file: with Electron safeStorage (macOS Keychain / Windows Credential
 * Manager / Linux Secret Service) where that works silently, and with a local
 * owner-only key file on macOS builds without a Developer ID signature, where
 * the Keychain would ask for the login password on every launch.
 *
 * (Older description, still true for the safeStorage backend:)
 * API keys are encrypted with Electron safeStorage before being written to the JSON
 * config file. The stored values are base64-encoded ciphertext — they are
 * useless without access to the OS credential store on the same machine.
 *
 * Fallback: if safeStorage is not available (e.g. during automated tests or
 * headless environments), keys are stored as plaintext with a `plain:` prefix
 * so the code can round-trip correctly.
 *
 * Backward compatibility: legacy values stored before encryption was
 * introduced (no `enc:` / `plain:` prefix) are read as-is and re-encrypted
 * transparently on the next write.
 */
export class ConfigManager {
  private configPath: string;
  private cachedConfig: AppConfig | null = null;
  private vault: SecretVault | null = null;
  /** Set while reading when a secret is stored in the other backend's format. */
  private needsResave = false;
  /** A secret bundle that could not be read (e.g. Keychain access denied); kept so a later write does not destroy it. */
  private unreadableSecrets: string | null = null;

  constructor() {
    this.configPath = getConfigPath();
  }

  getConfig(): AppConfig {
    if (this.cachedConfig) return { ...this.cachedConfig };
    try {
      const file = this.readConfigFile();
      // Missing file = first run: cache the empty config. Any failed read is
      // NOT cached, so a later call can still pick up the real settings.
      if (file.kind === 'missing') this.cachedConfig = {};
      if (file.kind !== 'ok') return {};
      return { ...this.load(file.raw) };
    } catch {
      return {};
    }
  }

  /**
   * Merge `updates` into the stored settings. Throws, without writing, when the
   * existing file cannot be read: saving then would destroy what is in it.
   */
  setConfig(updates: Partial<AppConfig>): void {
    const existing = this.cachedConfig ?? this.loadForWrite();
    const updated = { ...existing, ...updates };
    this.persist(updated);
    this.cachedConfig = updated;
  }

  private load(raw: Record<string, unknown>): AppConfig {
    this.needsResave = false;
    const config = this.decryptKeys(raw);
    this.cachedConfig = config;
    if (this.needsResave) {
      // Move the secrets to the backend this build should use. On an
      // unsigned app this is what ends the per-launch Keychain prompt.
      this.needsResave = false;
      try { this.persist(config); } catch { /* retried on the next save */ }
    }
    return config;
  }

  private readConfigFile(): ConfigFile {
    let content: string;
    try {
      content = fs.readFileSync(this.configPath, 'utf8');
    } catch (error: unknown) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'missing' } : { kind: 'unreadable' };
    }
    try {
      const raw: unknown = JSON.parse(content);
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        return { kind: 'ok', raw: raw as Record<string, unknown> };
      }
    } catch {
      // Reported as damaged below.
    }
    return { kind: 'damaged' };
  }

  private loadForWrite(): AppConfig {
    let file = this.readConfigFile();
    for (let attempt = 1; file.kind === 'unreadable' && attempt < READ_ATTEMPTS; attempt += 1) {
      pause(READ_RETRY_MS);
      file = this.readConfigFile();
    }
    if (file.kind === 'missing') return {};
    if (file.kind === 'ok') return this.load(file.raw);
    if (file.kind === 'damaged') {
      this.setAsideDamagedFile();
      return {};
    }
    throw new Error('CLUI could not read its settings file, so nothing was saved. Please try again.');
  }

  /** Keep a damaged settings file for recovery by hand instead of overwriting it. */
  private setAsideDamagedFile(): void {
    const aside = `${this.configPath}.damaged-${Date.now()}`;
    try {
      fs.renameSync(this.configPath, aside);
    } catch {
      throw new Error('CLUI found its settings file damaged and could not move it aside, so nothing was saved.');
    }
    try {
      fs.chmodSync(aside, 0o600);
    } catch {
      // Non-POSIX filesystems may not support chmod.
    }
  }

  private persist(config: AppConfig): void {
    const encrypted = this.encryptKeys(config);
    const configDir = path.dirname(this.configPath);
    fs.mkdirSync(configDir, { recursive: true });
    const tmpPath = `${this.configPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(encrypted, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, this.configPath);
    try {
      fs.chmodSync(this.configPath, 0o600);
    } catch {
      // Non-POSIX filesystems may not support chmod; atomic write already succeeded.
    }
  }

  hasApiKey(): boolean {
    const config = this.getConfig();
    return hasLLMKey(config);
  }

  // ── Encryption helpers ─────────────────────────────────────────────────────

  private readonly KEY_FIELDS: (keyof AppConfig)[] = [...SECRET_CONFIG_FIELDS];

  /** Encrypt sensitive fields before writing to disk. */
  private encryptKeys(config: AppConfig): Record<string, unknown> {
    const out: Record<string, unknown> = { ...config };
    const secrets: Record<string, string> = {};
    for (const field of this.KEY_FIELDS) {
      const value = config[field];
      delete out[field];
      if (typeof value === 'string' && value !== '') secrets[field] = value;
    }
    if (Object.keys(secrets).length > 0) {
      out.encryptedSecrets = this.encrypt(JSON.stringify(secrets));
      this.unreadableSecrets = null;
    } else if (this.unreadableSecrets) {
      // The stored keys could not be read this session; do not overwrite them
      // with nothing just because an unrelated setting was saved.
      out.encryptedSecrets = this.unreadableSecrets;
    }
    return out;
  }

  /** Decrypt sensitive fields after reading from disk. */
  private decryptKeys(raw: Record<string, unknown>): AppConfig {
    const out: Record<string, unknown> = { ...raw };
    const bundled = raw.encryptedSecrets;
    delete out.encryptedSecrets;
    if (typeof bundled === 'string' && bundled !== '') {
      try {
        const secrets = JSON.parse(this.decrypt(bundled)) as Record<string, unknown>;
        for (const field of this.KEY_FIELDS) {
          if (typeof secrets[field] === 'string') out[field] = secrets[field];
        }
      } catch {
        // Unreadable secret bundle: leave keys absent so the UI requests them again.
        this.unreadableSecrets = bundled;
        this.needsResave = false;
      }
      return out as AppConfig;
    }

    // Legacy format stored each key as a separate encrypted field. It is read
    // here and automatically migrated to encryptedSecrets on the next save.
    for (const field of this.KEY_FIELDS) {
      const value = raw[field];
      if (typeof value !== 'string' || value === '') continue;
      out[field] = this.decrypt(value);
    }
    return out as AppConfig;
  }

  private getVault(): SecretVault {
    this.vault ??= new SecretVault({
      keyPath: getSecretKeyPath(),
      keychain: {
        isAvailable: () => safeStorage.isEncryptionAvailable(),
        encrypt: (plaintext) => safeStorage.encryptString(plaintext),
        decrypt: (ciphertext) => safeStorage.decryptString(ciphertext),
      },
      useKeychain: shouldUseKeychain({ platform: process.platform, isPackaged: app.isPackaged, execPath: process.execPath }),
    });
    return this.vault;
  }

  private encrypt(plaintext: string): string {
    return this.getVault().seal(plaintext);
  }

  private decrypt(stored: string): string {
    const opened = this.getVault().open(stored);
    if (opened.needsResave) this.needsResave = true;
    return opened.value;
  }
}

/** One process-wide instance prevents repeated macOS Keychain decryptions. */
export const configManager = new ConfigManager();
