// Core's check of the `switchboard` command (spec 5.5) when the login shell is too slow to answer, as on a loaded Mac.
// MOCK: `whatIs` stands in for the login shell (the integration test runs a real zsh); the Repo is real, on in-memory SQLite.
import { afterEach, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Core } from '../../src/main/core';
import { ShellSlow } from '../../src/main/cli/install';
import { Repo } from '../../src/main/store/repo';
import { openDb } from '../../src/main/store/db';
import { AskDetector } from '../../src/main/asks/detector';
import { Sender } from '../../src/main/send/sender';
import { tempSettings } from '../helpers/settings';

let core: Core, tmp: string;
afterEach(async () => {
  await core.stop();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function until(f: () => boolean, ms = 3000): Promise<void> {
  for (const t0 = Date.now(); !f(); await new Promise((r) => setTimeout(r, 10))) if (Date.now() - t0 > ms) throw new Error('timed out');
}

async function launch(whatIs: (n: string) => Promise<string | null>) {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-core-cli-')));
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  vi.stubEnv('PATH', `${bin}:/usr/bin:/bin`); // ensureInstalled links into the first writable folder on PATH
  core = new Core({
    repo: new Repo(openDb(':memory:')), settings: tempSettings(tmp), runners: new Map(),
    sender: new Sender({ runnerFor: () => undefined as never, machineState: () => 'connected' }),
    detector: new AskDetector({ classify: async () => null, minModelChars: 10, idGen: () => 'x' }), classifier: { status: () => 'model' },
    pollMs: 60_000, now: Date.now, projectsDir: tmp,
    cli: { bundle: '/Applications/Switchboard test.app', binDirs: [bin], shell: '/bin/zsh', whatIs }, cliRetryMs: [20, 40]
  });
  await core.start();
  return bin;
}

test('a shell too slow to answer shows no note, and the check runs again later and installs', async () => {
  let calls = 0;
  const bin = await launch(async (n) => {
    if (++calls <= 2) throw new ShellSlow(`Couldn't check \`${n}\` in your shell.`);
    return null;
  });
  expect(await core.ensureCli()).toBe('Your shell was too slow to answer, so Switchboard will check the switchboard command again soon.');
  expect(core.snapshot().cliNote).toBeUndefined();
  await until(() => fs.readdirSync(bin).includes('switchboard'));
  expect(calls).toBe(3);
  expect(core.snapshot().cliNote).toEqual({ text: 'Installed the `switchboard` command.', undo: true });
});

test('a shell that answers wrongly still shows its note, with no retry', async () => {
  let calls = 0;
  await launch(async (n) => {
    calls++;
    throw new Error(`Couldn't check \`${n}\` in your shell.`);
  });
  expect(await core.ensureCli()).toBe("Couldn't install the switchboard command: Couldn't check `switchboard` in your shell.");
  await new Promise((r) => setTimeout(r, 100));
  expect(calls).toBe(1);
});
