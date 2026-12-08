// The home pane's shell (home feed plan Task 5): launch, the switcher, ⌘1 to ⌘3, the title, commands,
// unread counts from seenAt, and the pane after the last agent is removed.
import fs from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import type { Session, ThreadItem } from '../../src/shared/types';
import { fakeCalls, launchFake, openAgent, openSettings, patchSnapshot, type FakeApp } from './app';
import { homeFixture } from './home-fixture';

let f: FakeApp;
test.afterEach(async () => f?.close());

const pressed = (w: Page) => w.locator('.views button[aria-pressed="true"]');
const paneName = (w: Page) => w.locator('.main .hpane .hhead .name');
const settingsCalls = async (w: Page) => (await fakeCalls(w)).filter((c) => c.method === 'updateSettings').map((c) => c.args[0]);

test('the first run opens the home pane in Overview', async () => {
  f = await launchFake(homeFixture());
  await expect(paneName(f.window)).toHaveText('Overview');
  await expect(pressed(f.window)).toHaveCount(1);
  await expect(pressed(f.window)).toHaveAttribute('aria-label', 'Overview');
});

test('launch opens the remembered view', async () => {
  f = await launchFake(homeFixture({ settings: { home: { view: 'home' } } }));
  await expect(paneName(f.window)).toHaveText('Home');
  await expect(pressed(f.window)).toHaveAttribute('aria-label', 'Home');
});

// view.default (All settings): a set default beats the remembered view at launch, Focus included; 'last' is the remembered one.
test('view.default picks the launch view; set to Overview in All settings, a relaunch opens Overview', async () => {
  f = await launchFake(homeFixture({ settings: { home: { view: 'home' }, view: { default: 'focus' } } }));
  await expect(pressed(f.window)).toHaveAttribute('aria-label', 'Focus');

  await openSettings(f.window);
  await f.window.locator('.aset [data-id="view.default"] select').selectOption('overview');
  await expect.poll(() => settingsCalls(f.window)).toContainEqual({ view: { default: 'overview' } });
  await f.window.reload(); // the window starts over; FakeCore keeps the setting, as settings.json would
  await expect(paneName(f.window)).toHaveText('Overview');
  await expect(pressed(f.window)).toHaveAttribute('aria-label', 'Overview');
});

test('the switcher: buttons and ⌘1 to ⌘3 press one view; only Home and Overview are remembered', async () => {
  f = await launchFake(homeFixture());
  const w = f.window;
  await expect(w.locator('.bar > :last-child')).toHaveClass('gear'); // the Settings gear, then nothing
  await expect(w.locator('.bar > :nth-last-child(2)')).toHaveClass('views');
  await expect(w.locator('.views')).toHaveAttribute('role', 'group');
  await expect(w.locator('.views')).toHaveAttribute('aria-label', 'View');
  for (const [name, key] of [['Home', '1'], ['Overview', '2'], ['Focus', '3']]) {
    await expect(w.getByRole('button', { name, exact: true })).toHaveAttribute('title', `${name} (⌘${key})`);
  }
  for (const name of ['Focus', 'Home', 'Overview']) {
    await w.getByRole('button', { name, exact: true }).click();
    await expect(paneName(w)).toHaveText(name);
    await expect(pressed(w)).toHaveCount(1);
    await expect(pressed(w)).toHaveAttribute('aria-label', name);
  }
  for (const [key, name] of [['3', 'Focus'], ['1', 'Home'], ['2', 'Overview']]) {
    await w.keyboard.press(`Meta+${key}`);
    await expect(paneName(w)).toHaveText(name);
    await expect(pressed(w)).toHaveCount(1);
    await expect(pressed(w)).toHaveAttribute('aria-label', name);
  }
  await expect.poll(() => settingsCalls(w)).toEqual([
    { home: { view: 'home' } }, { home: { view: 'overview' } }, { home: { view: 'home' } }, { home: { view: 'overview' } }
  ]);
});

test('the title goes back to the last of Home or Overview', async () => {
  f = await launchFake(homeFixture());
  const w = f.window, title = w.locator('.bar button.title');
  await expect(title).toHaveAttribute('title', 'Back to Home or Overview, whichever you used last');
  await w.keyboard.press('Meta+2');
  await w.keyboard.press('Meta+3');
  await expect(paneName(w)).toHaveText('Focus');
  await title.click();
  await expect(paneName(w)).toHaveText('Overview');
  await w.keyboard.press('Meta+1');
  await w.keyboard.press('Meta+3');
  await expect(paneName(w)).toHaveText('Focus');
  await title.click();
  await expect(paneName(w)).toHaveText('Home');
});

test('leaving for an agent and coming back, including while typing', async () => {
  f = await launchFake(homeFixture());
  const w = f.window;
  await expect(paneName(w)).toHaveText('Overview');
  await openAgent(w, 'api-7a');
  await expect(w.locator('.hpane')).toHaveCount(0);
  await expect(pressed(w)).toHaveCount(0);
  await w.keyboard.press('Meta+2');
  await expect(paneName(w)).toHaveText('Overview');
  await openAgent(w, 'api-7a');
  const box = w.locator('#cin');
  await box.click();
  await box.fill('draft');
  await w.keyboard.press('Meta+3');
  await expect(paneName(w)).toHaveText('Focus');
  await openAgent(w, 'api-7a');
  await expect(w.locator('#cin')).toHaveValue('draft');
});

