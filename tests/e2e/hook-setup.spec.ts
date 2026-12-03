// Settings → Claude Code hook (spec 6.9): installing Switchboard as a Claude Code hook from the launch offer (#hook-setup,
// which old links still open; first run opens Setup now, setup spec 3.10), its backup, the way back to it, and the other
// notification hooks it offers to replace or remove.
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
let fixture: string; // the core fixture with no hooksOffered flag

const calls = (a: FakeApp) => a.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls());
const launch = () => launchFake(fixture, [], { SWITCHBOARD_CLAUDE_SETTINGS: settings });
const setup = (a: FakeApp) => a.window.locator('.hooks');
/** The window as main opens it on #hook-setup: the hook offer in the main pane. */
async function offer(a: FakeApp): Promise<void> {
  await a.window.evaluate(() => void (location.hash = 'hook-setup'));
  await a.window.reload();
  await a.window.locator('html[data-keys-ready]').waitFor({ state: 'attached' });
}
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
test('#hook-setup offers the hook in the main pane, and leaves the app clickable', async () => {
  f = await launch();
  await offer(f);
  await expect(f.window.locator('.main .hooks pre').first()).toContainText('switchboard-hook');
  await expect(f.window.locator('.main .head')).toContainText('Install Switchboard as a Claude Code hook');
  await expect(f.window.locator('dialog.smodal[open]')).toHaveCount(0);
  await openAgent(f.window, 'claymore-b8'); // a click in the sidebar goes through
  await expect(f.window.locator('.main .head .name')).toHaveText('claymore-b8');
  await f.window.locator('.bar .gear').click(); // an explicit open still uses the modal, with the hook screen in it
  await f.window.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Claude Code hook' }).click();
  await expect(f.window.locator('dialog.smodal .hooks pre').first()).toContainText('switchboard-hook');
});

test('the offer shows the planned change, and Install the hook makes it with a backup, leaving the other hooks', async () => {
  f = await launch();
  await offer(f);
  const install = setup(f).locator('div', { has: f.window.locator('h4', { hasText: "Switchboard's hook" }) }).first();
  await expect(install.locator('pre')).toContainText('switchboard-hook');
  await expect(install).toContainText(settings);
  await expect(install).not.toContainText('notify.sh'); // the copy is generic now
  await setup(f).getByRole('button', { name: 'Install the hook' }).click();

  // The backup goes to the data folder, 0600, never beside the file (spec 5.5).
  await expect(install.getByRole('status')).toContainText(path.join(f.dataDir, 'backups', 'claude-user'));
  const backups = backupsOf(f);
  expect(backups).toHaveLength(1);
  expect(fs.readFileSync(backups[0], 'utf8')).toBe(ORIGINAL);
  expect(fs.statSync(backups[0]).mode & 0o777).toBe(0o600);
  await expect(install.getByRole('status')).toContainText(backups[0]);
  expect(fs.readdirSync(dir)).toEqual(['settings.json']);
  const after = JSON.parse(fs.readFileSync(settings, 'utf8'));
  expect(after.hooks.Stop.map((g: { hooks: { command: string }[] }) => g.hooks[0].command)).toEqual([
    'bash "$HOME/.claude/hooks/notify.sh" stop', // a click away, below
    expect.stringMatching(/^ELECTRON_RUN_AS_NODE=1 ".+" ".+switchboard-hook\.js" stop$/)
  ]);
  await expect.poll(() => calls(f!)).toContainEqual({ method: 'updateSettings', args: [{ hooksOffered: true }] });
  await f.close();

  f = await launch(); // Setup was offered and the hook is in: nothing opens on its own
  await openAgent(f.window, 'claymore-b8'); // launch shows the home pane
  await expect(f.window.locator('.head .name')).toHaveText('claymore-b8'); // the inbox, as usual
  await expect(setup(f)).toHaveCount(0);
  expect(fs.readdirSync(dir)).toEqual(['settings.json']); // nothing written again
});

