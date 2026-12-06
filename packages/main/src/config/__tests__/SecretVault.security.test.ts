import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecretVault, shouldUseKeychain, type Keychain } from '../SecretVault.js';

let dir: string;
let keyPath: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-vault-')); keyPath = path.join(dir, 'secret.key'); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

/** A stand-in Keychain that counts every access (each one is a possible password prompt). */
function fakeKeychain(options: { deny?: boolean } = {}) {
  const calls = { isAvailable: 0, encrypt: 0, decrypt: 0 };
  const keychain: Keychain = {
    isAvailable: () => { calls.isAvailable += 1; return true; },
    encrypt: (plaintext) => { calls.encrypt += 1; return Buffer.from(`kc:${plaintext}`); },
    decrypt: (ciphertext) => {
      calls.decrypt += 1;
      if (options.deny) throw new Error('User denied access');
      return ciphertext.toString().replace(/^kc:/, '');
    },
  };
  return { keychain, calls };
}

const SECRET = JSON.stringify({ openrouterApiKey: 'sk-or-v1-supersecretvalue' });

describe('SecretVault on an unsigned build (local key)', () => {
  it('never touches the Keychain to save or read', () => {
    const { keychain, calls } = fakeKeychain();
    const vault = new SecretVault({ keyPath, keychain, useKeychain: false });
    const sealed = vault.seal(SECRET);
    expect(sealed.startsWith('local:')).toBe(true);
    expect(vault.open(sealed)).toEqual({ value: SECRET, needsResave: false });
    // A fresh instance (next launch) reads it back without any Keychain access.
    expect(new SecretVault({ keyPath, keychain, useKeychain: false }).open(sealed).value).toBe(SECRET);
    expect(calls).toEqual({ isAvailable: 0, encrypt: 0, decrypt: 0 });
  });

  it('does not store the secret or the key in readable form', () => {
    const vault = new SecretVault({ keyPath, keychain: fakeKeychain().keychain, useKeychain: false });
    const sealed = vault.seal(SECRET);
    expect(sealed).not.toContain('supersecretvalue');
    expect(Buffer.from(sealed.slice(6), 'base64').toString('latin1')).not.toContain('supersecretvalue');
    expect(fs.readFileSync(keyPath)).toHaveLength(32);
    expect(fs.statSync(keyPath).mode & 0o077).toBe(0);
    // Same plaintext, different ciphertext each time (random nonce).
    expect(vault.seal(SECRET)).not.toBe(sealed);
  });

  it('reads an old Keychain value once and asks for it to be saved again', () => {
    const { keychain, calls } = fakeKeychain();
    const vault = new SecretVault({ keyPath, keychain, useKeychain: false });
    const legacy = 'enc:' + Buffer.from(`kc:${SECRET}`).toString('base64');
    expect(vault.open(legacy)).toEqual({ value: SECRET, needsResave: true });
    expect(calls.decrypt).toBe(1);
    expect(vault.seal(SECRET).startsWith('local:')).toBe(true);
  });

  it('keeps the old value untouched when Keychain access is denied', () => {
    const vault = new SecretVault({ keyPath, keychain: fakeKeychain({ deny: true }).keychain, useKeychain: false });
    const legacy = 'enc:' + Buffer.from(`kc:${SECRET}`).toString('base64');
    expect(vault.open(legacy)).toEqual({ value: '', needsResave: false });
  });

  it.each([
    ['tampered ciphertext', (sealed: string) => { const raw = Buffer.from(sealed.slice(6), 'base64'); raw[raw.length - 1] ^= 1; return 'local:' + raw.toString('base64'); }],
    ['tampered auth tag', (sealed: string) => { const raw = Buffer.from(sealed.slice(6), 'base64'); raw[14] ^= 1; return 'local:' + raw.toString('base64'); }],
    ['truncated data', () => 'local:' + Buffer.alloc(10).toString('base64')],
    ['garbage', () => 'local:!!!not-base64!!!'],
  ])('returns nothing for %s instead of throwing', (_label, mutate) => {
    const vault = new SecretVault({ keyPath, keychain: fakeKeychain().keychain, useKeychain: false });
    expect(vault.open(mutate(vault.seal(SECRET))).value).toBe('');
  });

  it('returns nothing when the key file is missing or replaced, and does not create one just to read', () => {
    const vault = new SecretVault({ keyPath, keychain: fakeKeychain().keychain, useKeychain: false });
    const sealed = vault.seal(SECRET);
    fs.rmSync(keyPath);
    expect(new SecretVault({ keyPath, keychain: fakeKeychain().keychain, useKeychain: false }).open(sealed).value).toBe('');
    expect(fs.existsSync(keyPath)).toBe(false);
    fs.writeFileSync(keyPath, Buffer.alloc(32, 7));
    expect(new SecretVault({ keyPath, keychain: fakeKeychain().keychain, useKeychain: false }).open(sealed).value).toBe('');
  });
});

