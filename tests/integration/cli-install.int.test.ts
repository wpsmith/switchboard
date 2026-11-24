// The conflict check and the install against a real login zsh (spec 5.5, plan Task 8). No mocks: a temp ZDOTDIR
// stands in for the user's zsh config, and temp folders for the bin folders. Nothing touches a real PATH folder.
import { afterAll, describe, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureInstalled, uninstall, whatIs } from '../../src/main/cli/install';
import { Core } from '../../src/main/core';
import { Repo } from '../../src/main/store/repo';
import { openDb } from '../../src/main/store/db';
import { AskDetector } from '../../src/main/asks/detector';
import { Sender } from '../../src/main/send/sender';
import type { CommandRunner } from '../../src/shared/types';
import { tempSettings } from '../helpers/settings';

vi.setConfig({ testTimeout: 60_000 }); // each check starts a login shell

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-install-int-')));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const zdot = path.join(tmp, 'zdot');
const bin = path.join(tmp, 'bin');
fs.mkdirSync(zdot);
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'sbprog'), '#!/bin/sh\n', { mode: 0o755 });
// A PATH of the temp bin folder and the system's own, so no program the user installed can answer. The .zshrc sets it
// again: /etc/zprofile's path_helper adds /etc/paths.d folders (Homebrew's), where a real `switchboard` may be linked.
const PATH = `${bin}:/usr/bin:/bin`;
fs.writeFileSync(path.join(zdot, '.zshrc'), `alias sbx=ls\nfunction sbf(){ :; }\nexport PATH='${PATH}'\n`);
const env = { ...process.env, ZDOTDIR: zdot, PATH };

async function until(f: () => boolean, ms = 30_000): Promise<void> {
  for (const t0 = Date.now(); !f(); await new Promise((r) => setTimeout(r, 50))) if (Date.now() - t0 > ms) throw new Error('timed out');
}

describe('whatIs, in a real login zsh', () => {
  test('names each kind of conflict, and null for a free name', async () => {
    expect(await whatIs('sbx', '/bin/zsh', env)).toBe('an alias');
    expect(await whatIs('sbf', '/bin/zsh', env)).toBe('a shell function');
    expect(await whatIs('cd', '/bin/zsh', env)).toBe('a builtin');
    expect(await whatIs('while', '/bin/zsh', env)).toBe('a reserved word');
    expect(await whatIs('sbprog', '/bin/zsh', env)).toBe(path.join(bin, 'sbprog'));
    expect(await whatIs('sbfree123', '/bin/zsh', env)).toBeNull();
  });

  test('a login shell slower than 5 s still answers', async () => {
    const slow = path.join(tmp, 'zdot-slow');
    fs.mkdirSync(slow);
    fs.writeFileSync(path.join(slow, '.zshrc'), 'sleep 6\n');
    expect(await whatIs('sbfree123', '/bin/zsh', { ...env, ZDOTDIR: slow })).toBeNull();
  });

  test('a shell that exits before the check throws: it never counts as free', async () => {
    const dead = path.join(tmp, 'zdot-dead');
    fs.mkdirSync(dead);
    fs.writeFileSync(path.join(dead, '.zshrc'), 'exit 1\n');
    await expect(whatIs('sbfree123', '/bin/zsh', { ...env, ZDOTDIR: dead })).rejects.toThrow("Couldn't check");
  });
});

test('ensureInstalled links into the temp bin folder, and uninstall removes only its links', async () => {
  const bundle = '/Applications/Switchboard test.app'; // never created: a link may point at a path that isn't there
  const script = `${bundle}/Contents/Resources/bin/switchboard`;
  fs.symlinkSync('/bin/ls', path.join(bin, 'other'));
  const r = await ensureInstalled({ bundle, binDirs: [bin], shell: '/bin/zsh', env, path: PATH, settings: { aliases: {}, allowSend: false, shortName: 'sbfree123' } });
  expect(r.installed).toBe(true);
  expect(fs.readlinkSync(path.join(bin, 'switchboard'))).toBe(script);
  expect(fs.readlinkSync(path.join(bin, 'sbfree123'))).toBe(script);

  const taken = await ensureInstalled({ bundle, binDirs: [bin], shell: '/bin/zsh', env, path: PATH, settings: { aliases: {}, allowSend: false, installed: true, shortName: 'sbf' } });
  expect(taken.note).toBe('`sbf` is already a shell function');
  expect(fs.existsSync(path.join(bin, 'sbf'))).toBe(false);

  uninstall([bin], bundle);
  expect(fs.readdirSync(bin).sort()).toEqual(['other', 'sbprog']);
});

