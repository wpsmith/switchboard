// Hiding the whole sidebar (⌘B, view.toggleSidebar): the title bar's toggle, the waiting badge while it's hidden,
// the sidebar.visible setting, and ⌘B doing nothing while typing.
import { test, expect, type Page } from '@playwright/test';
import { fakeCalls, launchFake, openAgent, patchSnapshot, type FakeApp } from './app';
import { homeFixture } from './home-fixture';

let f: FakeApp;
test.afterEach(async () => f?.close());

const toggle = (w: Page) => w.locator('.bar .sidetog');
const side = (w: Page) => w.locator('#side');
const settingsCalls = async (w: Page) => (await fakeCalls(w)).filter((c) => c.method === 'updateSettings').map((c) => c.args[0]);
const mainFillsWindow = async (w: Page) => {
  const box = (await w.locator('#main').boundingBox())!;
  return Math.abs(box.width - (await w.evaluate(() => window.innerWidth))) <= 1;
};

test('the toggle hides the sidebar, the badge counts the open asks, and ⌘B shows it again', async () => {
  f = await launchFake(homeFixture());
  const w = f.window;
  await expect(w.locator('.bar > .sidetog + .brand')).toHaveCount(1); // before the logo
  await expect(toggle(w)).toHaveAttribute('aria-label', 'Hide sidebar');
  await expect(toggle(w)).toHaveAttribute('title', 'Hide sidebar (⌘B)');
  const head = await w.locator('.side .grp[data-sec="waiting"]').innerText();
  const open = head.match(/\((\d+)\)/)![1]!;
  await expect(toggle(w).locator('.sbadge')).toBeHidden();

  await toggle(w).click();
  await expect(side(w)).toBeHidden();
  await expect(side(w)).toHaveAttribute('inert', '');
  await expect.poll(() => mainFillsWindow(w)).toBe(true);
  await expect(toggle(w)).toHaveAttribute('aria-label', 'Show sidebar');
  await expect(toggle(w)).toHaveAttribute('title', `Show sidebar (⌘B), ${open} waiting on you`);
  const badge = toggle(w).locator('.sbadge');
  await expect(badge).toHaveText(open);
  await expect(badge).toHaveClass(/\blate\b/); // api-7a has waited over an hour
  await patchSnapshot(f.app, { asks: [] });
  await expect(badge).toBeHidden(); // nothing waiting: no badge
  await expect.poll(() => settingsCalls(w)).toEqual([{ sidebar: { visible: false } }]);

  // the palette follows the main pane while the sidebar is hidden
  await w.keyboard.press('Meta+Shift+P');
  const pal = (await w.getByRole('dialog', { name: 'Command palette' }).boundingBox())!;
  expect(Math.abs(pal.x + pal.width / 2 - (await w.evaluate(() => window.innerWidth)) / 2)).toBeLessThan(2);
  await w.keyboard.press('Escape');

  await w.keyboard.press('Meta+b');
  await expect(side(w)).toBeVisible();
  await expect(side(w)).not.toHaveAttribute('inert', '');
  await expect(toggle(w)).toHaveAttribute('aria-label', 'Hide sidebar');
  await expect.poll(() => settingsCalls(w)).toEqual([{ sidebar: { visible: false } }, { sidebar: { visible: true } }]);
});

test('the badge is amber while every ask is under an hour old', async () => {
  const now = Date.now();
  f = await launchFake(homeFixture({ now, settings: { sidebar: { visible: false } } }));
  const w = f.window;
  await expect(side(w)).toBeHidden();
  const asks = await w.evaluate(async () => (await (window as unknown as { inbox: { getSnapshot(): Promise<{ asks: { since: number; state: string }[] }> } }).inbox.getSnapshot()).asks);
  await patchSnapshot(f.app, { asks: asks.map((a) => ({ ...a, since: Date.now() - 5 * 60_000 })) as never });
  const badge = toggle(w).locator('.sbadge');
  await expect(badge).toHaveText(String(asks.filter((a) => a.state === 'open').length));
  await expect(badge).not.toHaveClass(/\blate\b/);
});

test('the choice survives a relaunch: sidebar.visible false opens with the sidebar hidden', async () => {
  f = await launchFake(homeFixture({ settings: { sidebar: { visible: false } } }));
  const w = f.window;
  await expect(w.locator('.main .hpane')).toHaveCount(1);
  await expect(side(w)).toBeHidden();
  await expect(toggle(w)).toHaveAttribute('aria-label', 'Show sidebar');
  await expect.poll(() => mainFillsWindow(w)).toBe(true);
});

// One listener (the keybindings'), so one press is one toggle and one settings write.
test('⌘B toggles exactly once per press', async () => {
  f = await launchFake(homeFixture());
  const w = f.window;
  await expect(side(w)).toBeVisible();
  await w.locator('.main .head, .main .hpane').first().click();
  await w.keyboard.press('Meta+b');
  await expect(side(w)).toBeHidden();
  await new Promise((r) => setTimeout(r, 300));
  await expect(side(w)).toBeHidden();
  expect(await settingsCalls(w)).toEqual([{ sidebar: { visible: false } }]);
});

test('⌘B in the composer does nothing', async () => {
  f = await launchFake(homeFixture());
  const w = f.window;
  await openAgent(w, 'api-7a');
  const box = w.locator('#cin');
  await box.click();
  await box.fill('draft');
  await w.keyboard.press('Meta+b');
  await new Promise((r) => setTimeout(r, 300));
  await expect(side(w)).toBeVisible();
  await expect(box).toHaveValue('draft');
  expect(await settingsCalls(w)).toEqual([]);
});

test('view.toggleSidebar is listed and runs in the window', async () => {
  f = await launchFake(homeFixture());
  const w = f.window;
  type Api = { executeCommand(id: string): Promise<{ ok: boolean }>; listCommands(): Promise<{ id: string; title: string; category: string; runsIn: string }[]> };
  const list = await w.evaluate(() => (window as unknown as { inbox: Api }).inbox.listCommands());
  expect(list.find((c) => c.id === 'view.toggleSidebar')).toMatchObject({ title: 'View: Toggle Sidebar', category: 'View', runsIn: 'renderer' });
  expect(await w.evaluate(() => (window as unknown as { inbox: Api }).inbox.executeCommand('view.toggleSidebar'))).toEqual({ ok: true });
  await expect(side(w)).toBeHidden();
});

test('All settings lists sidebar.visible', async () => {
  f = await launchFake(homeFixture());
  const w = f.window;
  await w.locator('.side [data-allset]').click();
  await expect(w.locator('.arow[data-id="sidebar.visible"] input[type=checkbox]')).toBeChecked();
});
