// Replacing notify.sh on first run (spec 6.9): the hook-setup view, its backup, and the way back to it.
// MOCK: FakeCore stands in for the real Core (see ./app.ts); its hookPlan/hookApply are the real ones,
// pointed by SWITCHBOARD_CLAUDE_SETTINGS at a temp copy of tests/fixtures/settings-hooks.json, so
// The user's real ~/.claude/settings.json is never read or written.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, launchFake, openAgent, openSettings, type FakeApp } from './app';

const ORIGINAL = fs.readFileSync(path.resolve(import.meta.dirname, '../fixtures/settings-hooks.json'), 'utf8');
type Call = { method: string; args: unknown[] };
let f: FakeApp | undefined;
let dir: string;
let settings: string;
let fixture: string; // the core fixture as a first run: no hooksOffered flag

const calls = (a: FakeApp) => a.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls());
const launch = () => launchFake(fixture, [], { SWITCHBOARD_CLAUDE_SETTINGS: settings });
const setup = (a: FakeApp) => a.window.locator('.hooks');
/** Every .bak under <data>/backups/claude-user/<id>/. */
const backupsOf = (a: FakeApp) => {
  const root = path.join(a.dataDir, 'backups', 'claude-user');
  return fs.readdirSync(root).flatMap((id) => fs.readdirSync(path.join(root, id)).filter((n) => n.endsWith('.bak')).map((n) => path.join(root, id, n)));
};

test.beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-settings-'));
  settings = path.join(dir, 'settings.json');
  fs.writeFileSync(settings, ORIGINAL);
  const snap = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  delete snap.settings.hooksOffered;
  fixture = path.join(os.tmpdir(), `switchboard-e2e-firstrun-${path.basename(dir)}.json`);
  fs.writeFileSync(fixture, JSON.stringify(snap));
});

test.afterEach(async () => {
  await f?.close();
  f = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(fixture, { force: true });
});

// The offer at launch is the main pane's, not the Settings modal's: the rest of the window stays usable.
test('a launch that offers the hook leaves the app clickable', async () => {
  f = await launch();
  await expect(f.window.locator('.main .hooks pre')).toContainText('notify.sh');
  await expect(f.window.locator('dialog.smodal[open]')).toHaveCount(0);
  await openAgent(f.window, 'claymore-b8'); // a click in the sidebar goes through
  await expect(f.window.locator('.main .head .name')).toHaveText('claymore-b8');
  await f.window.locator('.bar .gear').click(); // an explicit open still uses the modal, with the hook screen in it
  await f.window.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Claude Code hook' }).click();
  await expect(f.window.locator('dialog.smodal .hooks pre')).toContainText('notify.sh');
});

test('first run shows the planned change, and Replace notify.sh makes it with a backup', async () => {
  f = await launch();
  await expect(setup(f).locator('pre')).toContainText('notify.sh');
  await expect(setup(f)).toContainText(settings);
  await setup(f).getByRole('button', { name: 'Replace notify.sh' }).click();

  // The backup goes to the data folder, 0600, never beside the file (spec 5.5).
  await expect(setup(f).getByRole('status')).toContainText(path.join(f.dataDir, 'backups', 'claude-user'));
  const backups = backupsOf(f);
  expect(backups).toHaveLength(1);
  expect(fs.readFileSync(backups[0], 'utf8')).toBe(ORIGINAL);
  expect(fs.statSync(backups[0]).mode & 0o777).toBe(0o600);
  await expect(setup(f).getByRole('status')).toContainText(backups[0]);
  expect(fs.readdirSync(dir)).toEqual(['settings.json']);
  const after = fs.readFileSync(settings, 'utf8');
  expect(after).not.toContain('notify.sh');
  expect(JSON.parse(after).hooks.Stop[0].hooks[0].command).toMatch(/^ELECTRON_RUN_AS_NODE=1 ".+" ".+switchboard-hook\.js" stop$/);
  await expect.poll(() => calls(f!)).toContainEqual({ method: 'updateSettings', args: [{ hooksOffered: true }] });
  await f.close();

  f = await launch(); // a fresh FakeCore has no hooksOffered flag either, but nothing is needed now
  await expect.poll(() => calls(f!)).toContainEqual({ method: 'updateSettings', args: [{ hooksOffered: true }] });
  await openAgent(f.window, 'claymore-b8'); // launch shows the home pane
  await expect(f.window.locator('.head .name')).toHaveText('claymore-b8'); // the inbox, as usual
  await expect(setup(f)).toHaveCount(0);
  expect(fs.readdirSync(dir)).toEqual(['settings.json']); // nothing written again
});

