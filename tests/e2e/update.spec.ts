// The update offer (spec 6.12) on a FakeCore (see ./app.ts): the sidebar banner, the tray items, and why a
// check failed in Settings. MOCK: FakeCore stands in for the real Core and records installUpdate and
// checkForUpdates without installing or checking anything.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, launchFake, menuHookFile, type FakeApp } from './app';
import type { Snapshot } from '../../src/shared/types';

const BASE = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
let f: FakeApp, dir: string;

async function launch(extra: Partial<Snapshot>, args: string[] = []) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-update-'));
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({ ...BASE, ...extra }));
  f = await launchFake(path.join(dir, 'snapshot.json'), args);
}

test.afterEach(async () => {
  await f?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

type Call = { method: string; args: unknown[] };
const calls = async () => (await f.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls())).filter((c) => c.method === 'installUpdate' || c.method === 'checkForUpdates');
const banner = () => f.window.locator('.side .upd');

test('the banner says the update is ready, at the top, and its three buttons install now, at quit, or later', async () => {
  await launch({ update: { version: '0.2.0', state: 'ready' } });
  await expect(banner()).toContainText('Switchboard 0.2.0 is ready');
  expect(await f.window.locator('#side-list > *').first().evaluate((el) => el.classList.contains('upd'))).toBe(true);
  for (const name of ['Restart now', 'Install when I quit', 'Later']) await banner().getByRole('button', { name }).click();
  await expect.poll(calls).toEqual([
    { method: 'installUpdate', args: ['now'] },
    { method: 'installUpdate', args: ['quit'] },
    { method: 'installUpdate', args: ['later'] }
  ]);
});

test('an update set to install at quit says so and still offers Restart now', async () => {
  await launch({ update: { version: '0.2.0', state: 'on-quit' } });
  await expect(banner()).toContainText('Switchboard 0.2.0 installs when you quit');
  await expect(banner().getByRole('button')).toHaveText(['Restart now']);
});

test('no update, no banner', async () => {
  await launch({});
  await expect(f.window.locator('.side .newbtn')).toBeVisible();
  await expect(banner()).toHaveCount(0);
});

test('Settings says why the last check failed', async () => {
  await launch({ updateProblem: 'Updates need gh to be signed in. Run gh auth login in Terminal.' });
  await expect(f.window.locator('.side .updprob')).toHaveText('Updates need gh to be signed in. Run gh auth login in Terminal.');
});

test("the menu bar item's update items call the same actions", async () => {
  await launch({ update: { version: '0.2.0', state: 'ready' } }, ['-r', menuHookFile()]);
  await expect(banner()).toBeVisible();
  await expect.poll(() => f.app.evaluate(() => !!(globalThis as { __trayMenu?: unknown }).__trayMenu)).toBe(true);
  await f.app.evaluate(() => {
    type Item = { label: string; click(): void };
    const items = (globalThis as unknown as { __trayMenu: { items: Item[] } }).__trayMenu.items;
    for (const l of ['Later', 'Check for updates']) items.find((i) => i.label === l)!.click();
  });
  await expect.poll(calls).toEqual([
    { method: 'installUpdate', args: ['later'] },
    { method: 'checkForUpdates', args: [] }
  ]);
});
