// What Setup installed (setup spec 3.3): managed.json in a temp data folder, real files and their SHA-256. No mocks.
import { afterAll, describe, expect, test } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hashOf, howTo, isManaged, readManaged, recordManaged } from '../../../src/main/setup/managed';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-managed-')));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const data = path.join(tmp, 'data');
const bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

describe('managed.json', () => {
  test('empty before anything was installed', () => {
    expect(readManaged(data)).toEqual({});
  });

  test('records each install, in place of the last one for that tool, and leaves nothing half-written', async () => {
    recordManaged(data, 'gh', { path: '/x/gh', version: '2.96.0', sha256: 'a'.repeat(64), at: 1 });
    recordManaged(data, 'tmux', { path: '/x/tmux', version: '3.8', sha256: 'b'.repeat(64), at: 2 });
    recordManaged(data, 'gh', { path: '/x/gh', version: '2.106.0', sha256: 'c'.repeat(64), at: 3 });
    expect(readManaged(data)).toEqual({
      gh: { path: '/x/gh', version: '2.106.0', sha256: 'c'.repeat(64), at: 3 },
      tmux: { path: '/x/tmux', version: '3.8', sha256: 'b'.repeat(64), at: 2 }
    });
    expect(fs.readdirSync(path.join(data, 'setup'))).toEqual(['managed.json']);
  });

  test('a file that isn\'t JSON reads as nothing installed', () => {
    const d = path.join(tmp, 'bad');
    fs.mkdirSync(path.join(d, 'setup'), { recursive: true });
    fs.writeFileSync(path.join(d, 'setup/managed.json'), '{nope');
    expect(readManaged(d)).toEqual({});
  });
});

describe('isManaged', () => {
  const gh = path.join(bin, 'gh');
  fs.writeFileSync(gh, 'gh 1');

  test('the recorded path with the recorded SHA-256', async () => {
    expect(await hashOf(gh)).toBe(sha('gh 1'));
    recordManaged(data, 'gh', { path: gh, version: '1', sha256: sha('gh 1'), at: 1 });
    expect(await isManaged(data, 'gh', gh)).toBe(true);
  });

  test('not when the file changed since, is another path or another tool, or is gone', async () => {
    expect(await isManaged(data, 'herdr', gh)).toBe(false);
    expect(await isManaged(data, 'gh', path.join(tmp, 'gh'))).toBe(false);
    fs.writeFileSync(gh, 'gh 2 (brew put it here)');
    expect(await isManaged(data, 'gh', gh)).toBe(false);
    fs.rmSync(gh);
    expect(await isManaged(data, 'gh', gh)).toBe(false);
  });

  test('not when the path is now a link, even to the same bytes', async () => {
    const real = path.join(tmp, 'real-herdr');
    fs.writeFileSync(real, 'herdr');
    const link = path.join(bin, 'herdr');
    fs.symlinkSync(real, link);
    recordManaged(data, 'herdr', { path: link, version: '1', sha256: sha('herdr'), at: 1 });
    expect(await isManaged(data, 'herdr', link)).toBe(false);
  });

  test('an app is hashed by its Info.plist', async () => {
    const app = path.join(tmp, 'Ollama.app');
    fs.mkdirSync(path.join(app, 'Contents'), { recursive: true });
    fs.writeFileSync(path.join(app, 'Contents/Info.plist'), '<plist/>');
    expect(await hashOf(app)).toBe(sha('<plist/>'));
    recordManaged(data, 'ollama', { path: app, version: '0.40.19', sha256: sha('<plist/>'), at: 1 });
    expect(await isManaged(data, 'ollama', app)).toBe(true);
  });
});

describe('howTo: updating a copy Setup didn\'t install', () => {
  test('brew for Homebrew\'s, herdr update for herdr, else the way it was installed', () => {
    expect(howTo('gh', '/opt/homebrew/bin/gh')).toBe('Run `brew upgrade gh`.');
    expect(howTo('tmux', '/opt/homebrew/bin/tmux')).toBe('Run `brew upgrade tmux`.');
    expect(howTo('herdr', '/opt/homebrew/bin/herdr')).toBe('Run `brew upgrade herdr`.');
    expect(howTo('ollama', '/opt/homebrew/bin/ollama')).toBe('Run `brew upgrade ollama`.');
    expect(howTo('herdr', '/Users/x/.local/bin/herdr')).toBe('Run `herdr update`.');
    expect(howTo('gh', '/usr/local/bin/gh')).toBe('Update it the way you installed it.');
  });
});