test('Not now sets the flag, leaves settings.json alone, and Settings → Claude Code hook can reopen it', async () => {
  f = await launch();
  await expect(setup(f).locator('pre')).toContainText('notify.sh');
  await setup(f).getByRole('button', { name: 'Not now' }).click();

  await expect.poll(() => calls(f!)).toContainEqual({ method: 'updateSettings', args: [{ hooksOffered: true }] });
  await expect(setup(f)).toHaveCount(0);
  expect(fs.readFileSync(settings, 'utf8')).toBe(ORIGINAL);
  expect(fs.readdirSync(dir)).toEqual(['settings.json']);

  await openSettings(f.window, 'Claude Code hook');
  await expect(f.window.locator('dialog.smodal .hooks pre')).toContainText('notify.sh');
  await setup(f).getByRole('button', { name: 'Not now' }).click(); // in the modal, Not now closes it
  await expect(f.window.locator('dialog.smodal[open]')).toHaveCount(0);
  // The hook lives on its own screen only: not on Notifications, not on Claude settings.
  for (const screen of ['Notifications', 'Claude settings']) {
    await openSettings(f.window, screen);
    await expect(f.window.locator('dialog.smodal .spane .head')).toBeVisible();
    await expect(f.window.locator('dialog.smodal .spane').getByRole('button', { name: /notify\.sh/ })).toHaveCount(0);
    await expect(f.window.locator('dialog.smodal .spane')).not.toContainText('Claude Code hook');
  }
});

test('at any start, a Switchboard hook from an older app path is offered as an update, and applying it repoints it', async () => {
  const OLD = 'ELECTRON_RUN_AS_NODE=1 "/Users/me/old/Switchboard" "/Users/me/old/out/hook/switchboard-hook.js"';
  fs.writeFileSync(settings, JSON.stringify({ hooks: {
    Stop: [{ hooks: [{ type: 'command', command: `${OLD} stop`, timeout: 5 }] }],
    Notification: [{ hooks: [{ type: 'command', command: `${OLD} notification`, timeout: 5 }] }]
  } }, null, 2));
  fs.writeFileSync(fixture, fs.readFileSync(FIXTURE, 'utf8')); // hooksOffered is already set
  f = await launch();
  await expect(setup(f).locator('pre')).toContainText('/Users/me/old/');
  await expect(f.window.locator('.main .head .name')).toHaveText("Update Switchboard's hook"); // in the main pane, as at first run
  await setup(f).getByRole('button', { name: 'Update the hook' }).click();
  await expect(setup(f).getByRole('status')).toContainText(path.join(f.dataDir, 'backups', 'claude-user'));
  expect(backupsOf(f)).toHaveLength(1);
  const after = JSON.parse(fs.readFileSync(settings, 'utf8'));
  expect(after.hooks.Stop).toHaveLength(1);
  expect(after.hooks.Stop[0].hooks).toHaveLength(1);
  expect(after.hooks.Stop[0].hooks[0].command).toMatch(/^ELECTRON_RUN_AS_NODE=1 ".+" ".+switchboard-hook\.js" stop$/);
  expect(after.hooks.Stop[0].hooks[0].command).not.toContain('/Users/me/old/');
});
