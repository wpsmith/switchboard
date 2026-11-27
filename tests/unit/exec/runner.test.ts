// Runner unit tests.
// MOCK: the SshRunner tests give it a local runner that records each ssh argv and answers its last argument (the
// remote command), so no ssh runs. The LocalRunner tmuxPrefix test
// puts a fake `tmux` (a temp script that prints its arguments) first on PATH. Everything else is real.
import { describe, expect, test, vi } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { endGroup, LocalRunner } from '../../../src/main/exec/runner';
import { SshRunner, classifySshError, sshBaseArgs, defaultControlDir, ensureControlDir } from '../../../src/main/exec/ssh';
import type { CommandRunner } from '../../../src/shared/types';

// Most tests here spawn processes; on a busy Mac one spawn can take seconds, so allow far more than vitest's 5 s.
vi.setConfig({ testTimeout: 60_000 });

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

  // The child sleeps 30 s; answering well before that means the 200 ms timeout ended it. The margin is for a slow
  // spawn on a busy Mac, not for the timeout.
  test('times out with a non-zero code long before the command would end', async () => {
    const t0 = Date.now();
    const r = await new LocalRunner().run(['sh', '-c', 'sleep 30'], { timeoutMs: 200 });
    expect(r.code).not.toBe(0);
    expect(Date.now() - t0).toBeLessThan(20_000);
  });

  // Like an ssh ControlMaster client: its stdout fd is also held by a process outside its group.
  // The 0.64.0 gate flake: a test's delayed SIGKILL reached the next test's sh, which macOS had given the reaped
  // leader's pid, before it printed. Any other program's group could be hit the same way.
  test("endGroup leaves a group alone once its leader is reaped and the id is another program's", async () => {
    const other = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' }); // leads its own group: pgid = its pid
    try {
      endGroup(other.pid!, () => true); // as if our leader with that pid had been reaped, and the pid given to `other`
      await new Promise((r) => setTimeout(r, 2500)); // past the SIGKILL
      expect(() => process.kill(other.pid!, 0), 'the other program still runs').not.toThrow();
      endGroup(other.pid!, () => false); // its own leader, still running: ours to end
      await gone(other.pid!);
    } finally {
      other.kill('SIGKILL');
    }
  });

  // stop() is what a run's timeout calls. It is called once the holder says its detached sleep is running: on a busy Mac
  // node can take longer than any short timeout just to start, and would be killed before the sleep existed.
  test('stops even when another process group still holds stdout', async () => {
    const holder = "require('child_process').spawn('sleep', ['30'], { detached: true, stdio: 'inherit' }).unref(); console.log('holding'); setTimeout(() => {}, 30000)";
    const chunks: string[] = [];
    const s = new LocalRunner().stream([process.execPath, '-e', holder], (c) => chunks.push(c));
    await vi.waitFor(() => expect(chunks.join('')).toContain('holding'), { timeout: 30_000, interval: 50 });
    const t0 = Date.now();
    s.stop();
    const r = await s.done;
    expect(r.code).not.toBe(0);
    expect(Date.now() - t0).toBeLessThan(20_000); // the sleep holds stdout for 30 s; the rest is room for a busy Mac
  });

  // A proxy's child (session-manager-plugin under `aws ssm start-session`) outlives the ssh that started it.
  const gone = (pid: number) => vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 10_000, interval: 50 });

  // Review M1: once it has ended, its group id may be another program's.
  test('stop() after the command has ended signals nothing', async () => {
    const s = new LocalRunner().stream(['true'], () => {});
    expect((await s.done).code).toBe(0);
    const kill = vi.spyOn(process, 'kill');
    try {
      s.stop();
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });

  test('reap: once a command exits, what it left in its group ends too', async () => {
    const r = await new LocalRunner({ reap: true }).run(['sh', '-c', 'sleep 30 & echo $!'], { timeoutMs: 25_000 });
    expect(r.code).toBe(0); // not a timeout: the child holding stdout was ended
    expect(Number(r.stdout)).toBeGreaterThan(1);
    await gone(Number(r.stdout));
  });

  // stop() is what a run's timeout calls. No timer here: it's called once the sleep is running and sh has exited,
  // however long a busy Mac takes to get there.
  test('a timeout ends the whole group, even when the command itself has already exited', async () => {
    let out = '', ended: unknown;
    const s = new LocalRunner().stream(['sh', '-c', 'sleep 30 & echo $! $$'], (c) => (out += c));
    void s.done.then((r) => (ended = r));
    // If it never prints, `ended` says how the stream ended: killed (code 128) or never started (127).
    await vi.waitFor(() => expect(out, `ended: ${JSON.stringify(ended)}`).toMatch(/^\d+ \d+\n$/), { timeout: 45_000, interval: 50 });
    const [sleep, sh] = out.trim().split(' ').map(Number) as [number, number];
    await gone(sh); // the command itself has exited; the sleep still holds its stdout
    s.stop();
    expect((await s.done).code).toBe(124);
    await gone(sleep);
  });

  test('tmuxPrefix goes after tmux on run and stream, and other commands are left alone', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-tmux-'));
    fs.writeFileSync(path.join(dir, 'tmux'), '#!/bin/sh\nprintf "%s|" "$@"\n', { mode: 0o755 });
    try {
      const r = new LocalRunner({ env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}` }, tmuxPrefix: ['-L', 'sock'] });
      expect((await r.run(['tmux', 'capture-pane', '-p'])).stdout).toBe('-L|sock|capture-pane|-p|');
      const chunks: string[] = [];
      await r.stream(['tmux', 'list-panes'], (c) => chunks.push(c)).done;
      expect(chunks.join('')).toBe('-L|sock|list-panes|');
      expect((await r.run(['printf', '%s', 'tmux'])).stdout).toBe('tmux');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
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
