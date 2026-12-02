// The packaged app's PATH: an app opened from the Dock gets launchd's minimal PATH, so the login shell's is
// put in front of it (tmux, claude, herdr, aws and lavish-axi live there). mergePath is pure; loginPath, which runs
// real throwaway scripts in place of the login shell, is tests/integration/login-path.int.test.ts.
import { describe, expect, test } from 'vitest';
import { mergePath } from '../../src/main/login-path';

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
