import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const paths = vi.hoisted(() => ({ dir: '' }));
vi.mock('../../paths.js', () => ({
  getConfigPath: () => `${paths.dir}/config.json`,
  getSecretKeyPath: () => `${paths.dir}/secret.key`,
}));
vi.mock('electron', () => ({
  app: { isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false },
}));

import { ConfigManager } from '../ConfigManager.js';

const configPath = () => path.join(paths.dir, 'config.json');
beforeEach(() => { paths.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-config-')); });
afterEach(() => { fs.rmSync(paths.dir, { recursive: true, force: true }); });

const canDenyReads = process.platform !== 'win32' && process.getuid?.() !== 0;

describe('ConfigManager with a settings file it cannot use', () => {
  it.skipIf(!canDenyReads)('never writes over a file it cannot read, and reads it once it can', () => {
    new ConfigManager().setConfig({ openrouterApiKey: 'sk-or-v1-keep', language: 'de' });
    const stored = fs.readFileSync(configPath(), 'utf8');
    fs.chmodSync(configPath(), 0o000);
    const manager = new ConfigManager();
    expect(manager.getConfig()).toEqual({});
    expect(() => manager.setConfig({ window: { width: 1, height: 1 } })).toThrow('nothing was saved');
    fs.chmodSync(configPath(), 0o600);
    expect(fs.readFileSync(configPath(), 'utf8')).toBe(stored);
    expect(manager.getConfig()).toMatchObject({ openrouterApiKey: 'sk-or-v1-keep', language: 'de' });
  });

  it.each(['{"encryptedSecrets": "local:abc', 'null', '[1]', '"text"'])('moves damaged content aside and saves afresh: %s', (content) => {
    fs.writeFileSync(configPath(), content, { mode: 0o644 });
    const manager = new ConfigManager();
    expect(manager.getConfig()).toEqual({});
    expect(fs.readFileSync(configPath(), 'utf8')).toBe(content);
    manager.setConfig({ language: 'de' });
    expect(manager.getConfig()).toEqual({ language: 'de' });
    const aside = fs.readdirSync(paths.dir).filter((name) => name.startsWith('config.json.damaged-'));
    expect(aside).toHaveLength(1);
    const asidePath = path.join(paths.dir, aside[0]);
    expect(fs.readFileSync(asidePath, 'utf8')).toBe(content);
    if (process.platform !== 'win32') expect(fs.statSync(asidePath).mode & 0o777).toBe(0o600);
  });

  it('keeps a secret bundle it cannot open when another setting is saved', () => {
    fs.writeFileSync(configPath(), JSON.stringify({ encryptedSecrets: 'local:AAAA' }));
    new ConfigManager().setConfig({ language: 'de' });
    expect(JSON.parse(fs.readFileSync(configPath(), 'utf8'))).toEqual({ language: 'de', encryptedSecrets: 'local:AAAA' });
  });
});
