// Launches the built app on a FakeCore (SWITCHBOARD_FAKE) with a temp data folder, so e2e tests never
// touch the user's real store, sessions or classifier. MOCK: FakeCore stands in for the real Core, and
// tests/stubs (first on PATH) stand in for afplay, claude and herdr.
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO = path.resolve(import.meta.dirname, '../..');
export const FIXTURE = path.join(REPO, 'tests/fixtures/snapshot-core.json');
const STUBS = path.join(REPO, 'tests/stubs');

// Loaded with `-r` before the app: keeps the last menu the app gave its tray, so a test can click it.
const MENU_HOOK = `const { Tray } = require('electron');
const set = Tray.prototype.setContextMenu;
Tray.prototype.setContextMenu = function (menu) { globalThis.__trayMenu = menu; return set.call(this, menu); };
`;

/** Writes the tray menu hook to a temp file; pass ['-r', path] to launchFake. */
export function menuHookFile(): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-hook-')), 'menu-hook.cjs');
  fs.writeFileSync(file, MENU_HOOK);
  return file;
}

export interface FakeApp {
  app: ElectronApplication;
  window: Page;
  dataDir: string;
  close(): Promise<void>;
}

/** extraArgs go before the main script, e.g. ['-r', hook.cjs]; extraEnv is added last (SWITCHBOARD_CLAUDE_SETTINGS, say). */
export async function launchFake(fixture = FIXTURE, extraArgs: string[] = [], extraEnv: Record<string, string> = {}): Promise<FakeApp> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-'));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('SWITCHBOARD_')) env[k] = v;
  Object.assign(env, { SWITCHBOARD_BACKGROUND: '1', SWITCHBOARD_FAKE: fixture, SWITCHBOARD_DATA_DIR: dataDir, PATH: `${STUBS}:${process.env.PATH ?? ''}` }, extraEnv);
  const app = await electron.launch({ args: [...extraArgs, path.join(REPO, 'out/main/index.js')], cwd: REPO, env });
  const window = await app.firstWindow();
  await window.waitForLoadState('domcontentloaded');
  return {
    app,
    window,
    dataDir,
    async close() {
      await app.close().catch(() => {});
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  };
}
