// Runner unit tests.
// MOCK: the SshRunner quoting test puts a fake `ssh` (a temp script that prints its last argument,
// the remote command) first on PATH, so no real connection is made. Everything else is real.
import { afterEach, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalRunner } from '../../../src/main/exec/runner';
import { SshRunner, classifySshError, sshBaseArgs } from '../../../src/main/exec/ssh';

describe('sshBaseArgs', () => {
  test('shares one connection, never prompts, and ends with the host', () => {
    const args = sshBaseArgs({ host: 'cutlass', controlDir: '/d' });
    const joined = args.join(' ');
    for (const opt of ['BatchMode=yes', 'ConnectTimeout=10', 'ControlMaster=auto', 'ControlPath=/d/%C', 'ControlPersist=10m']) {
      expect(joined).toContain(`-o ${opt}`);
    }
    expect(args.at(-1)).toBe('cutlass');
  });

  test('passes a config file with -F and a custom connect timeout', () => {
    const joined = sshBaseArgs({ host: 'h', controlDir: '/d', configFile: '/c/cfg', connectTimeoutS: 3 }).join(' ');
    expect(joined).toContain('-F /c/cfg');
    expect(joined).toContain('-o ConnectTimeout=3');
  });
});

describe('SshRunner', () => {
  const oldPath = process.env.PATH;
  let bin = '';
  afterEach(() => {
    process.env.PATH = oldPath;
    if (bin) fs.rmSync(bin, { recursive: true, force: true });
  });

  test("quotes each argument with shq: echo it's", async () => {
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-fake-ssh-'));
    fs.writeFileSync(path.join(bin, 'ssh'), '#!/bin/sh\nfor a; do last=$a; done\nprintf %s "$last"\n', { mode: 0o755 });
    process.env.PATH = `${bin}:${oldPath}`;
    const r = await new SshRunner({ host: 'cutlass', controlDir: '/d' }).run(['echo', "it's"]);
    expect(r.stdout).toBe(`echo 'it'\\''s'`);
    expect(r.code).toBe(0);
  });

  test('uses the host as its machine id', () => {
    expect(new SshRunner({ host: 'cutlass', controlDir: '/d' }).machine).toBe('cutlass');
  });
});

describe('classifySshError', () => {
  test.each([
    'An error occurred (ExpiredToken) when calling the StartSession operation',
    'Error when retrieving token from sso: The SSO session associated with this profile has expired or is otherwise invalid.',
    'Token has expired and refresh failed'
  ])('signed-out: %s', (stderr) => {
    expect(classifySshError(stderr, 255)).toBe('signed-out');
  });

  test.each([
    'An error occurred (TargetNotConnected) when calling the StartSession operation: i-0 is not connected.',
    'ssh: connect to host 10.0.0.1 port 22: Connection timed out',
    'ssh: connect to host 10.0.0.1 port 22: Operation timed out',
    'ssh: Could not resolve hostname nope: nodename nor servname provided, or not known'
  ])('unreachable: %s', (stderr) => {
    expect(classifySshError(stderr, 255)).toBe('unreachable');
  });

  test('other otherwise', () => {
    expect(classifySshError('Permission denied (publickey).', 255)).toBe('other');
  });
});

describe('LocalRunner', () => {
  test('runs argv without a shell and captures output', async () => {
    const r = await new LocalRunner().run(['printf', '%s', '$HOME; `x`']);
    expect(r).toEqual({ code: 0, stdout: '$HOME; `x`', stderr: '' });
  });

  test('passes input on stdin and uses the given env', async () => {
    const r = await new LocalRunner({ env: { ...process.env, SB_X: 'yes' } }).run(['sh', '-c', 'cat; printf %s "$SB_X"'], { input: 'in-' });
    expect(r.stdout).toBe('in-yes');
  });

  test('a missing binary resolves with a non-zero code', async () => {
    const r = await new LocalRunner().run(['sb-no-such-binary']);
    expect(r.code).not.toBe(0);
  });

  test('times out with a non-zero code within 1 second', async () => {
    const t0 = Date.now();
    const r = await new LocalRunner().run(['sh', '-c', 'sleep 5'], { timeoutMs: 200 });
    expect(r.code).not.toBe(0);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  // Like an ssh ControlMaster client: its stdout fd is also held by a process outside its group.
  test('times out even when another process group still holds stdout', async () => {
    const holder = "require('child_process').spawn('sleep', ['5'], { detached: true, stdio: 'inherit' }).unref(); setTimeout(() => {}, 5000)";
    const t0 = Date.now();
    const r = await new LocalRunner().run([process.execPath, '-e', holder], { timeoutMs: 200 });
    expect(r.code).not.toBe(0);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  test('stream delivers chunks and stop() ends it', async () => {
    const chunks: string[] = [];
    const s = new LocalRunner().stream(['sh', '-c', 'echo hi; sleep 5'], (c) => chunks.push(c));
    while (chunks.length === 0) await new Promise((r) => setTimeout(r, 20));
    s.stop();
    const r = await s.done;
    expect(chunks.join('')).toBe('hi\n');
    expect(r.code).not.toBe(0);
  });
});
