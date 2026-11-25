// Typed IPC bridge, window lifecycle and the menu bar item, on a FakeCore (see ./app.ts).
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { FIXTURE, launchFake, menuHookFile, type FakeApp } from './app';
import { HOME_COMMANDS } from '../../src/main/commands/home';
import type { Snapshot } from '../../src/shared/types';
import type { InboxApi } from '../../src/shared/ipc';

const { threads: _threads, ...FIXED } = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const SNAPSHOT = { statusFacts: {}, ...FIXED }; // FakeCore serves {} when the fixture has no status facts (ask-for-status)
let f: FakeApp;
test.afterEach(async () => { await f?.close(); });

test('window.inbox.getSnapshot() returns the FakeCore fixture', async () => {
  f = await launchFake();
  expect(await f.window.evaluate(() => (window as unknown as { inbox: { getSnapshot(): Promise<unknown> } }).inbox.getSnapshot())).toEqual(SNAPSHOT);
});

test('window.inbox.search finds a stored message on FakeCore, typo and all (search spec 5.9)', async () => {
  f = await launchFake();
  const r = await f.window.evaluate(async () => {
    const inbox = (window as unknown as { inbox: InboxApi }).inbox;
    const filters = { machine: 'all', where: 'all', since: 'any', messages: true, transcripts: true, toolOutput: false, removed: false } as const;
    const res = await inbox.search(1, 'migratoin', filters);
    const around = await inbox.getAround(res.groups[0].sessionId, res.groups[0].hits[0].key);
    await inbox.cancelSearch(1);
    return { res, around };
  });
  expect(r.res.id).toBe(1);
  expect(r.res.groups.map((g) => [g.sessionId, g.hits.map((h) => h.key)])).toEqual([['5e550006-0000-4000-8000-000000000006', ['ae-d2-m']]]);
  expect(r.res.machines.local).toEqual({ state: 'done', n: 1 });
  expect(r.around.map((i) => i.id)).toEqual(['ae-d2-m', 'ae-d2-0']);
});

test('listCommands and executeCommand reach the FakeCore, and its call log records them', async () => {
  f = await launchFake();
  type Api = { listCommands(): Promise<unknown[]>; executeCommand(id: string, args?: unknown): Promise<{ ok: boolean }>; __calls(): Promise<{ method: string; args: unknown[] }[]> };
  const r = await f.window.evaluate(async () => {
    const inbox = (window as unknown as { inbox: Api }).inbox;
    return { list: await inbox.listCommands(), run: await inbox.executeCommand('no.such', { x: 1 }), calls: await inbox.__calls() };
  });
  expect(r.list).toContainEqual(expect.objectContaining({ id: 'app.focus', runsIn: 'main' })); // the built-ins (Task 4)
  expect(r.list).toContainEqual(expect.objectContaining({ id: 'claude.openSettingsFiles', runsIn: 'renderer' })); // commands/claude.ts
  for (const c of HOME_COMMANDS) expect(r.list).toContainEqual(c); // FakeCore registers the home commands, as Core does
  expect(r.run.ok).toBe(false);
  expect(r.calls).toContainEqual({ method: 'executeCommand', args: ['no.such', { x: 1 }] });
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
  const hook = menuHookFile();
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

  const getCalls = async () => await f.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<{ method: string; args: unknown[] }[]> } }).inbox.__calls());
  await expect.poll(getCalls, { timeout: 5000 }).toContainEqual({ method: 'updateSettings', args: [{ notify: { soundsOn: false } }] });
  fs.rmSync(path.dirname(hook), { recursive: true, force: true });
});
