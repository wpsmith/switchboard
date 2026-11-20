// Typed IPC bridge, window lifecycle and the menu bar item, on a FakeCore (see ./app.ts).
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, launchFake, type FakeApp } from './app';
import type { Snapshot } from '../../src/shared/types';

// Loaded with `-r` before the app: keeps the last menu the app gave its tray, so the test can click it.
const MENU_HOOK = `const { Tray } = require('electron');
const set = Tray.prototype.setContextMenu;
Tray.prototype.setContextMenu = function (menu) { globalThis.__trayMenu = menu; return set.call(this, menu); };
`;
const { threads: _threads, ...SNAPSHOT } = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
let f: FakeApp;
test.afterEach(async () => { await f?.close(); });

test('window.inbox.getSnapshot() returns the FakeCore fixture', async () => {
  f = await launchFake();
  expect(await f.window.evaluate(() => (window as unknown as { inbox: { getSnapshot(): Promise<unknown> } }).inbox.getSnapshot())).toEqual(SNAPSHOT);
});

test('closing the window leaves the app running', async () => {
  f = await launchFake();
  await f.window.close();
  await expect.poll(() => f.app.windows().length).toBe(0);
  await new Promise((r) => setTimeout(r, 500));
  expect(f.app.process().exitCode).toBeNull();
  expect(await f.app.evaluate(({ app }) => app.isReady())).toBe(true);
});

test('the menu bar Mute sounds checkbox changes settings.notify.soundsOn', async () => {
  const hook = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-hook-')), 'menu-hook.cjs');
  fs.writeFileSync(hook, MENU_HOOK);
  f = await launchFake(FIXTURE, ['-r', hook]);
  const snapshot = () => f.window.evaluate(() => (window as unknown as { inbox: { getSnapshot(): Promise<Snapshot> } }).inbox.getSnapshot());
  const muteChecked = () => f.app.evaluate(() => {
    type Item = { label: string; checked: boolean };
    const menu = (globalThis as { __trayMenu?: { items: Item[] } }).__trayMenu;
    return menu?.items.find((i) => i.label === 'Mute sounds')?.checked ?? null;
  });
  await expect.poll(muteChecked).toBe(false);

  await f.app.evaluate(() => {
    type Item = { label: string; click(): void };
    (globalThis as unknown as { __trayMenu: { items: Item[] } }).__trayMenu.items.find((i) => i.label === 'Mute sounds')!.click();
  });
  await expect.poll(async () => (await snapshot()).settings.notify.soundsOn).toBe(false);
  await expect.poll(muteChecked).toBe(true);

  const calls = await f.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<{ method: string; args: unknown[] }[]> } }).inbox.__calls());
  expect(calls).toContainEqual({ method: 'updateSettings', args: [{ notify: { soundsOn: false } }] });
  fs.rmSync(path.dirname(hook), { recursive: true, force: true });
});
