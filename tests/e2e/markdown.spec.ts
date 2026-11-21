// Agent messages render as Markdown in the thread, and their links open in the default browser.
// MOCK: FakeCore stands in for the real Core (see ./app.ts); shell.openExternal is replaced so no browser opens.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, launchFake, type FakeApp } from './app';

const CLAYMORE = '5e550001-0000-4000-8000-000000000001';
const TEXT = [
  'The **storage** tests pass:',
  '',
  '| Suite | Result |',
  '|:------|:------:|',
  '| MinIO | pass |',
  '',
  '- one',
  '- two',
  '',
  'Details at https://example.com/run and <img src=x onerror="window.__xss=1">'
].join('\n');

let f: FakeApp, dir: string;

test.beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-markdown-'));
  const base = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  base.threads[CLAYMORE].push({ id: 'claymore-b8-md', sessionId: CLAYMORE, kind: 'agent', ts: 1795092700000, text: TEXT });
  const file = path.join(dir, 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify(base));
  f = await launchFake(file);
  await f.window.locator('.side .item.compact[data-go]', { hasText: 'claymore-b8' }).click();
});
test.afterEach(async () => {
  await f?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an agent message shows its table, bold words and bullet list', async () => {
  const msg = f.window.locator('#msg-claymore-b8-md .txt');
  await expect(msg.locator('table th')).toHaveText(['Suite', 'Result']);
  await expect(msg.locator('table td')).toHaveText(['MinIO', 'pass']);
  await expect(msg.locator('strong')).toHaveText('storage');
  await expect(msg.locator('ul > li')).toHaveText(['one', 'two']);
  await expect(msg.locator('img')).toHaveCount(0);
  await expect(msg).toContainText('<img src=x onerror="window.__xss=1">');
  expect(await f.window.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
});

test('a link in a message opens in the default browser, not in the app', async () => {
  await f.app.evaluate(({ shell }) => {
    (globalThis as unknown as { opened: string[] }).opened = [];
    shell.openExternal = async (url: string) => void (globalThis as unknown as { opened: string[] }).opened.push(url); // MOCK: no real browser
  });
  const windows = () => f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  const n = await windows();
  await f.window.locator('#msg-claymore-b8-md a', { hasText: 'https://example.com/run' }).click();
  await expect.poll(() => f.app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual(['https://example.com/run']);
  expect(await windows()).toBe(n);
  await expect(f.window.locator('.head .name')).toHaveText('claymore-b8');
});
