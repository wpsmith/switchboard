// The install script (spec 6.12): its text, and finding the running bundle. No mocks; the script itself
// runs for real in tests/integration/update.int.test.ts.
import { describe, expect, test } from 'vitest';
import { bundlePath, INSTALL_SCRIPT } from '../../../src/main/update/install';

describe('bundlePath', () => {
  test('the .app around the running executable', () => {
    expect(bundlePath('/Applications/Switchboard.app/Contents/MacOS/Switchboard')).toBe('/Applications/Switchboard.app');
    expect(bundlePath('/Users/x/My Apps/Switchboard.app/Contents/MacOS/Switchboard')).toBe('/Users/x/My Apps/Switchboard.app');
  });

  test('null for a dev run (the bare Electron binary)', () => {
    expect(bundlePath('/repo/node_modules/electron/dist/Electron')).toBeNull();
  });
});

describe('INSTALL_SCRIPT', () => {
  // Arguments: pid, current bundle, new bundle, previous.app, reopen (1 or 0).
  test('waits for the app to exit first', () => {
    expect(INSTALL_SCRIPT).toMatch(/while kill -0 "\$pid"/);
  });

  test('moves the current bundle aside, replacing an older previous.app', () => {
    expect(INSTALL_SCRIPT).toContain('rm -rf "$prev"');
    expect(INSTALL_SCRIPT).toContain('mv "$app" "$prev"');
  });

  test('copies the new bundle in with ditto, and puts previous.app back if that fails', () => {
    expect(INSTALL_SCRIPT).toContain('ditto "$new" "$app"');
    expect(INSTALL_SCRIPT).toMatch(/if ! ditto[\s\S]*mv "\$prev" "\$app"/);
    expect(INSTALL_SCRIPT).toMatch(/if ! ditto[\s\S]*mv "\$app" "\$aside"[\s\S]*mv "\$prev" "\$app"/); // aside, never deleted in place
  });

  test('reopens only when asked, whether the swap worked or not (a failed Restart now still restarts)', () => {
    expect(INSTALL_SCRIPT.match(/\[ "\$reopen" = 1 \] && open "\$app"/g)).toHaveLength(3);
    expect(INSTALL_SCRIPT).not.toMatch(/^open /m);
  });

  test('quotes every path, so Application Support works', () => {
    const unquoted = INSTALL_SCRIPT.split('\n').filter((l) => !l.startsWith('#')).join('\n').match(/[^"]\$(app|new|prev)\b/g);
    expect(unquoted).toBeNull();
  });
});
