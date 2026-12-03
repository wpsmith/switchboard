// Notification types, titles and rules (notification rules spec 2, 5, 7) on a FakeCore (see ./app.ts): the panel's
// title, subtitle and type, a late title in place, a snoozed session, and Settings → Notifications' rules.
// MOCK: FakeCore stands in for the real Core, and tests/stubs/afplay for afplay.
import { test, expect, type Page } from '@playwright/test';
import { launchFake, type FakeApp, openSettings } from './app';
import type { NotifyRequest, Retitle } from '../../src/main/core';

const CLAYMORE = '5e550001-0000-4000-8000-000000000001';
const STRETCH = '5e550002-0000-4000-8000-000000000002';
let f: FakeApp;

type Call = { method: string; args: unknown[] };
type Inbox = { __calls(): Promise<Call[]>; updateSettings(p: object): Promise<void>; executeCommand(id: string, a: object): Promise<unknown> };
/** Runs a command the way a click does. */
const run = (id: string, args: object) => f.window.evaluate(([id, args]) => (window as unknown as { inbox: Inbox }).inbox.executeCommand(id, args), [id, args] as const);
const calls = () => f.window.evaluate(() => (window as unknown as { inbox: Inbox }).inbox.__calls());
const notify = (n: NotifyRequest) => f.app.evaluate(({ ipcMain }, n) => void ipcMain.emit('inbox:__notify', {}, n), n);
const retitle = (r: Retitle) => f.app.evaluate(({ ipcMain }, r) => void ipcMain.emit('inbox:__retitle', {}, r), r);
const panels = () => f.app.windows().filter((w) => w !== f.window && !w.isClosed());
const settingsCalls = async () => (await calls()).filter((c) => c.method === 'updateSettings').map((c) => c.args[0]);

async function panelWith(text: string): Promise<Page> {
  let found: Page | undefined;
  await expect.poll(async () => {
    for (const p of panels()) if ((await p.locator('body').innerText().catch(() => '')).includes(text)) return !!(found = p);
    return false;
  }, { message: `a panel showing ${text}` }).toBe(true);
  return found!;
}

const FINISHED: NotifyRequest = {
  event: 'turn-finished', sessionId: STRETCH, askId: null, title: 'stretch-3f', heading: 'stretch-3f finished', ref: 'r1',
  body: 'Split the router into three modules. All 214 tests pass.', options: []
};

test.beforeEach(async () => {
  f = await launchFake();
  await expect(f.window.locator('.head .name')).not.toBeEmpty();
});
test.afterEach(async () => f?.close());

test("a panel shows the title it's given, with its type, and a late title replaces it in place", async () => {
  await notify(FINISHED);
  const p = await panelWith('stretch-3f finished');
  await expect(p.locator('.top .tname')).toHaveText('Finished');
  await expect(p.locator('.top .tdot')).toHaveClass(/t-turn-finished/);
  await expect(p.getByRole('button', { name: 'Snooze notifications' })).toBeVisible();
  await retitle({ ref: 'r1', heading: 'stretch-3f finished: all 214 tests pass', subtitle: 'Split the router into three modules' });
  await expect(p.locator('.tt')).toHaveText('stretch-3f finished: all 214 tests pass');
  await expect(p.locator('.sub')).toHaveText('Split the router into three modules');
  expect(panels()).toHaveLength(1);
});

test('a snoozed session, or a snoozed type, gets no panel; others still do', async () => {
  await run('notify.snooze', { id: CLAYMORE, scope: 'session', for: '1h' });
  await run('notify.snooze', { type: 'update', for: 'tomorrow' });
  await notify({ event: 'went-ahead', sessionId: CLAYMORE, askId: 'a1', title: 'claymore-b8', heading: 'claymore-b8 asked about the port', body: 'Which port?', options: [] });
  await notify({ event: 'update', sessionId: STRETCH, askId: null, title: 'stretch-3f', heading: 'stretch-3f: halfway', body: 'Halfway.', options: [] });
  await notify({ ...FINISHED, ref: undefined });
  await panelWith('stretch-3f finished');
  await new Promise((r) => setTimeout(r, 500));
  expect(panels()).toHaveLength(1);
});

test('Settings → Notifications: snooze a type and resume it, add and edit a schedule, and an agent rule', async () => {
  await openSettings(f.window, 'Notifications');
  const v = f.window.locator('.nset');
  await expect(v.getByText('Nothing is snoozed.')).toBeVisible();

  await v.getByRole('combobox', { name: 'Snooze Informational' }).selectOption('1h');
  await expect(v.locator('.snzrow')).toContainText('Informational');
  await expect(v.locator('tr', { hasText: 'Informational' }).locator('.why')).toContainText('Snoozed until');
  await v.locator('.snzrow').getByRole('button', { name: 'Resume' }).click();
  await expect(v.getByText('Nothing is snoozed.')).toBeVisible();

  await v.getByRole('button', { name: 'Add a schedule' }).click();
  await expect(v.locator('[data-sched="0"]')).toBeVisible();
  await expect.poll(settingsCalls).toContainEqual({ notify: { schedules: [{ name: 'Schedule 2', on: true, days: [], from: '18:00', to: '08:00', allow: [] }] } });
  const row = v.locator('[data-sched="0"]');
  await row.getByRole('checkbox', { name: 'Saturday' }).uncheck();
  await expect.poll(settingsCalls).toContainEqual({ notify: { schedules: [{ name: 'Schedule 2', on: true, days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sun'], from: '18:00', to: '08:00', allow: [] }] } });
  await row.getByRole('checkbox', { name: /Let Needs you through/ }).check();
  await expect(row.getByRole('checkbox', { name: /Let Needs you through/ })).toBeChecked();

  await run('settings.open', { screen: 'notifications', agent: 'stretch-3f' });
  const card = v.locator('[data-agent-card="stretch-3f"]');
  await expect(card).toHaveClass(/ag-sel/);
  await card.getByRole('combobox', { name: 'stretch-3f: Finished' }).selectOption('badge');
  await expect.poll(settingsCalls).toContainEqual({ notify: { agents: { 'stretch-3f': { 'turn-finished': 'badge' } } } });
  await expect(card.locator('.chg')).toHaveCount(1);
  await card.getByRole('button', { name: 'Remove' }).click();
  await expect(card).toHaveCount(0);
});
