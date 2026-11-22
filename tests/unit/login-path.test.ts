// The packaged app's PATH: an app opened from the Dock gets launchd's minimal PATH, so the login shell's is
// put in front of it (tmux, claude, herdr, aws and lavish-axi live there). No mocks: mergePath is pure, and
// loginPath runs real throwaway scripts in place of the login shell.
import { afterAll, describe, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loginPath, mergePath } from '../../src/main/login-path';

// Each test spawns shells; on a busy Mac one spawn can take seconds, so allow far more than vitest's 5 s.
vi.setConfig({ testTimeout: 60_000 });
// loginPath's own limit is 5 s; the tests that want an answer give the shell longer, so load can't turn it into null.
const PATIENT_MS = 45_000;

const HOME = '/Users/t';
const LAUNCHD = '/usr/bin:/bin:/usr/sbin:/sbin';

describe('mergePath', () => {
  test("puts the login shell's PATH in front of the current one", () => {
    expect(mergePath('/opt/homebrew/bin:/Users/t/.local/bin:/usr/bin', LAUNCHD, HOME))
      .toBe('/opt/homebrew/bin:/Users/t/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin');
  });

  test('keeps the first of each repeated entry, and drops empty ones', () => {
    expect(mergePath('/a::/b:/a', '/b:/c::/a', HOME)).toBe('/a:/b:/c');
  });

  test('without a login PATH, puts Homebrew, /usr/local/bin and ~/.local/bin in front', () => {
    expect(mergePath(null, LAUNCHD, HOME)).toBe('/opt/homebrew/bin:/usr/local/bin:/Users/t/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin');
  });

  test('an empty login PATH counts as none', () => {
    expect(mergePath('', '/usr/bin', HOME)).toBe('/opt/homebrew/bin:/usr/local/bin:/Users/t/.local/bin:/usr/bin');
  });

  test('works with no current PATH', () => {
    expect(mergePath('/opt/homebrew/bin', undefined, HOME)).toBe('/opt/homebrew/bin');
  });
});

describe('loginPath', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'login-path-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  const shell = (name: string, body: string): string => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return file;
  };

  test("is the PATH the shell prints, after any greeting from an rc file", async () => {
    expect(await loginPath(shell('greets', 'echo "Welcome back"; printf %s /x/bin:/y/bin'), PATIENT_MS)).toBe('/x/bin:/y/bin');
  });

  test('is null when the shell fails or prints no PATH', async () => {
    expect(await loginPath(shell('fails', 'exit 1'), PATIENT_MS)).toBeNull();
    expect(await loginPath(shell('silent', 'true'), PATIENT_MS)).toBeNull();
    expect(await loginPath(path.join(dir, 'no-such-shell'), PATIENT_MS)).toBeNull();
  });

  test('gives up after `ms`', async () => {
    const t0 = Date.now();
    expect(await loginPath(shell('sleeps', 'sleep 30'), 300)).toBeNull();
    expect(Date.now() - t0).toBeLessThan(20_000); // the shell would take 30 s; the rest is room for a busy Mac
  });

  // No race with a real clock: a busy Mac can take longer than any short limit just to start the shell, and then it
  // is killed before its child exists. So the test fires the limit itself, once the shell says its child is running.
  // That child touches `done` after 20 s, just before it lets go of the pipe: if loginPath waited for the shell or
  // its child, `done` would exist by the time it answered.
  test('gives up at the time limit, even if the shell ignores SIGTERM and a child holds its output open', async () => {
    const ready = path.join(dir, 'hangs-ready');
    const done = path.join(dir, 'hangs-done');
    let fire!: () => void;
    const limit = new Promise<void>((r) => (fire = r));
    const answer = loginPath(shell('hangs', `trap '' TERM; (sleep 20; touch '${done}') & touch '${ready}'; sleep 20`), limit);
    await vi.waitFor(() => expect(fs.existsSync(ready)).toBe(true), { timeout: 30_000, interval: 50 });
    fire();
    expect(await answer).toBeNull();
    expect(fs.existsSync(done)).toBe(false);
  });
});
