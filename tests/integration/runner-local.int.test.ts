// LocalRunner with real processes: sh, sleep, node, and a fake `tmux` (a temp script that prints its arguments, first
// on PATH). Nothing is mocked. In the int step, not unit: at load 100-400 a spawn can take minutes, and unit has no
// retry. No test races a clock: each waits on what its processes show (their output, a pid going away), anything
// that must outlast the test sleeps an hour, and SIGNAL_MS (4 min) only bounds those waits, inside the 5 min test limit.
import { describe, expect, test, vi } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { endGroup, LocalRunner } from '../../src/main/exec/runner';

vi.setConfig({ testTimeout: 300_000 });
const SIGNAL_MS = 240_000;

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

  // The child sleeps an hour, far past the test's limit: answering at all means the 200 ms timeout ended it.
  test('times out with a non-zero code long before the command would end', async () => {
    const r = await new LocalRunner().run(['sh', '-c', 'sleep 3600'], { timeoutMs: 200 });
    expect(r.code).not.toBe(0);
  });

  // Like an ssh ControlMaster client: its stdout fd is also held by a process outside its group.
  // The 0.64.0 gate flake: a test's delayed SIGKILL reached the next test's sh, which macOS had given the reaped
  // leader's pid, before it printed. Any other program's group could be hit the same way.
  test("endGroup leaves a group alone once its leader is reaped and the id is another program's", async () => {
    const other = spawn('sleep', ['3600'], { detached: true, stdio: 'ignore' }); // leads its own group: pgid = its pid
    try {
      endGroup(other.pid!, () => true); // as if our leader with that pid had been reaped, and the pid given to `other`
      // Past endGroup's SIGKILL timer (GRACE_MS, 2 s): a later timer of this process always fires after it, however
      // late a busy Mac runs both.
      await new Promise((r) => setTimeout(r, 2500));
      expect(() => process.kill(other.pid!, 0), 'the other program still runs').not.toThrow();
      endGroup(other.pid!, () => false); // its own leader, still running: ours to end
      await gone(other.pid!);
    } finally {
      other.kill('SIGKILL');
    }
  });

  // stop() is what a run's timeout calls. It is called once the holder says its detached sleep is running: on a busy Mac
  // node can take minutes just to start. The sleep holds stdout for an hour, far past the test's limit, so done
  // resolving at all means stop() didn't wait for it. The test ends that sleep itself: it's in no group of ours.
  test('stops even when another process group still holds stdout', async () => {
    const holder = "const c = require('child_process').spawn('sleep', ['3600'], { detached: true, stdio: 'inherit' }); c.unref(); console.log('holding ' + c.pid); setTimeout(() => {}, 3600000)";
    const chunks: string[] = [];
    const s = new LocalRunner().stream([process.execPath, '-e', holder], (c) => chunks.push(c));
    try {
      await vi.waitFor(() => expect(chunks.join('')).toMatch(/holding \d+/), { timeout: SIGNAL_MS, interval: 50 });
      s.stop();
      expect((await s.done).code).not.toBe(0);
    } finally {
      const pid = Number(/holding (\d+)/.exec(chunks.join(''))?.[1]);
      if (pid) try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  });

  // A proxy's child (session-manager-plugin under `aws ssm start-session`) outlives the ssh that started it.
  const gone = (pid: number) => vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: SIGNAL_MS, interval: 50 });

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

  // The child holds stdout for an hour, and the run's own limit is far past any start-up delay but well short of
  // that: code 0 can only mean reap ended it. (It raced a 25 s limit against a 30 s sleep, and lost at load 100+.)
  test('reap: once a command exits, what it left in its group ends too', async () => {
    const r = await new LocalRunner({ reap: true }).run(['sh', '-c', 'sleep 3600 & echo $!'], { timeoutMs: SIGNAL_MS });
    expect(r.code).toBe(0); // not a timeout: the child holding stdout was ended
    expect(Number(r.stdout)).toBeGreaterThan(1);
    await gone(Number(r.stdout));
  });

  // stop() is what a run's timeout calls. No timer here: it's called once the sleep is running and sh has exited,
  // however long a busy Mac takes to get there.
  test('a timeout ends the whole group, even when the command itself has already exited', async () => {
    let out = '', ended: unknown;
    const s = new LocalRunner().stream(['sh', '-c', 'sleep 3600 & echo $! $$'], (c) => (out += c));
    void s.done.then((r) => (ended = r));
    // If it never prints, `ended` says how the stream ended: killed (code 128) or never started (127).
    await vi.waitFor(() => expect(out, `ended: ${JSON.stringify(ended)}`).toMatch(/^\d+ \d+\n$/), { timeout: SIGNAL_MS, interval: 50 });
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
    const s = new LocalRunner().stream(['sh', '-c', 'echo hi; sleep 3600'], (c) => chunks.push(c)); // still running at stop()
    while (chunks.length === 0) await new Promise((r) => setTimeout(r, 20));
    s.stop();
    const r = await s.done;
    expect(chunks.join('')).toBe('hi\n');
    expect(r.code).not.toBe(0);
  });
});
