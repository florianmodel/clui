import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
const crypto = vi.hoisted(() => ({ available: vi.fn(() => true), encrypt: vi.fn((s: string) => Buffer.from(s).reverse()), decrypt: vi.fn((b: Buffer) => Buffer.from(b).reverse().toString()) }));
vi.mock('electron', () => ({ safeStorage: { isEncryptionAvailable: crypto.available, encryptString: crypto.encrypt, decryptString: crypto.decrypt } }));
import { BuildSettingsStore } from './BuildSettingsStore.js';

const roots: string[] = [];
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clui-build-settings-test-'));
  roots.push(root);
  const file = path.join(root, 'settings.json');
  return { file, store: new BuildSettingsStore(file) };
}
afterEach(() => {
  crypto.available.mockReturnValue(true);
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('source build credential boundary', () => {
  it('fails closed without OS encryption and writes no token', () => {
    const { file, store } = setup();
    crypto.available.mockReturnValue(false);
    expect(() => store.configure({ repository: 'owner/builds', ref: 'main', token: 'secret' })).toThrow('Secure token storage');
    expect(fs.existsSync(file)).toBe(false);
  });
  it('exposes only a token boolean and preserves the token on nonsecret edits', () => {
    const { file, store } = setup();
    store.configure({ repository: 'owner/builds', ref: 'main', token: 'private-token' });
    store.configure({ repository: 'owner/builds', ref: 'v1' });
    expect(store.settings()).toEqual({ repository: 'owner/builds', ref: 'v1', hasToken: true });
    expect(fs.readFileSync(file, 'utf8')).not.toContain('private-token');
    expect(store.token()).toBe('private-token');
  });
  it('rejects path/ref traversal at the runtime boundary', () => {
    const { store } = setup();
    for (const ref of ['../main', 'a/../main', 'main;bad', 'x.lock', '.hidden']) {
      expect(() => store.configure({ repository: 'owner/builds', ref, token: 'secret' })).toThrow();
    }
  });
  it('does not read symlinked settings', () => {
    const { file, store } = setup();
    const target = `${file}.external`;
    fs.writeFileSync(target, JSON.stringify({ repository: 'owner/builds', ref: 'main', encryptedToken: 'enc:c2VjcmV0' }));
    fs.symlinkSync(target, file);
    expect(store.settings()).toBeNull();
    expect(store.token()).toBeNull();
  });
});
