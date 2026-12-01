// Launches the built app on a FakeCore (SWITCHBOARD_FAKE) with a temp data folder, so e2e tests never
// touch the user's real store, sessions or classifier. MOCK: FakeCore stands in for the real Core, and
// tests/stubs (first on PATH) stand in for afplay, claude and herdr.
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Settings, Snapshot } from '../../src/shared/types';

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

const CLOSE_MS = 30_000;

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
  await window.locator('html[data-keys-ready]').waitFor({ state: 'attached' }); // the first shortcut mustn't race the bindings
  return {
    app,
    window,
    dataDir,
    async close() {
      // On a loaded Mac, Electron can stop dead in its native shutdown after the windows and helpers are gone (seen
      // idle at 0% CPU for minutes, with the app's own stop() long done): app.close() then never returns, and the test
      // and its worker's teardown time out. A quit takes seconds (stop() is capped at 3 s), so past CLOSE_MS it's
      // stuck: kill it, and say so, so a real leak still shows. ponytail: a cap, not a cause; upgrade if Electron fixes it.
      const exited = app.close().catch(() => {});
      const t = setTimeout(() => {
        console.warn(`e2e: Electron (pid ${app.process().pid}) did not exit ${CLOSE_MS / 1000} s after quitting; killed it`);
        app.process().kill('SIGKILL');
      }, CLOSE_MS);
      await exited;
      clearTimeout(t);
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  };
}

/** Launches on a temp copy of FIXTURE whose settings.appearance is `a` (colour palettes spec 6). */
export async function launchWithAppearance(a: Partial<Settings['appearance']>): Promise<FakeApp> {
  const snap = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as Snapshot;
  snap.settings.appearance = a as Settings['appearance'];
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-fixture-')), 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify(snap));
  return launchFake(file);
}

/** Opens an agent's thread from its sidebar row (launch shows the home pane, not an agent). */
export async function openAgent(w: Page, name: string): Promise<void> {
  await w.locator('.side .swipe .item', { hasText: name }).first().click();
  await w.locator('.main .head .name', { hasText: name }).first().waitFor();
}

/** Replaces parts of FakeCore's Snapshot and pushes it, the way Core pushes a change. */
export async function patchSnapshot(app: ElectronApplication, p: Partial<Snapshot>): Promise<void> {
  await app.evaluate(({ ipcMain }, p) => void ipcMain.emit('inbox:__patch', {}, p), p);
}

export type FakeCall = { method: string; args: unknown[] };

/** Every call the window made to FakeCore, in order. */
export const fakeCalls = (w: Page): Promise<FakeCall[]> =>
  w.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<FakeCall[]> } }).inbox.__calls());

/** Opens Settings with the title bar's gear, on `screen` (a name in its list): the sidebar has no settings links. */
export async function openSettings(w: Page, screen = 'All settings'): Promise<void> {
  const modal = w.getByRole('dialog', { name: 'Settings' });
  if (!(await modal.isVisible())) await w.locator('.bar .gear').click();
  await modal.getByRole('navigation', { name: 'Settings screens' }).getByRole('button', { name: screen, exact: true }).click();
}
