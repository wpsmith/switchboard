// API keys (spec 6.4.1): kept encrypted in the data folder, never in settings.json. MOCK: the crypt stands in for
// Electron's safeStorage (the macOS Keychain), which only runs inside Electron; it reverses and base64s, so a test
// can tell the plaintext never reaches the file.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Secrets, type Crypt } from '../../../src/main/config/secrets';

const crypt = (available = true): Crypt => ({
  available: () => available,
  encrypt: (s) => Buffer.from([...s].reverse().join(''), 'utf8'),
  decrypt: (b) => [...b.toString('utf8')].reverse().join('')
});

const dirs: string[] = [];
const file = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-secrets-'));
  dirs.push(d);
  return path.join(d, 'secrets.json');
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('Secrets', () => {
  it('saves a key encrypted, owner-only, and reads it back after a restart', () => {
    const f = file();
    new Secrets(f, crypt()).set('gateway', ' sk-test-123 ');
    const text = fs.readFileSync(f, 'utf8');
    expect(text).not.toContain('sk-test-123');
    expect(fs.statSync(f).mode & 0o777).toBe(0o600);
    const again = new Secrets(f, crypt());
    expect(again.get('gateway')).toBe('sk-test-123'); // trimmed
    expect(again.list()).toEqual({ bedrock: false, gateway: true });
  });

  it('clears one key and keeps the other', () => {
    const s = new Secrets(file(), crypt());
    s.set('gateway', 'a');
    s.set('bedrock', 'b');
    s.clear('gateway');
    expect(s.get('gateway')).toBeUndefined();
    expect(s.get('bedrock')).toBe('b');
  });

  it("refuses to save when the keychain isn't available, an unknown name, or an empty key", () => {
    const f = file();
    expect(() => new Secrets(f, crypt(false)).set('gateway', 'a')).toThrow(/keychain/i);
    expect(fs.existsSync(f)).toBe(false);
    const s = new Secrets(f, crypt());
    expect(() => s.set('nope' as never, 'a')).toThrow();
    expect(() => s.set('gateway', '   ')).toThrow();
    expect(() => s.set('gateway', 7 as never)).toThrow();
  });

  it('a missing, broken or undecryptable file reads as no keys', () => {
    const f = file();
    expect(new Secrets(f, crypt()).list()).toEqual({ bedrock: false, gateway: false });
    fs.writeFileSync(f, '{ not json');
    expect(new Secrets(f, crypt()).get('gateway')).toBeUndefined();
    fs.writeFileSync(f, JSON.stringify({ gateway: 'x' }));
    const bad: Crypt = { ...crypt(), decrypt: () => { throw new Error('no keychain'); } };
    expect(new Secrets(f, bad).get('gateway')).toBeUndefined();
  });
});
