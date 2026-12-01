// The `switchboard` terminal command (spec 5.6, plan Task 7): the real built out/cli/switchboard.js, run with
// Electron's own Node as the shipped script does, against a real socket server in this process.
// MOCK: FakeCore (tests/fixtures/snapshot-core.json) stands in for Core behind the registry; a stub `open`
// first on PATH stands in for `open -b com.switchboard.app`, so no test ever starts the real app.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { execFile, spawn } from 'node:child_process';
import { connect } from 'node:net';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeCore } from '../../src/main/fake-core';
import { registerBuiltins } from '../../src/main/commands/builtins';
import { SEND_OFF } from '../../src/main/commands/registry';
import { cliHandler, MAX_REQUEST, startCliServer } from '../../src/main/cli/server';

const REPO = path.resolve(__dirname, '../..');
const CLI = path.join(REPO, 'out/cli/switchboard.js');
const SCRIPT = path.join(REPO, 'resources/bin/switchboard');
const ELECTRON = createRequire(import.meta.url)('electron') as string;
const FIXTURE = fs.readFileSync(path.join(REPO, 'tests/fixtures/snapshot-core.json'), 'utf8');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-cli-')));
const stubs = path.join(tmp, 'stubs');
const opened = path.join(tmp, 'opened');

type Run = { code: number; stdout: string; stderr: string; ms: number };
/** Runs a program with the test's data folder and the stub `open`; never throws on an exit code. */
function run(file: string, args: string[], dataDir: string, extra: Record<string, string> = {}): Promise<Run> {
  const t0 = Date.now();
  const env = { ...process.env, SWITCHBOARD_DATA_DIR: dataDir, PATH: `${stubs}:${process.env.PATH ?? ''}`, ...extra };
  return new Promise((resolve) =>
    execFile(file, args, { env, timeout: 30_000 }, (e, stdout, stderr) =>
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, stdout, stderr, ms: Date.now() - t0 })));
}
const cli = (argv: string[], dataDir: string) => run(ELECTRON, [CLI, ...argv], dataDir, { ELECTRON_RUN_AS_NODE: '1' });
const dataDir = () => fs.mkdtempSync(path.join(tmp, 'd-'));