// MOCK: a runner that answers nothing stands in for tmux and claude; Core never starts polling here.
test("Core's commands: the first install offers Undo, Undo uninstalls and is remembered, Install puts it back", async () => {
  vi.stubEnv('ZDOTDIR', zdot); // Core's conflict check runs the login shell with the process's env
  const dir = fs.mkdtempSync(path.join(tmp, 'core-'));
  const cbin = path.join(dir, 'bin');
  fs.mkdirSync(cbin);
  vi.stubEnv('PATH', `${cbin}:${PATH}`);
  const runner: CommandRunner = { machine: 'local', run: async () => ({ code: 0, stdout: '', stderr: '' }), stream: () => { throw new Error('not used'); } };
  const settings = tempSettings(dir);
  const core = new Core({
    repo: new Repo(openDb(':memory:')), settings, runners: new Map([['local', runner]]),
    sender: new Sender({ runnerFor: () => runner, machineState: () => 'connected' }),
    detector: new AskDetector({ classify: null, minModelChars: 10, idGen: () => 'a' }), classifier: { status: () => 'rules-only' },
    pollMs: 1000, now: Date.now, projectsDir: path.join(dir, 'projects'),
    cli: { bundle: '/Applications/Switchboard test.app', binDirs: [cbin], shell: '/bin/zsh' }
  });
  const ui = { kind: 'ui' } as const;
  try {
    expect(await core.ensureCli()).toBe('Installed the `switchboard` command.');
    expect(core.snapshot().cliNote).toEqual({ text: 'Installed the `switchboard` command.', undo: true });
    expect(settings.get().cli.installed).toBe(true);

    expect((await core.commands.execute('app.uninstallCommand', {}, ui, settings.get())).ok).toBe(true);
    expect(fs.readdirSync(cbin)).toEqual([]);
    expect(settings.get().cli.installed).toBe(false);
    expect(core.snapshot().cliNote).toBeUndefined();
    expect(await core.ensureCli()).toBeUndefined(); // the next launch leaves it uninstalled
    expect(fs.readdirSync(cbin)).toEqual([]);

    expect(await core.commands.execute('app.installCommand', {}, ui, settings.get())).toEqual({ ok: true, value: 'Installed the `switchboard` command.' });
    expect(fs.readdirSync(cbin)).toEqual(['switchboard']);
  } finally {
    vi.unstubAllEnvs();
  }
});

// The cli.installed switch in All settings, or the key in settings.json, does what Install and Uninstall do.
test('cli.installed, set in All settings or by hand in settings.json, installs and uninstalls the command', async () => {
  vi.stubEnv('ZDOTDIR', zdot);
  const dir = fs.mkdtempSync(path.join(tmp, 'core-'));
  const cbin = path.join(dir, 'bin');
  fs.mkdirSync(cbin);
  vi.stubEnv('PATH', `${cbin}:${PATH}`);
  const runner: CommandRunner = { machine: 'local', run: async () => ({ code: 0, stdout: '', stderr: '' }), stream: () => { throw new Error('not used'); } };
  const settings = tempSettings(dir);
  const core = new Core({
    repo: new Repo(openDb(':memory:')), settings, runners: new Map([['local', runner]]),
    sender: new Sender({ runnerFor: () => runner, machineState: () => 'connected' }),
    detector: new AskDetector({ classify: null, minModelChars: 10, idGen: () => 'a' }), classifier: { status: () => 'rules-only' },
    pollMs: 1000, now: Date.now, projectsDir: path.join(dir, 'projects'),
    cli: { bundle: '/Applications/Switchboard test.app', binDirs: [cbin], shell: '/bin/zsh' }
  });
  const settled = async (): Promise<void> => void (await core.ensureCli().catch(() => {})); // waits for the queued check
  try {
    await core.ensureCli();
    expect(fs.readdirSync(cbin)).toEqual(['switchboard']);

    await core.api.updateSettings({ cli: { installed: false } }); // the All settings checkbox
    await until(() => fs.readdirSync(cbin).length === 0);
    expect(core.snapshot().cliNote).toBeUndefined();

    await core.api.updateSettings({ cli: { installed: true } });
    await until(() => fs.readdirSync(cbin).includes('switchboard'));
    await core.api.updateSettings({ cli: { shortName: 'sbfree124' } }); // cli.shortName, live
    await until(() => fs.readdirSync(cbin).includes('sbfree124'));

    fs.writeFileSync(path.join(dir, 'User', 'settings.json'), '{ "cli.installed": false }'); // by hand
    settings.load();
    core.settingsChanged();
    await until(() => fs.readdirSync(cbin).length === 0); // the short name's link too
    await settled();
    expect(fs.readdirSync(cbin)).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
  }
});
