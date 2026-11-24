// Colour palettes applied (colour palettes spec 5.3–5.7, 6) on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for the real Core; tests/stubs/afplay stands in for afplay.
// Playwright forces a light colour scheme on every page, so a check of the mode main set through
// nativeTheme first turns that off on the page (colorScheme: null).
import { test, expect, type Page } from '@playwright/test';
import { launchWithAppearance, type FakeApp } from './app';
import type { NotifyRequest } from '../../src/main/core';
import type { Settings } from '../../src/shared/types';

let f: FakeApp;

const token = (p: Page, name: string) =>
  p.evaluate((name) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim(), name);
const bgOfMain = () => f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('panel.html'))!.getBackgroundColor());
const setAppearance = (a: Partial<Settings['appearance']>) =>
  f.window.evaluate((a) => (window as unknown as { inbox: { updateSettings(p: unknown): Promise<void> } }).inbox.updateSettings({ appearance: a }), a);
const cable = () => f.window.locator('.bar .mark .cable').first().evaluate((el) => getComputedStyle(el).stroke);
const notify = (n: NotifyRequest) => f.app.evaluate(({ ipcMain }, n) => void ipcMain.emit('inbox:__notify', {}, n), n);
const ask = (askId: string): NotifyRequest => ({
  event: 'blocked', sessionId: '5e550001-0000-4000-8000-000000000001', askId, title: 'claymore-b8',
  body: 'Which SMTP port should Mailpit use locally, 1025 or 2525?', options: ['1025 is right', 'Use 2525']
});
/** The one open panel, once it's there and drawn. */
async function openPanel(): Promise<Page> {
  await expect.poll(() => f.app.windows().filter((w) => w !== f.window && !w.isClosed()).length).toBe(1);
  const panel = f.app.windows().find((w) => w !== f.window && !w.isClosed())!;
  await expect(panel.locator('.ntf')).toBeVisible();
  return panel;
}

async function launch(a: Partial<Settings['appearance']>): Promise<void> {
  f = await launchWithAppearance(a);
  await expect(f.window.locator('.head .name')).not.toBeEmpty();
}
test.afterEach(async () => f?.close());

test('launches in the chosen palette and mode, background first', async () => {
  await launch({ palette: 'paper', mode: 'dark' });
  expect(await bgOfMain()).toMatch(/^#261f19$/i);
  await f.window.emulateMedia({ colorScheme: null });
  expect(await token(f.window, 'win')).toBe('#261F19');
  expect(await f.window.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true);
});

test('an unknown palette, and customPalettes that is not a list, launch in Switchboard', async () => {
  await launch({ palette: 'nope', mode: 'dark', customPalettes: 'str' as never });
  await f.window.emulateMedia({ colorScheme: null });
  expect(await token(f.window, 'teal')).toBe('#3DBDB0'); // dark: only main's themeSource gives it under a light system
  expect(await bgOfMain()).toMatch(/^#181b20$/i);
  // Away and back: the second Switchboard can only come from the inserted CSS resolving 'nope', not styles.css.
  await setAppearance({ palette: 'forest' });
  await expect.poll(() => token(f.window, 'teal')).toBe('#4CB483');
  await setAppearance({ palette: 'nope' });
  await expect.poll(() => token(f.window, 'teal')).toBe('#3DBDB0');
  await expect.poll(bgOfMain).toMatch(/^#181b20$/i);
});

test('palette and mode switch live, without a reload', async () => {
  await launch({});
  await f.window.evaluate(() => { (window as unknown as { __same: boolean }).__same = true; });
  await f.window.emulateMedia({ colorScheme: null });

  await setAppearance({ palette: 'forest', mode: 'light' });
  await expect.poll(() => token(f.window, 'teal')).toBe('#00663E');

  await setAppearance({ mode: 'dark' });
  await expect.poll(() => token(f.window, 'teal')).toBe('#4CB483');
  await expect.poll(bgOfMain).toMatch(/^#162019$/i);

  await setAppearance({ mode: 'system' });
  await expect.poll(() => f.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('system');
  expect(await f.window.evaluate(() => (window as unknown as { __same?: boolean }).__same)).toBe(true); // no reload
});

test('panels follow: an open one switches, a new one opens in the new palette', async () => {
  await launch({});
  await notify(ask('a1'));
  const panel = await openPanel();
  await panel.emulateMedia({ colorScheme: null });

  await setAppearance({ palette: 'rose', mode: 'dark' });
  await expect.poll(() => token(panel, 'win')).toBe('#271A1F');

  await panel.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect.poll(() => panel.isClosed()).toBe(true);
  await notify(ask('a2'));
  const next = await openPanel();
  await next.emulateMedia({ colorScheme: null });
  expect(await token(next, 'win')).toBe('#271A1F');
});

test('the mark follows the accent, and stays teal when switched off', async () => {
  await launch({ palette: 'dusk', mode: 'light', markFollowsAccent: false });
  expect(await cable()).toBe('rgb(14, 124, 116)');
  await setAppearance({ markFollowsAccent: true });
  await expect.poll(cable).toBe('rgb(124, 83, 175)');
});