beforeAll(() => {
  if (!fs.existsSync(CLI)) throw new Error('Run npm run build first: out/cli/switchboard.js is missing');
  fs.mkdirSync(stubs);
  fs.writeFileSync(path.join(stubs, 'open'), `#!/bin/sh\necho "$@" > '${opened}'\n`, { mode: 0o755 });
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('the switchboard command against a running app', () => {
  const data = dataDir();
  const sock = path.join(data, 'cli.sock');
  let close: () => void;
  let f: FakeCore;

  beforeAll(() => {
    f = FakeCore.fromFile(FIXTURE);
    registerBuiltins(f.commands, f.api, { focusWindow: () => {}, toWindow: () => {} });
    close = startCliServer(sock, cliHandler(f.commands, async () => (await f.api.getSnapshot()).settings, '9.9.9'));
  });
  afterAll(() => close());

  test('waiting --json lists the open asks and exits 0', async () => {
    const r = await cli(['waiting', '--json'], data);
    expect(r.code, r.stderr).toBe(0);
    const asks = JSON.parse(r.stdout) as { id: string }[];
    expect(asks.map((a) => a.id).sort()).toEqual(['a1', 'a2', 'a3', 'a4']);
    expect(fs.existsSync(opened)).toBe(false);   // the app was up, so nothing was started
  });

  test('the socket is mode 0600', () => {
    expect(fs.statSync(sock).mode & 0o777).toBe(0o600);
  });

  test('agent.send refuses while cli.allowSend is off, with exit 1 and the exact copy', async () => {
    const r = await cli(['--command', 'agent.send', '--id', 'x', 'hello'], data);
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe(SEND_OFF);
  });

  // Read on each call: a change in Settings applies to the next command, with no restart.
  test('cli.aliases runs a user alias, and cli.allowSend on lets agent.send through, both at once', async () => {
    expect((await cli(['w', '--json'], data)).code, 'no alias yet').toBe(2);
    await f.api.updateSettings({ cli: { aliases: { w: 'waiting' }, allowSend: true } });
    const w = await cli(['w', '--json'], data);
    expect(w.code, w.stderr).toBe(0);
    expect((JSON.parse(w.stdout) as { id: string }[]).map((a) => a.id).sort()).toEqual(['a1', 'a2', 'a3', 'a4']);
    const sent = await cli(['--command', 'agent.send', '--id', (await f.api.getSnapshot()).sessions[0]!.id, 'hello'], data);
    expect(sent.stderr.trim()).not.toBe(SEND_OFF);
    await f.api.updateSettings({ cli: { allowSend: false } });
    expect((await cli(['--command', 'agent.send', '--id', 'x', 'hello'], data)).stderr.trim()).toBe(SEND_OFF);
  });

  // Ask-for-status spec 5.9; FakeCore answers --wait at once with no reply, so it's exit 3 without a real wait.
  test('status finds the agent by name, needs cli.allowSend, and exits 0, 2 or 3', async () => {
    expect(await cli(['status', 'clay'], data)).toMatchObject({ code: 1, stderr: `${SEND_OFF}\n` });
    await f.api.updateSettings({ cli: { allowSend: true } });
    try {
      const sent = await cli(['status', 'clay'], data);
      expect(sent.code, sent.stderr).toBe(0);
      expect(sent.stdout).toMatch(/^Asked for status at \d\d:\d\d\. Typed into tmux pane /);
      expect(await cli(['status', 'stretch'], data)).toMatchObject({ code: 2, stdout: '', stderr: 'Several agents match stretch: stretch-3f, stretch-81.\n' });
      const waited = await cli(['status', 'cutlass', '--wait', '--timeout', '1'], data);
      expect(waited).toMatchObject({ code: 3, stdout: '', stderr: expect.stringContaining('No reply came in time (it was still asked).') });
    } finally {
      await f.api.updateSettings({ cli: { allowSend: false } });
    }
  });

  test('bad usage exits 2, and --version prints the app version', async () => {
    expect((await cli(['nosuch'], data)).code).toBe(2);
    expect(await cli(['--version'], data)).toMatchObject({ code: 0, stdout: '9.9.9\n' });
  });
});

/** Writes raw bytes to a socket and resolves with everything it sends back before it closes. */
function raw(sock: string, data: string): Promise<string> {
  return new Promise((resolve) => {
    let buf = '';
    const c = connect(sock, () => c.write(data));
    c.setEncoding('utf8');
    c.on('data', (d: string) => (buf += d));
    c.on('error', () => {});   // EPIPE when the server cuts an oversize request off mid-write
    c.on('close', () => resolve(buf));
  });
}

describe('the socket server on requests the CLI never sends', () => {
  const sock = path.join(dataDir(), 'cli.sock');
  let calls = 0, close: () => void;
  beforeAll(() => {
    close = startCliServer(sock, async () => (calls++, { exit: 0, stdout: 'ran\n', stderr: '' }));
  });
  afterAll(() => close());

  test('the socket file is 0600 the moment it exists, before listen calls back', () => {
    const s2 = path.join(path.dirname(sock), 'early.sock');
    const close2 = startCliServer(s2, async () => ({ exit: 0, stdout: '', stderr: '' }));
    try {
      expect(fs.statSync(s2).mode & 0o777).toBe(0o600);
    } finally {
      close2();
    }
  });

  test('malformed requests get exit 2 and never reach the handler', async () => {
    for (const bad of ['not json\n', 'null\n', '{"argv":"waiting","cwd":"/"}\n', '{"argv":[1],"cwd":"/"}\n', '{"argv":[]}\n']) {
      expect(JSON.parse(await raw(sock, bad)), bad).toMatchObject({ exit: 2, stdout: '' });
    }
    expect(calls).toBe(0);
  });

  test('a request past the size cap is cut off unanswered', async () => {
    expect(await raw(sock, `{"argv":["${'x'.repeat(MAX_REQUEST)}`)).toBe('');
    expect(calls).toBe(0);
    expect(await raw(sock, '{"argv":[],"cwd":"/"}\n')).toContain('ran');   // and the server still serves the next one
    expect(calls).toBe(1);
  });
});

// Review Focus 5: run during first launch (no socket yet) or while the app is quitting (a stale socket file).
describe('the switchboard command without a running app', () => {
  test('a stale socket file starts the app, then exits 1 "Switchboard didn\'t start" within 16 s', async () => {
    const data = dataDir();
    const sock = path.join(data, 'cli.sock');
    // A socket file nobody listens on: a listener killed outright leaves it behind, as a crash does.
    const child = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(sock)}, () => console.log('up'))`]);
    await new Promise((r) => child.stdout.once('data', r));
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));
    expect(fs.existsSync(sock)).toBe(true);
    fs.rmSync(opened, { force: true });

    const r = await cli(['waiting'], data);
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe("Switchboard didn't start");
    expect(r.ms).toBeLessThan(16_000);
    expect(fs.readFileSync(opened, 'utf8').trim()).toBe('-b com.switchboard.app');
  });

  test('a socket that appears while it waits gets the request', async () => {
    const data = dataDir();
    const f = FakeCore.fromFile(FIXTURE);
    registerBuiltins(f.commands, f.api, { focusWindow: () => {}, toWindow: () => {} });
    let close = () => {};
    const later = setTimeout(() => { close = startCliServer(path.join(data, 'cli.sock'), cliHandler(f.commands, async () => (await f.api.getSnapshot()).settings, '1')); }, 1_500);
    try {
      const r = await cli(['waiting', '--json'], data);
      expect(r.code, r.stderr).toBe(0);
      expect(JSON.parse(r.stdout)).toHaveLength(4);
    } finally {
      clearTimeout(later);
      close();
    }
  });
});

describe('resources/bin/switchboard', () => {
  test('follows its links to the bundle and runs the bundled Node on the CLI file', async () => {
    const app = path.join(tmp, 'Fake.app/Contents');
    fs.mkdirSync(path.join(app, 'MacOS'), { recursive: true });
    fs.mkdirSync(path.join(app, 'Resources/bin'), { recursive: true });
    fs.copyFileSync(SCRIPT, path.join(app, 'Resources/bin/switchboard'));
    fs.chmodSync(path.join(app, 'Resources/bin/switchboard'), 0o755);
    // MOCK: the app's executable just echoes how it was run.
    fs.writeFileSync(path.join(app, 'MacOS/Switchboard'), '#!/bin/sh\nprintf \'%s|\' "$ELECTRON_RUN_AS_NODE" "$@"\n', { mode: 0o755 });
    // An absolute link in one folder, and a relative link to that link in another: the install's shape, plus a short name.
    fs.mkdirSync(path.join(tmp, 'bin'));
    fs.mkdirSync(path.join(tmp, 'bin2'));
    fs.symlinkSync(path.join(app, 'Resources/bin/switchboard'), path.join(tmp, 'bin/switchboard'));
    fs.symlinkSync('../bin/switchboard', path.join(tmp, 'bin2/sb'));
    const r = await run(path.join(tmp, 'bin2/sb'), ['new', '.', '--prompt', 'two words'], tmp);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toBe(`1|${path.join(app, 'Resources/cli/switchboard.js')}|new|.|--prompt|two words|`);
  });
});
