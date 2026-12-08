// Runner unit tests: no process runs here. The LocalRunner tests, which spawn real ones, are
// tests/integration/runner-local.int.test.ts.
// MOCK: the SshRunner tests give it a local runner that records each ssh argv and answers its last argument (the
// remote command), so no ssh runs.
import { describe, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SshRunner, classifySshError, sshBaseArgs, defaultControlDir, ensureControlDir } from '../../../src/main/exec/ssh';
import type { CommandRunner } from '../../../src/shared/types';


describe('defaultControlDir', () => {
  test('returns /tmp/switchboard-<uid>-<instance hash>/ssh and is short enough for macOS socket path limit', () => {
    const dir = defaultControlDir('/Applications/Switchboard.app/Contents/MacOS/Switchboard\n/data');
    const uid = os.userInfo().uid;
    expect(dir).toMatch(new RegExp(`^/tmp/switchboard-${uid}-[0-9a-f]{8}/ssh$`));
    expect(defaultControlDir('/Applications/Switchboard.app/Contents/MacOS/Switchboard\n/data'), 'the same instance, the same folder').toBe(dir);
    // A dev build and the installed app never share a master, so neither ends the other's.
    expect(defaultControlDir('/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron\n/data')).not.toBe(dir);
    expect(defaultControlDir('/Applications/Switchboard.app/Contents/MacOS/Switchboard\n/tmp/test-data')).not.toBe(dir);
    // Check it's short enough: dir + '/' + 40-char %C hash + 17-char temp suffix < 104
    expect(dir.length + 1 + 40 + 17).toBeLessThan(104);
  });
});

describe('ensureControlDir', () => {
  test('creates directory with mode 0o700', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-control-'));
    const dir = path.join(tmp, 'ssh');
    try {
      ensureControlDir(dir);
      expect(fs.existsSync(dir)).toBe(true);
      const stat = fs.statSync(dir);
      expect(stat.isDirectory()).toBe(true);
      expect((stat.mode & 0o777).toString(8)).toBe('700');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('sshBaseArgs', () => {
  // The master is SshRunner's own process; a call never becomes one, and nothing persists in the background.
  test('shares one connection, never prompts, and ends with the host', () => {
    const args = sshBaseArgs({ host: 'cutlass', controlDir: '/d' });
    const joined = args.join(' ');
    expect(joined).not.toContain('ControlPersist');
    for (const opt of ['BatchMode=yes', 'ConnectTimeout=10', 'ControlMaster=no', 'ControlPath=/d/%C']) {
      expect(joined).toContain(`-o ${opt}`);
    }
    expect(args.at(-1)).toBe('cutlass');
  });

  test('passes a config file with -F and a custom connect timeout', () => {
    const joined = sshBaseArgs({ host: 'h', controlDir: '/d', configFile: '/c/cfg', connectTimeoutS: 3 }).join(' ');
    expect(joined).toContain('-F /c/cfg');
    expect(joined).toContain('-o ConnectTimeout=3');
  });

  test('includes keep-alive options, still has all Task 11 options, and ends with host', () => {
    const args = sshBaseArgs({ host: 'cutlass', controlDir: '/d' });
    const joined = args.join(' ');
    // New keep-alive options
    expect(joined).toContain('-o ServerAliveInterval=15');
    expect(joined).toContain('-o ServerAliveCountMax=2');
    // All Task 11 options must still be present
    for (const opt of ['BatchMode=yes', 'ConnectTimeout=10', 'ControlMaster=no', 'ControlPath=/d/%C']) {
      expect(joined).toContain(`-o ${opt}`);
    }
    // Still ends with the host
    expect(args.at(-1)).toBe('cutlass');
  });
});

describe('SshRunner.prober', () => {
  test("SshRunner.prober() runs on the same host that way", () => {
    const p = new SshRunner({ host: 'cutlass', controlDir: '/d' }).prober();
    expect(p.machine).toBe('cutlass');
  });
});

// No subprocess: a recording local runner stands in for ssh. Spawning a fake ssh took 10 s and more per exec while the
// whole suite ran, so the quoting test timed out on a busy Mac. Real ssh quoting is covered by remote.int.test.ts.
describe('SshRunner', () => {
  // `-O check` answers once the master (the one stream) is running; every other call echoes its remote command.
  const recorder = () => {
    const calls: { argv: string[]; timeoutMs?: number }[] = [];
    let master = false;
    const local: CommandRunner = {
      machine: 'local',
      run: async (argv, opts) => {
        if (argv.includes('-O')) return { code: master ? 0 : 255, stdout: '', stderr: '' };
        calls.push({ argv, timeoutMs: opts?.timeoutMs });
        return { code: 0, stdout: argv.at(-1) ?? '', stderr: '' };
      },
      stream: () => ((master = true), { stop() {}, done: new Promise<never>(() => {}) })
    };
    return { calls, local };
  };

  test("quotes each argument with shq: echo it's", async () => {
    const { calls, local } = recorder();
    const r = await new SshRunner({ host: 'cutlass', controlDir: '/sb-quote', local }).run(['echo', "it's"]);
    expect(r).toEqual({ code: 0, stdout: `echo 'it'\\''s'`, stderr: '' });
    expect(calls.at(-1)!.argv.slice(0, 1)).toEqual(['ssh']);
    expect(calls.at(-1)!.argv.slice(-2)).toEqual(['cutlass', `echo 'it'\\''s'`]); // the host, then one command line
  });

  test('closed while it checks for a master left by a crash, it starts none', async () => {
    let answer: ((r: { code: number; stdout: string; stderr: string }) => void) | undefined;
    let streams = 0;
    const local: CommandRunner = {
      machine: 'local',
      run: () => new Promise((r) => (answer = r)), // the first `-O check`, held
      stream: () => (streams++, { stop() {}, done: new Promise<never>(() => {}) })
    };
    const runner = new SshRunner({ host: 'cutlass', controlDir: '/sb-close', local });
    const call = runner.run(['true']);
    await vi.waitFor(() => expect(answer).toBeDefined());
    await runner.close();
    answer!({ code: 255, stdout: '', stderr: '' }); // no master: one would start now
    expect((await call).code).toBe(255);
    expect(streams).toBe(0);
  });

  test('uses the host as its machine id', () => {
    expect(new SshRunner({ host: 'cutlass', controlDir: '/d' }).machine).toBe('cutlass');
  });

  test('applies default timeout of 30000ms when none provided, and keeps a given one', async () => {
    const { calls, local } = recorder();
    const runner = new SshRunner({ host: 'cutlass', controlDir: '/sb-timeout', local });
    await runner.run(['test']);
    await runner.run(['test'], { timeoutMs: 5000 });
    expect(calls.map((c) => c.timeoutMs)).toEqual([30000, 5000]);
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

  test('other: a banner-exchange timeout, ssh giving up before the ProxyCommand said why', () => {
    expect(classifySshError('Connection timed out during banner exchange\r\nConnection to UNKNOWN port 65535 timed out\r\n', 255)).toBe('other');
  });
});
