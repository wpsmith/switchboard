// Installing the `switchboard` command (spec 5.5, plan Task 8). Real temp folders stand in for the bin folders;
// MOCK: `whatIs` is a lookup table here, in place of the login shell (the integration test runs a real zsh).
import { afterAll, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureInstalled, INSTALLED, uninstall, validShortName } from '../../../src/main/cli/install';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-install-')));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const BUNDLE = '/Applications/Switchboard.app';
const SCRIPT = `${BUNDLE}/Contents/Resources/bin/switchboard`;
const CLI = { aliases: {}, allowSend: false };
let n = 0;

/** Three bin folders, made fresh: the first is read-only, the third is off PATH. */
function bins() {
  const root = fs.mkdtempSync(path.join(tmp, `b${n++}-`));
  const [ro, a, off] = ['ro', 'a', 'off'].map((d) => path.join(root, d));
  for (const d of [ro, a, off]) fs.mkdirSync(d);
  fs.chmodSync(ro, 0o555);
  return { ro, a, off, binDirs: [ro, a, off], path: `${ro}:${a}:/usr/bin` };
}
const free = async () => null;
/** A bundle on disk with the script and an Info.plist naming `id`; returns its script's path. */
function app(name: string, id: string): string {
  const b = path.join(fs.mkdtempSync(path.join(tmp, 'apps-')), `${name}.app`);
  fs.mkdirSync(path.join(b, 'Contents/Resources/bin'), { recursive: true });
  fs.writeFileSync(path.join(b, 'Contents/Info.plist'), `<plist><dict>\n  <key>CFBundleIdentifier</key>\n  <string>${id}</string>\n</dict></plist>`);
  fs.writeFileSync(path.join(b, 'Contents/Resources/bin/switchboard'), '#!/bin/sh\n', { mode: 0o755 });
  return path.join(b, 'Contents/Resources/bin/switchboard');
}
const linkAt = (p: string) => (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() ? fs.readlinkSync(p) : null);

