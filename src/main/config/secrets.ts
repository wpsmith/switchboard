// API keys (spec 6.4.1): encrypted with Electron's safeStorage (a key in the macOS Keychain) and kept in the data
// folder, owner-only. Never in settings.json, never logged, never sent to the window: the Snapshot only says which exist.
import fs from 'node:fs';
import type { SecretName } from '../../shared/types';
import { SECRET_NAMES } from '../../shared/defaults';

/** safeStorage's shape, so tests can pass their own. */
export interface Crypt {
  available(): boolean;
  encrypt(s: string): Buffer;
  decrypt(b: Buffer): string;
}

const MAX_LEN = 8_192;

export class Secrets {
  private saved: Partial<Record<SecretName, string>> | null = null; // name -> base64 ciphertext, read once

  constructor(
    private readonly file: string,
    private readonly crypt: Crypt
  ) {}

  get(name: SecretName): string | undefined {
    const b = this.read()[name];
    if (!b) return undefined;
    try {
      return this.crypt.decrypt(Buffer.from(b, 'base64'));
    } catch {
      return undefined; // the Keychain refused, or the file came from another Mac
    }
  }

  list(): Record<SecretName, boolean> {
    const r = this.read();
    return Object.fromEntries(SECRET_NAMES.map((n) => [n, !!r[n]])) as Record<SecretName, boolean>;
  }

  /** IPC hands these over unchecked, so the name and value are checked here. */
  set(name: SecretName, value: string): void {
    check(name);
    const v = typeof value === 'string' ? value.trim() : '';
    if (!v || v.length > MAX_LEN) throw new Error('Paste the key first.');
    if (!this.crypt.available()) throw new Error("This Mac's keychain isn't available, so the key wasn't saved.");
    this.write({ ...this.read(), [name]: this.crypt.encrypt(v).toString('base64') });
  }

  clear(name: SecretName): void {
    check(name);
    const { [name]: _gone, ...rest } = this.read();
    this.write(rest);
  }

  private read(): Partial<Record<SecretName, string>> {
    if (this.saved) return this.saved;
    try {
      const v = JSON.parse(fs.readFileSync(this.file, 'utf8')) as unknown;
      this.saved = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<SecretName, string>) : {};
    } catch {
      this.saved = {}; // none saved yet, or not ours to read
    }
    return this.saved;
  }

  private write(next: Partial<Record<SecretName, string>>): void {
    fs.writeFileSync(this.file, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 }); // only this app ever creates it
    this.saved = next;
  }
}

function check(name: SecretName): void {
  if (!SECRET_NAMES.includes(name)) throw new Error(`There's no key called ${String(name)}.`);
}
