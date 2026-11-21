// Electron hardening of the app's own pages (final review I5; spec 6.1, 6.9): the main window and the panels
// never navigate away from the app's page or open windows, and a file dropped anywhere is not opened.
// MOCK: FakeCore stands in for the real Core (see ./app.ts); notify requests are pushed into main the way Core emits them.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchFake, type FakeApp } from './app';
import type { NotifyRequest } from '../../src/main/core';

let f: FakeApp, dir: string, evil: string;

test.beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-hardening-'));
  evil = path.join(dir, 'evil.html');
  fs.writeFileSync(evil, '<title>evil</title><p>dropped page</p>');
  f = await launchFake();
  await expect(f.window.locator('.head .name')).not.toBeEmpty();
});
test.afterEach(async () => {
  await f?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const windowCount = () => f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

/**
 * Tries a renderer-initiated navigation to the dropped page, waits, and returns the page's text. Checked by
 * evaluate: Playwright's locators keep waiting for the navigation that main refused, so they're not used after.
 */
async function tryNavigate(p: Page): Promise<string> {
  const before = p.url();
  await p.evaluate(() => ((window as unknown as { __same: boolean }).__same = true));
  await p.evaluate((to) => void (location.href = to), `file://${evil}`);
  await p.waitForTimeout(1000);
  expect(p.url()).toBe(before);
  expect(await p.evaluate(() => (window as unknown as { __same?: boolean }).__same), 'the same document, never reloaded').toBe(true);
  return p.evaluate(() => document.body.innerText);
}

test('the main window stays on its page when something navigates it, and window.open opens nothing', async () => {
  const n = await windowCount();
  expect(await tryNavigate(f.window)).toContain('claymore-b8');
  expect(await f.window.evaluate(() => typeof (window as unknown as { inbox?: unknown }).inbox)).toBe('object');
  expect(await f.window.evaluate((to) => window.open(to) === null, `file://${evil}`)).toBe(true);
  await f.window.waitForTimeout(500);
  expect(await windowCount()).toBe(n);
});

test('a drop anywhere on the main window is stopped at the document', async () => {
  const prevented = await f.window.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['<p>x</p>'], 'evil.html', { type: 'text/html' }));
    const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
    const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
    document.querySelector('.side')!.dispatchEvent(over);
    document.querySelector('.side')!.dispatchEvent(drop);
    return [over.defaultPrevented, drop.defaultPrevented];
  });
  expect(prevented).toEqual([true, true]);
});

test('a panel stays on its page when something navigates it, and window.open opens nothing', async () => {
  const n: NotifyRequest = { event: 'blocked', sessionId: '5e550001-0000-4000-8000-000000000001', askId: 'a1', title: 'claymore-b8', body: 'Which port?', options: [] };
  await f.app.evaluate(({ ipcMain }, n) => void ipcMain.emit('inbox:__notify', {}, n), n);
  await expect.poll(() => f.app.windows().filter((w) => w !== f.window).length).toBe(1);
  const panel = f.app.windows().find((w) => w !== f.window)!;
  await expect(panel.getByText('Which port?')).toBeVisible();
  const count = await windowCount();
  expect(await tryNavigate(panel)).toContain('Which port?');
  expect(await panel.evaluate((to) => window.open(to) === null, `file://${evil}`)).toBe(true);
  await panel.waitForTimeout(500);
  expect(await windowCount()).toBe(count);
});
