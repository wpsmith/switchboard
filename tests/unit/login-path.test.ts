// The packaged app's PATH: an app opened from the Dock gets launchd's minimal PATH, so the login shell's is
// put in front of it (tmux, claude, herdr, aws and lavish-axi live there). No mocks: mergePath is pure, and
// loginPath runs real throwaway scripts in place of the login shell.
import { afterAll, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loginPath, mergePath } from '../../src/main/login-path';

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
    expect(await loginPath(shell('greets', 'echo "Welcome back"; printf %s /x/bin:/y/bin'))).toBe('/x/bin:/y/bin');
  });

  test('is null when the shell fails or prints no PATH', async () => {
    expect(await loginPath(shell('fails', 'exit 1'))).toBeNull();
    expect(await loginPath(shell('silent', 'true'))).toBeNull();
    expect(await loginPath(path.join(dir, 'no-such-shell'))).toBeNull();
  });

  test('gives up at the time limit, even if the shell ignores SIGTERM and a child holds its output open', async () => {
    const start = Date.now();
    expect(await loginPath(shell('hangs', "trap '' TERM; sleep 5 & sleep 5"), 300)).toBeNull();
    expect(Date.now() - start).toBeLessThan(2_000);
  });
});
