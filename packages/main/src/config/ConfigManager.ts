import * as fs from 'fs';
import * as path from 'path';
import { safeStorage } from 'electron';
import type { AppConfig } from '@gui-bridge/shared';
import { getConfigPath } from '../paths.js';
import { hasLLMKey, SECRET_CONFIG_FIELDS } from './llm-config.js';

/**
 * Persists app configuration to disk.
 *
 * API keys are encrypted with Electron safeStorage (macOS Keychain / Windows
 * Credential Manager / Linux Secret Service) before being written to the JSON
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

  constructor() {
    this.configPath = getConfigPath();
  }

  getConfig(): AppConfig {
    if (this.cachedConfig) return { ...this.cachedConfig };
    try {
      const content = fs.readFileSync(this.configPath, 'utf8');
      const raw = JSON.parse(content) as Record<string, unknown>;
      this.cachedConfig = this.decryptKeys(raw);
      return { ...this.cachedConfig };
    } catch (err: unknown) {
      // Missing file = first run: cache the empty config. Any other error
      // (EBUSY, EACCES, truncated read…) must NOT be cached — caching it would
      // make the next setConfig() persist only its own fields and silently
      // wipe the user's settings.
      if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
        this.cachedConfig = {};
      }
      return {};
    }
  }

  setConfig(updates: Partial<AppConfig>): void {
    const existing = this.getConfig();
    const updated = { ...existing, ...updates };
    const encrypted = this.encryptKeys(updated);
    const configDir = path.dirname(this.configPath);
    fs.mkdirSync(configDir, { recursive: true });
    const tmpPath = `${this.configPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(encrypted, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, this.configPath);
    this.cachedConfig = updated;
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
    if (Object.keys(secrets).length > 0) out.encryptedSecrets = this.encrypt(JSON.stringify(secrets));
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
        // Corrupted secret bundle: leave keys absent so the UI requests them again.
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

  private encrypt(plaintext: string): string {
    if (safeStorage.isEncryptionAvailable()) {
      try {
        const buf = safeStorage.encryptString(plaintext);
        return 'enc:' + buf.toString('base64');
      } catch {
        // Fall through to plaintext fallback
      }
    }
    return 'plain:' + plaintext;
  }

  private decrypt(stored: string): string {
    if (stored.startsWith('enc:')) {
      try {
        const buf = Buffer.from(stored.slice(4), 'base64');
        return safeStorage.decryptString(buf);
      } catch {
        // Corrupted ciphertext — return empty so the user is prompted to re-enter
        return '';
      }
    }
    if (stored.startsWith('plain:')) {
      return stored.slice(6);
    }
    // Legacy plaintext value (no prefix) — return as-is.
    // It will be re-encrypted on the next setConfig() call.
    return stored;
  }
}

/** One process-wide instance prevents repeated macOS Keychain decryptions. */
export const configManager = new ConfigManager();