describe('SecretVault with a damaged key file', () => {
  it('keeps the damaged key aside instead of overwriting it', () => {
    fs.writeFileSync(keyPath, Buffer.alloc(7, 1));
    const vault = new SecretVault({ keyPath, keychain: fakeKeychain().keychain, useKeychain: false });
    const sealed = vault.seal(SECRET);
    expect(vault.open(sealed).value).toBe(SECRET);
    const kept = fs.readdirSync(dir).filter((name) => name.startsWith('secret.key.damaged-'));
    expect(kept).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, kept[0]))).toEqual(Buffer.alloc(7, 1));
  });
});

describe('SecretVault on a signed build (Keychain)', () => {
  it('uses the Keychain and migrates local values back into it', () => {
    const local = new SecretVault({ keyPath, keychain: fakeKeychain().keychain, useKeychain: false }).seal(SECRET);
    const { keychain, calls } = fakeKeychain();
    const vault = new SecretVault({ keyPath, keychain, useKeychain: true });
    expect(vault.open(local)).toEqual({ value: SECRET, needsResave: true });
    const sealed = vault.seal(SECRET);
    expect(sealed.startsWith('enc:')).toBe(true);
    expect(vault.open(sealed)).toEqual({ value: SECRET, needsResave: false });
    expect(calls.encrypt).toBe(1);
  });

  it('falls back to the local key rather than losing a secret when the Keychain fails', () => {
    const keychain: Keychain = { isAvailable: () => true, encrypt: () => { throw new Error('locked'); }, decrypt: () => '' };
    expect(new SecretVault({ keyPath, keychain, useKeychain: true }).seal(SECRET).startsWith('local:')).toBe(true);
  });

  it('still reads legacy plaintext formats and flags them for re-saving', () => {
    const vault = new SecretVault({ keyPath, keychain: fakeKeychain().keychain, useKeychain: true });
    expect(vault.open('plain:abc')).toEqual({ value: 'abc', needsResave: true });
    expect(vault.open('abc')).toEqual({ value: 'abc', needsResave: true });
  });
});

describe('shouldUseKeychain', () => {
  const mac = { platform: 'darwin', isPackaged: true, execPath: '/Applications/CLUI.app/Contents/MacOS/CLUI' };
  const signed = 'Identifier=com.clui.app\nAuthority=Developer ID Application: Example GmbH (ABCDE12345)\nTeamIdentifier=ABCDE12345\n';
  const adhoc = 'Identifier=Electron\nSignature=adhoc\nTeamIdentifier=not set\n';

  it('uses the Keychain only for a Developer ID signed Mac app', () => {
    const inspect = vi.fn(() => signed);
    expect(shouldUseKeychain(mac, inspect)).toBe(true);
    expect(inspect).toHaveBeenCalledWith('/Applications/CLUI.app');
  });

  it.each([
    ['an ad-hoc signed app', adhoc],
    ['an Apple Development (non-distribution) signature', 'Authority=Apple Development: Someone (XYZ)\nTeamIdentifier=ABCDE12345\n'],
    ['a team id without a Developer ID authority', 'TeamIdentifier=ABCDE12345\n'],
    ['an unreadable signature', ''],
  ])('uses the local key for %s', (_label, report) => {
    expect(shouldUseKeychain(mac, () => report)).toBe(false);
  });

  it('uses the local key in development and when codesign fails', () => {
    const inspect = vi.fn(() => signed);
    expect(shouldUseKeychain({ ...mac, isPackaged: false }, inspect)).toBe(false);
    expect(inspect).not.toHaveBeenCalled();
    expect(shouldUseKeychain(mac, () => { throw new Error('codesign missing'); })).toBe(false);
  });

  it('leaves Windows and Linux on the OS credential store', () => {
    expect(shouldUseKeychain({ platform: 'win32', isPackaged: true, execPath: 'C:\\\\CLUI\\\\CLUI.exe' }, () => adhoc)).toBe(true);
    expect(shouldUseKeychain({ platform: 'linux', isPackaged: false, execPath: '/usr/bin/clui' }, () => adhoc)).toBe(true);
  });
});
