// loginPath with real throwaway scripts in place of the login shell (the pure mergePath is
// tests/unit/login-path.test.ts). In the int step, not unit: at load 100-400 starting one shell took longer than any
// short limit, and unit has no retry. No test races a clock: the ones that want an answer give loginPath a limit that
// never fires (NEVER), the ones about the limit fire it themselves or outsleep it by far, and the 5 min test limit
// only catches a hang.
import { afterAll, describe, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loginPath } from '../../src/main/login-path';

vi.setConfig({ testTimeout: 300_000 });
const NEVER = new Promise<never>(() => {});

describe('loginPath', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'login-path-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  const shell = (name: string, body: string): string => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return file;
  };

  test("is the PATH the shell prints, after any greeting from an rc file", async () => {
    expect(await loginPath(shell('greets', 'echo "Welcome back"; printf %s /x/bin:/y/bin'), NEVER)).toBe('/x/bin:/y/bin');
  });

  test('is null when the shell fails or prints no PATH', async () => {
    expect(await loginPath(shell('fails', 'exit 1'), NEVER)).toBeNull();
    expect(await loginPath(shell('silent', 'true'), NEVER)).toBeNull();
    expect(await loginPath(path.join(dir, 'no-such-shell'), NEVER)).toBeNull();
  });

  // The shell sleeps an hour, far past the test's limit: answering at all means the 300 ms limit ended it.
  test('gives up after `ms`', async () => {
    expect(await loginPath(shell('sleeps', 'sleep 3600'), 300)).toBeNull();
  });

  // No race with a real clock: a busy Mac can take longer than any short limit just to start the shell, and then it
  // is killed before its child exists. So the test fires the limit itself, once the shell says its child is running.
  // That child touches `done` after 120 s, just before it lets go of the pipe: if loginPath waited for the shell or
  // its child, `done` would exist by the time it answered.
  test('gives up at the time limit, even if the shell ignores SIGTERM and a child holds its output open', async () => {
    const ready = path.join(dir, 'hangs-ready');
    const done = path.join(dir, 'hangs-done');
    let fire!: () => void;
    const limit = new Promise<void>((r) => (fire = r));
    const answer = loginPath(shell('hangs', `trap '' TERM; (sleep 120; touch '${done}') & touch '${ready}'; sleep 120`), limit);
    await vi.waitFor(() => expect(fs.existsSync(ready)).toBe(true), { timeout: 240_000, interval: 50 });
    fire();
    expect(await answer).toBeNull();
    expect(fs.existsSync(done)).toBe(false);
  });
});