describe('ensureInstalled', () => {
  test('does nothing when the app is not under /Applications', async () => {
    const b = bins();
    const r = await ensureInstalled({ bundle: '/Users/x/Downloads/Switchboard.app', ...b, shell: '/bin/zsh', settings: CLI, whatIs: free });
    expect(r).toEqual({ installed: false });
    expect(fs.readdirSync(b.a)).toEqual([]);
  });

  test('does nothing when the user uninstalled it (installed: false)', async () => {
    const b = bins();
    const r = await ensureInstalled({ bundle: BUNDLE, ...b, shell: '/bin/zsh', settings: { ...CLI, installed: false }, whatIs: free });
    expect(r).toEqual({ installed: false });
    expect(fs.readdirSync(b.a)).toEqual([]);
  });

  test('links into the first folder that is on PATH and writable, and says so', async () => {
    const b = bins();
    const r = await ensureInstalled({ bundle: BUNDLE, ...b, shell: '/bin/zsh', settings: CLI, whatIs: free });
    expect(r).toEqual({ installed: true, note: INSTALLED });
    expect(linkAt(path.join(b.a, 'switchboard'))).toBe(SCRIPT);
    expect(fs.readdirSync(b.ro)).toEqual([]);
  });

  test('leaves a switchboard that is not ours alone, and names it', async () => {
    const b = bins();
    const r = await ensureInstalled({ bundle: BUNDLE, ...b, shell: '/bin/zsh', settings: CLI, whatIs: async () => '/usr/local/bin/switchboard' });
    expect(r).toEqual({ installed: false, note: '`switchboard` is already /usr/local/bin/switchboard' });
    expect(fs.readdirSync(b.a)).toEqual([]);
  });

  test('a file of that name in the target folder counts as a conflict', async () => {
    const b = bins();
    fs.writeFileSync(path.join(b.a, 'switchboard'), 'mine');
    const r = await ensureInstalled({ bundle: BUNDLE, ...b, shell: '/bin/zsh', settings: CLI, whatIs: free });
    expect(r).toEqual({ installed: false, note: `\`switchboard\` is already ${path.join(b.a, 'switchboard')}` });
    expect(fs.readFileSync(path.join(b.a, 'switchboard'), 'utf8')).toBe('mine');
  });

  test('repairs a link of ours into an old bundle, silently', async () => {
    const b = bins();
    fs.symlinkSync(app('Switchboard old', 'com.switchboard.app'), path.join(b.a, 'switchboard'));
    const p = path.join(b.a, 'switchboard');
    const r = await ensureInstalled({ bundle: BUNDLE, ...b, shell: '/bin/zsh', settings: { ...CLI, installed: true }, whatIs: async () => p });
    expect(r).toEqual({ installed: true });
    expect(linkAt(p)).toBe(SCRIPT);
  });

  test('never repairs a link into another app named Switchboard, or into a bundle that is gone', async () => {
    const b = bins();
    const theirs = app('Switchboard', 'com.example.switchboard');
    const gone = '/Applications/Switchboard gone.app/Contents/Resources/bin/switchboard';
    fs.symlinkSync(theirs, path.join(b.a, 'switchboard'));
    fs.symlinkSync(gone, path.join(b.a, 'sb'));
    const r = await ensureInstalled({ bundle: BUNDLE, ...b, shell: '/bin/zsh', settings: { ...CLI, installed: true, shortName: 'sb' }, whatIs: async (x) => (x === 'switchboard' ? path.join(b.a, x) : null) });
    expect(r).toEqual({ installed: false, note: `\`switchboard\` is already ${path.join(b.a, 'switchboard')} \`sb\` is already ${path.join(b.a, 'sb')}` });
    expect(linkAt(path.join(b.a, 'switchboard'))).toBe(theirs);
    expect(linkAt(path.join(b.a, 'sb'))).toBe(gone);
  });

  test('says when no folder on PATH can take it', async () => {
    const b = bins();
    const r = await ensureInstalled({ bundle: BUNDLE, ...b, path: `${b.ro}:/usr/bin`, shell: '/bin/zsh', settings: CLI, whatIs: free });
    expect(r.installed).toBe(false);
    expect(r.note).toContain('export PATH="$HOME/.local/bin:$PATH"');
  });

  test('a free short name gets a second link; a taken one is left, with what it is', async () => {
    const b = bins();
    const r = await ensureInstalled({ bundle: BUNDLE, ...b, shell: '/bin/zsh', settings: { ...CLI, shortName: 'sb' }, whatIs: free });
    expect(r.installed).toBe(true);
    expect(linkAt(path.join(b.a, 'sb'))).toBe(SCRIPT);

    const c = bins();
    const taken = await ensureInstalled({ bundle: BUNDLE, ...c, shell: '/bin/zsh', settings: { ...CLI, shortName: 'sb' }, whatIs: async (x) => (x === 'sb' ? 'a shell function' : null) });
    expect(taken.note).toBe(`${INSTALLED} \`sb\` is already a shell function`);
    expect(linkAt(path.join(c.a, 'sb'))).toBeNull();
  });

  test('warns, and changes nothing, when something else now takes precedence over the short name', async () => {
    const b = bins();
    fs.symlinkSync(SCRIPT, path.join(b.a, 'switchboard'));
    fs.symlinkSync(SCRIPT, path.join(b.a, 'sb'));
    const look = async (x: string) => (x === 'sb' ? '/opt/homebrew/bin/sb' : path.join(b.a, x));
    const r = await ensureInstalled({ bundle: BUNDLE, ...b, shell: '/bin/zsh', settings: { ...CLI, installed: true, shortName: 'sb' }, whatIs: look });
    expect(r).toEqual({ installed: true, note: '`sb` now runs /opt/homebrew/bin/sb, not Switchboard' });
    expect(linkAt(path.join(b.a, 'sb'))).toBe(SCRIPT);
  });

  test('clearing the short name removes its link, and only ours', async () => {
    const b = bins();
    fs.symlinkSync(SCRIPT, path.join(b.a, 'switchboard'));
    fs.symlinkSync(SCRIPT, path.join(b.a, 'sb'));
    fs.symlinkSync(SCRIPT, path.join(b.a, 'swb')); // made by hand: not the short name that was set
    fs.symlinkSync('/bin/ls', path.join(b.a, 'other'));
    fs.symlinkSync(app('Switchboard', 'com.example.switchboard'), path.join(b.off, 'sb'));
    const r = await ensureInstalled({ bundle: BUNDLE, ...b, shell: '/bin/zsh', settings: { ...CLI, installed: true }, drop: 'sb', whatIs: async (x) => path.join(b.a, x) });
    expect(r).toEqual({ installed: true });
    expect(fs.readdirSync(b.a).sort()).toEqual(['other', 'swb', 'switchboard']);
    expect(fs.readdirSync(b.off)).toEqual(['sb']);
  });

  test('an invalid short name is not installed', async () => {
    const b = bins();
    const r = await ensureInstalled({ bundle: BUNDLE, ...b, shell: '/bin/zsh', settings: { ...CLI, shortName: '-x' }, whatIs: free });
    expect(r.note).toContain("`-x` can't be a short name");
    expect(fs.readdirSync(b.a)).toEqual(['switchboard']);
  });
});

test('uninstall removes only links into a Switchboard bundle, by its bundle ID', () => {
  const b = bins();
  fs.symlinkSync(SCRIPT, path.join(b.a, 'switchboard'));
  fs.symlinkSync(path.relative(b.off, app('Old', 'com.switchboard.app')), path.join(b.off, 'sb')); // relative, to an older copy
  fs.symlinkSync('/bin/ls', path.join(b.a, 'other'));
  fs.symlinkSync(app('Switchboard', 'com.example.switchboard'), path.join(b.a, 'theirs'));
  fs.symlinkSync('/Applications/Switchboard gone.app/Contents/Resources/bin/switchboard', path.join(b.a, 'gone'));
  fs.writeFileSync(path.join(b.off, 'switchboard'), 'mine');
  expect(uninstall(b.binDirs, BUNDLE).sort()).toEqual([path.join(b.a, 'switchboard'), path.join(b.off, 'sb')].sort());
  expect(fs.readdirSync(b.a).sort()).toEqual(['gone', 'other', 'theirs']);
  expect(fs.readdirSync(b.off)).toEqual(['switchboard']);
});

test('validShortName', () => {
  expect(validShortName('sb')).toBe(true);
  expect(validShortName('s_b-2')).toBe(true);
  expect(validShortName('-x')).toBe(false);
  expect(validShortName('switchboard')).toBe(false);
  expect(validShortName('Sb')).toBe(false);
  expect(validShortName('s b')).toBe(false);
  expect(validShortName('')).toBe(false);
});
