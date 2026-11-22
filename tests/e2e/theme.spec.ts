// Light and dark mode following the system (spec 6.11) on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for the real Core; tests/stubs/afplay stands in for afplay.
// The system appearance is stood in for two ways: page.emulateMedia (one page), and nativeTheme.themeSource
// set inside the test's own app process (every window, as a macOS appearance change would). Playwright forces
// a light colour scheme on every page by default, so the second way first turns that off (colorScheme: null).
import { test, expect, type Page } from '@playwright/test';
import { launchFake, type FakeApp } from './app';
import type { NotifyRequest } from '../../src/main/core';

let f: FakeApp;

/** Relative luminance (WCAG) of a computed `rgb(…)`/`rgba(…)` colour. */
function luminance(css: string): number {
  const [r, g, b] = css.match(/[\d.]+/g)!.slice(0, 3).map((n) => Number(n) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const style = (p: Page, sel: string, prop: 'color' | 'backgroundColor') =>
  p.locator(sel).first().evaluate((el, prop) => getComputedStyle(el)[prop], prop);
const mark = (sel: string, prop: 'fill' | 'stroke') =>
  f.window.locator(`.bar .mark ${sel}`).first().evaluate((el, prop) => getComputedStyle(el)[prop], prop);
const setSystem = (mode: 'dark' | 'light') =>
  f.app.evaluate(({ nativeTheme }, mode) => { nativeTheme.themeSource = mode; }, mode);
const bgOfMain = () => f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('panel.html'))!.getBackgroundColor());

test.beforeEach(async () => {
  f = await launchFake();
  await expect(f.window.locator('.head .name')).not.toBeEmpty();
});
test.afterEach(async () => f?.close());

test('the main window switches palettes live, logo included', async () => {
  await f.window.evaluate(() => { (window as unknown as { __same: boolean }).__same = true; });
  await f.window.emulateMedia({ colorScheme: 'dark' });
  expect(luminance(await style(f.window, 'body', 'backgroundColor'))).toBeLessThan(0.2);
  expect(await mark('.jack', 'stroke')).toBe('rgb(107, 115, 125)');
  expect(await mark('.wait', 'fill')).toBe('rgb(242, 184, 75)');
  expect(await mark('.cable', 'stroke')).toBe('rgb(61, 189, 176)');

  await f.window.emulateMedia({ colorScheme: 'light' });
  expect(luminance(await style(f.window, 'body', 'backgroundColor'))).toBeGreaterThan(0.8);
  expect(await mark('.jack', 'stroke')).toBe('rgb(163, 170, 179)');
  expect(await mark('.wait', 'fill')).toBe('rgb(196, 133, 9)');
  expect(await mark('.cable', 'stroke')).toBe('rgb(14, 124, 116)');
  expect(await f.window.evaluate(() => (window as unknown as { __same?: boolean }).__same)).toBe(true); // no reload
});

test('a system change re-themes the window, its background and a new panel', async () => {
  await f.window.emulateMedia({ colorScheme: null });
  await setSystem('dark');
  await expect.poll(async () => luminance(await style(f.window, 'body', 'backgroundColor'))).toBeLessThan(0.2);
  await expect.poll(bgOfMain).toMatch(/^#181b20$/i);

  const n: NotifyRequest = {
    event: 'blocked', sessionId: '5e550001-0000-4000-8000-000000000001', askId: 'a1', title: 'claymore-b8',
    body: 'Which SMTP port should Mailpit use locally, 1025 or 2525?', options: ['1025 is right', 'Use 2525']
  };
  await f.app.evaluate(({ ipcMain }, n) => void ipcMain.emit('inbox:__notify', {}, n), n);
  await expect.poll(() => f.app.windows().filter((w) => w !== f.window).length).toBeGreaterThan(0);
  const panel = f.app.windows().find((w) => w !== f.window)!;
  await expect(panel.locator('.ntf')).toBeVisible();
  await panel.emulateMedia({ colorScheme: null });
  expect(luminance(await style(panel, '.ntf', 'backgroundColor'))).toBeLessThan(0.2);
  expect(luminance(await style(panel, '.ntf .tt', 'color'))).toBeGreaterThan(0.6);

  await setSystem('light');
  await expect.poll(bgOfMain).toMatch(/^#ffffff$/i);
  await expect.poll(async () => luminance(await style(f.window, 'body', 'backgroundColor'))).toBeGreaterThan(0.8);
});