test('commands: view.focus runs in the window, and the five home commands are listed', async () => {
  f = await launchFake(homeFixture());
  const w = f.window;
  await expect(paneName(w)).toHaveText('Overview');
  type Api = { executeCommand(id: string): Promise<{ ok: boolean }>; listCommands(): Promise<{ id: string; title: string; category: string }[]> };
  const run = await w.evaluate(() => (window as unknown as { inbox: Api }).inbox.executeCommand('view.focus'));
  expect(run).toEqual({ ok: true });
  await expect(paneName(w)).toHaveText('Focus');
  const list = await w.evaluate(() => (window as unknown as { inbox: Api }).inbox.listCommands());
  const mine = list.filter((c) => ['view.home', 'view.overview', 'view.focus', 'home.markAllSeen', 'home.toggleSort'].includes(c.id))
    .map(({ id, title, category }) => ({ id, title, category }));
  expect(mine).toEqual([
    { id: 'view.home', title: 'Show Home', category: 'View' },
    { id: 'view.overview', title: 'Show Overview', category: 'View' },
    { id: 'view.focus', title: 'Answer in Focus', category: 'View' },
    { id: 'home.markAllSeen', title: 'Mark All as Seen', category: 'Home' },
    { id: 'home.toggleSort', title: 'Toggle Feed Sort Order', category: 'Home' }
  ]);
});

test('commands: runRendererCommand runs each home command exactly once', async () => {
  f = await launchFake(homeFixture());
  const w = f.window;
  await expect(paneName(w)).toHaveText('Overview');
  type Api = { executeCommand(id: string): Promise<{ ok: boolean }> };
  for (const id of ['home.toggleSort', 'home.markAllSeen', 'view.home'])
    expect(await w.evaluate((c) => (window as unknown as { inbox: Api }).inbox.executeCommand(c), id)).toEqual({ ok: true });
  await expect(paneName(w)).toHaveText('Home');
  await expect.poll(async () => (await settingsCalls(w)).length).toBe(3);
  await new Promise((r) => setTimeout(r, 300)); // a second subscriber would have written by now
  const calls = (await settingsCalls(w)) as Record<string, unknown>[];
  expect(calls).toEqual([{ home: { sortOrder: 'newest' } }, { homeSeenAt: expect.any(Number) }, { home: { view: 'home' } }]);
});

test('unread counts come from seenAt, so they survive a reload', async () => {
  const fixture = homeFixture();
  f = await launchFake(fixture);
  const w = f.window, row = w.locator('.side .swipe .item', { hasText: 'eval-12' });
  await expect(row.locator('.unread')).toHaveText('2');
  await expect(row.locator('.unread')).toHaveAttribute('title', '2 unread messages');
  await expect(row.locator('.unread')).toHaveAttribute('aria-label', '2 unread messages');
  // Seen past the second of its three agent messages: the count and its text drop to one
  const snap = JSON.parse(fs.readFileSync(fixture, 'utf8')) as { sessions: Session[]; threads: Record<string, ThreadItem[]> };
  const seenAt = snap.threads['eval-12']!.filter((i) => i.kind === 'agent')[1]!.ts;
  await patchSnapshot(f.app, { sessions: snap.sessions.map((s) => (s.id === 'eval-12' ? { ...s, seenAt } : s)) });
  await expect(row.locator('.unread')).toHaveText('1');
  await expect(row.locator('.unread')).toHaveAttribute('title', '1 unread message');
  await expect(row.locator('.unread')).toHaveAttribute('aria-label', '1 unread message');
  await openAgent(w, 'eval-12');
  await expect(row.locator('.unread')).toHaveCount(0);
  await expect.poll(async () => (await fakeCalls(w)).some((c) => c.method === 'setViewing' && c.args[0] === 'eval-12')).toBe(true);
  await w.reload();
  await expect(paneName(w)).toHaveText('Overview');
  await expect(row).toBeVisible();
  await expect(row.locator('.when')).toBeVisible();
  await expect(row.locator('.unread')).toHaveCount(0);
});

test('removing the open agent shows the home pane', async () => {
  f = await launchFake(homeFixture());
  const w = f.window;
  await expect(paneName(w)).toHaveText('Overview');
  const one = await w.evaluate(async () => (await (window as unknown as { inbox: { getSnapshot(): Promise<{ sessions: { id: string }[] }> } }).inbox.getSnapshot()).sessions.filter((s) => s.id === 'web-b8'));
  await patchSnapshot(f.app, { sessions: one as never, asks: [] });
  await openAgent(w, 'web-b8');
  await w.locator('.main [data-remove]').click();
  await w.locator('dialog.confirm button[value="remove"]').click();
  await expect(paneName(w)).toHaveText('Overview');
  await expect(pressed(w)).toHaveAttribute('aria-label', 'Overview');
});

test('a navigate from main still opens that agent', async () => {
  f = await launchFake(homeFixture());
  await expect(paneName(f.window)).toHaveText('Overview');
  await f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('inbox:navigate', { sessionId: 'docs-91' }));
  await expect(f.window.locator('.main .head .name')).toHaveText('docs-91');
  await expect(f.window.locator('.hpane')).toHaveCount(0);
});

test('no agents: "No agents yet" and New session', async () => {
  f = await launchFake(homeFixture({ empty: true }));
  const w = f.window;
  await expect(w.locator('.main .hpane')).toContainText('No agents yet');
  await w.locator('.main .hpane').getByRole('button', { name: 'New session' }).click();
  await expect(w.locator('.main .hpane')).toHaveCount(0);
  await expect(w.locator('.main')).toContainText('New session');
});