// Spec 6.9: other hooks that look like notification scripts are listed with what matched; each changes only on a
// click, with a backup and a receipt.
test('the other notification hooks: Replace with Switchboard, Remove and Keep, each with a backup and a receipt', async () => {
  f = await launch();
  await offer(f);
  const cards = setup(f).locator('.nhook');
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText('Stop');
  await expect(cards.nth(0)).toContainText('bash "$HOME/.claude/hooks/notify.sh" stop');
  await expect(cards.nth(0)).toContainText('Matched: a notify script');
  expect(fs.readFileSync(settings, 'utf8')).toBe(ORIGINAL); // listing changes nothing

  await cards.nth(0).getByRole('button', { name: 'Replace with Switchboard' }).click();
  await expect(setup(f).getByRole('status').filter({ hasText: "Replaced with Switchboard's hook" })).toContainText(path.join(f.dataDir, 'backups', 'claude-user'));
  await expect(cards).toHaveCount(1);
  let after = JSON.parse(fs.readFileSync(settings, 'utf8'));
  expect(after.hooks.Stop).toHaveLength(1);
  expect(after.hooks.Stop[0].hooks[0].command).toMatch(/switchboard-hook\.js" stop$/);

  await cards.nth(0).getByRole('button', { name: 'Keep' }).click();
  await expect(cards).toHaveCount(0);
  await expect(setup(f)).toContainText('Nothing else to change.');
  expect(JSON.stringify(JSON.parse(fs.readFileSync(settings, 'utf8')).hooks.Notification)).toContain('notify.sh'); // kept

  await openSettings(f.window, 'Claude Code hook'); // a fresh look lists it again
  const again = f.window.locator('dialog.smodal .nhook');
  await expect(again).toHaveCount(1);
  await again.getByRole('button', { name: 'Remove' }).click();
  await expect(f.window.locator('dialog.smodal .hooks').getByRole('status').filter({ hasText: 'Removed the hook' })).toBeVisible();
  await expect(f.window.locator('dialog.smodal .hooks')).toContainText('No other notification hooks in your Claude settings files.');
  after = JSON.parse(fs.readFileSync(settings, 'utf8'));
  expect(JSON.stringify(after)).not.toContain('notify.sh');
  expect(after.hooks.SessionStart).toEqual(JSON.parse(ORIGINAL).hooks.SessionStart); // the rest untouched
  expect(backupsOf(f)).toHaveLength(2);
});

test('Not now sets the flag, leaves settings.json alone, and Settings → Claude Code hook can reopen it', async () => {
  f = await launch();
  await offer(f);
  await expect(setup(f).locator('pre').first()).toContainText('switchboard-hook');
  await setup(f).getByRole('button', { name: 'Not now' }).click();

  await expect.poll(() => calls(f!)).toContainEqual({ method: 'updateSettings', args: [{ hooksOffered: true }] });
  await expect(setup(f)).toHaveCount(0);
  expect(fs.readFileSync(settings, 'utf8')).toBe(ORIGINAL);
  expect(fs.readdirSync(dir)).toEqual(['settings.json']);

  await openSettings(f.window, 'Claude Code hook');
  await expect(f.window.locator('dialog.smodal .hooks pre').first()).toContainText('switchboard-hook');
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

test('at any start, a Switchboard hook from an older app path opens Setup, and the hook screen repoints it', async () => {
  const OLD = 'ELECTRON_RUN_AS_NODE=1 "/Users/me/old/Switchboard" "/Users/me/old/out/hook/switchboard-hook.js"';
  fs.writeFileSync(settings, JSON.stringify({ hooks: {
    Stop: [{ hooks: [{ type: 'command', command: `${OLD} stop`, timeout: 5 }] }],
    Notification: [{ hooks: [{ type: 'command', command: `${OLD} notification`, timeout: 5 }] }]
  } }, null, 2));
  fs.writeFileSync(fixture, fs.readFileSync(FIXTURE, 'utf8')); // setupOffered is already set
  f = await launch();
  await expect(f.window.locator('.main .setupv')).toBeVisible(); // the plan says update: main opens on Setup (setup spec 3.10)
  await openSettings(f.window, 'Claude Code hook');
  await expect(setup(f).locator('pre').first()).toContainText('/Users/me/old/');
  await expect(setup(f)).toContainText('runs a copy of the app from another place');
  await setup(f).getByRole('button', { name: 'Update the hook' }).click();
  await expect(setup(f).getByRole('status').first()).toContainText(path.join(f.dataDir, 'backups', 'claude-user'));
  expect(backupsOf(f)).toHaveLength(1);
  const after = JSON.parse(fs.readFileSync(settings, 'utf8'));
  expect(after.hooks.Stop).toHaveLength(1);
  expect(after.hooks.Stop[0].hooks).toHaveLength(1);
  expect(after.hooks.Stop[0].hooks[0].command).toMatch(/^ELECTRON_RUN_AS_NODE=1 ".+" ".+switchboard-hook\.js" stop$/);
  expect(after.hooks.Stop[0].hooks[0].command).not.toContain('/Users/me/old/');
});

// Remove the hook: confirm first, then only Switchboard's entries go, with a backup; the screen offers Install again,
// and the next launch doesn't offer it.
test('Remove the hook asks first, takes out only Switchboard\'s entries with a backup, and stays removed', async () => {
  f = await launch();
  await offer(f);
  await setup(f).getByRole('button', { name: 'Install the hook' }).click();
  await expect(setup(f).getByRole('status').first()).toContainText('Installed.');
  const installed = fs.readFileSync(settings, 'utf8');
  expect(installed).toContain('switchboard-hook.js');

  await openSettings(f.window, 'Claude Code hook');
  const pane = f.window.locator('dialog.smodal .hooks');
  await expect(pane).toContainText('Nothing to change.');
  await pane.getByRole('button', { name: 'Remove the hook' }).click();
  await expect(pane).toContainText(`Remove Switchboard's hook from ${settings}?`);
  await expect(pane.locator('pre').first()).toContainText('switchboard-hook.js');
  await pane.getByRole('button', { name: 'Cancel' }).click(); // Cancel changes nothing
  await expect(pane.getByRole('button', { name: 'Remove the hook' })).toBeVisible();
  expect(fs.readFileSync(settings, 'utf8')).toBe(installed);

  await pane.getByRole('button', { name: 'Remove the hook' }).click();
  await pane.getByRole('button', { name: 'Yes, remove it' }).click();
  await expect(pane.getByRole('status').filter({ hasText: 'Removed.' })).toContainText(path.join(f.dataDir, 'backups', 'claude-user'));
  await expect(pane.getByRole('button', { name: 'Install the hook' })).toBeVisible();
  await expect(pane.getByRole('button', { name: 'Remove the hook' })).toHaveCount(0);
  expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toEqual(JSON.parse(ORIGINAL)); // every other hook, as it was
  const backups = backupsOf(f).map((b) => fs.readFileSync(b, 'utf8'));
  expect(backups).toHaveLength(2);
  expect(backups).toContain(installed);
  await expect.poll(() => calls(f!)).toContainEqual({ method: 'updateSettings', args: [{ hooksOffered: true }] });
  await f.close();

  fs.writeFileSync(fixture, fs.readFileSync(FIXTURE, 'utf8')); // the flag, as the database keeps it
  const removed = fs.readFileSync(settings, 'utf8');
  f = await launch();
  await openAgent(f.window, 'claymore-b8');
  await expect(f.window.locator('.head .name')).toHaveText('claymore-b8'); // not offered again
  await expect(setup(f)).toHaveCount(0);
  expect(fs.readFileSync(settings, 'utf8')).toBe(removed); // and not put back
});
