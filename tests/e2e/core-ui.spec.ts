// Renderer core views (spec 6.11, prototype markers 2-5, 7, 11-16) on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for the real Core; the fixture holds the prototype's mock data.
// Fixture timestamps are absolute (2026-11-19), so no assertion depends on an exact age.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, launchFake, menuHookFile, type FakeApp } from './app';

const CLAYMORE = '5e550001-0000-4000-8000-000000000001';
const BASE = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const temps: string[] = [];
let f: FakeApp;

/** The core fixture with top-level fields replaced, written to a temp file. */
function fixtureWith(patch: Record<string, unknown>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-fixture-'));
  temps.push(dir);
  const file = path.join(dir, 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify({ ...BASE, ...patch }));
  return file;
}

type Call = { method: string; args: unknown[] };
const calls = () => f.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls());
const sessionRow = (name: string) => f.window.locator('.side .item.compact[data-go]', { hasText: name });

test.afterEach(async () => {
  await f?.close();
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

test('the sidebar lists what is waiting on you, oldest first', async () => {
  f = await launchFake();
  await expect(f.window.locator('.side .grp', { hasText: 'Waiting on you' })).toHaveText('Waiting on you (4)');
  await expect(f.window.locator('.side [data-ask] .snip')).toHaveText([
    'Which SMTP port should Mailpit use locally, 1025 or 2525?',
    'Should the permit export include cancelled works?',
    'Review the filters panel layouts in Lavish',
    'Which Jira project key should the epic links use, CUT or PCD?'
  ]);
  await expect(f.window.locator('.side')).not.toContainText('Ask detection: rules only');
});

test('clicking an ask opens its session with the ask pinned', async () => {
  f = await launchFake();
  await sessionRow('stretch-81').click();
  await expect(f.window.locator('.head .name')).toHaveText('stretch-81');
  await f.window.locator('.side [data-ask="a1"]').click();
  await expect(f.window.locator('.head .name')).toHaveText('claymore-b8');
  await expect(f.window.locator('#pin-a1')).toBeVisible();
  await expect(f.window.locator('#pin-a1')).toContainText('Which SMTP port should Mailpit use locally, 1025 or 2525?');
});

test('a quick answer sends the option for that ask', async () => {
  f = await launchFake();
  await f.window.locator('.side [data-ask="a1"]').click();
  await f.window.locator('#pin-a1').getByRole('button', { name: '1025 is right' }).click();
  await expect.poll(calls).toContainEqual({ method: 'send', args: [CLAYMORE, '1025 is right', 'a1'] });
});

test('a held send keeps the text in the composer and shows why', async () => {
  f = await launchFake(fixtureWith({ sendResult: { ok: false, held: 'menu-showing', detail: 'Claude is showing a menu' } }));
  await sessionRow('claymore-b8').click();
  const box = f.window.getByRole('textbox', { name: 'Message claymore-b8' });
  await box.fill('hello there');
  await box.press('Enter');
  await expect(f.window.locator('.compose')).toContainText('Claude is showing a menu');
  await expect(box).toHaveValue('hello there');
  await expect.poll(calls, { timeout: 5000 }).toContainEqual({ method: 'send', args: [CLAYMORE, 'hello there'] });
});

// Task 22b: composer is a textarea (ruling 28)
test('composer is a textarea that sends multi-line text, Shift+Enter adds a newline', async () => {
  f = await launchFake();
  await sessionRow('claymore-b8').click();
  const box = f.window.getByRole('textbox', { name: 'Message claymore-b8' });

  // Verify it's a textarea by checking the tag name
  const tagName = await box.evaluate((el) => el.tagName);
  expect(tagName).toBe('TEXTAREA');

  // Type multi-line text with Shift+Enter
  await box.fill('line one');
  await box.press('Shift+Enter');
  await box.type('line two');
  await expect(box).toHaveValue('line one\nline two');

  // Enter sends the multi-line text
  await box.press('Enter');
  await expect.poll(calls).toContainEqual({ method: 'send', args: [CLAYMORE, 'line one\nline two'] });
});

test('a session outside tmux and herdr is read-only', async () => {
  f = await launchFake();
  await sessionRow('stretch-81').click();
  await expect(f.window.locator('.compose .readonly')).toHaveText(
    "Read-only. This session isn't running in tmux or herdr, so the app can't type into it. Restart it with your claude function to reply from here."
  );
  await expect(f.window.locator('.compose textarea')).toBeDisabled();
  await expect(f.window.locator('.head .via')).toHaveText('Not in tmux or herdr');
});

test('the session header shows the folder on a second line', async () => {
  f = await launchFake();
  await sessionRow('claymore-b8').click();
  const name = f.window.locator('.head .name'), folder = f.window.locator('.head .path');
  await expect(folder).toHaveText('~/Projects/security/Claymore');
  await expect(f.window.locator('.head .via')).toHaveText('Replies go to tmux pane claymore:1');
  const [n, p] = [await name.boundingBox(), await folder.boundingBox()];
  expect(p!.y).toBeGreaterThanOrEqual(n!.y + n!.height - 1);
});

test('the thread shows messages, tool runs and the ask marker', async () => {
  f = await launchFake();
  await sessionRow('claymore-b8').click();
  const msgs = f.window.locator('.msgs');
  await expect(msgs.locator('.tools').first()).toHaveText('Ran 6 tools: Edit ×3, Bash ×2, Read');
  await expect(msgs.locator('.m.asked .tag.open')).toHaveText('Waiting on you');
  await expect(msgs).toContainText('Mail tests pass on 1025. Next is the upload size limit.');
});

test('the title bar carries the Brand logo', async () => {
  f = await launchFake();
  await expect(f.window.locator('.bar svg[aria-label="Brand"]')).toBeVisible();
  await expect(f.window.locator('.bar .title')).toHaveText('Switchboard');
});

test('rules-only ask detection is shown in the sidebar footer', async () => {
  f = await launchFake(fixtureWith({ classifierStatus: 'rules-only' }));
  await expect(f.window.locator('.side')).toContainText('Ask detection: rules only');
});

test('picking an ask in the menu bar opens the app on it', async () => {
  const hook = menuHookFile();
  temps.push(path.dirname(hook));
  f = await launchFake(FIXTURE, ['-r', hook]);
  await expect(f.window.locator('.side .grp', { hasText: 'Waiting on you' })).toBeVisible();
  await expect.poll(() => f.app.evaluate(() => !!(globalThis as { __trayMenu?: unknown }).__trayMenu)).toBe(true);
  await f.app.evaluate(() => {
    type Item = { label: string; click(): void };
    const items = (globalThis as unknown as { __trayMenu: { items: Item[] } }).__trayMenu.items;
    items.find((i) => i.label.startsWith('product-cutlass-dashboard:'))!.click();
  });
  await expect(f.window.locator('.head .name')).toHaveText('product-cutlass-dashboard');
  await expect(f.window.locator('#pin-a3')).toBeVisible();
});

test('a failing snapshot or thread fetch leaves no unhandled rejection', async () => {
  f = await launchFake();
  await expect(f.window.locator('.head .name')).not.toBeEmpty();
  const errors: string[] = [];
  f.window.on('pageerror', (e) => errors.push(e.message));
  await f.app.evaluate(({ ipcMain, BrowserWindow }, base) => {
    for (const ch of ['inbox:getThread', 'inbox:getSnapshot']) {
      ipcMain.removeHandler(ch);
      ipcMain.handle(ch, () => Promise.reject(new Error(`${ch} failed`)));
    }
    // Newer activity everywhere: the open thread refetches and every other session counts its unread.
    const sessions = base.sessions.map((s: { lastActivity: number }) => ({ ...s, lastActivity: s.lastActivity + 60_000 }));
    BrowserWindow.getAllWindows()[0].webContents.send('inbox:onSnapshot', { ...base, sessions });
  }, BASE);
  await f.window.reload(); // the startup getSnapshot fails too
  await f.window.waitForLoadState('load');
  await f.window.evaluate(() => new Promise((r) => setTimeout(r, 500)));
  expect(errors).toEqual([]);
});

test('the sidebar footer shows import progress while the first-launch import runs (Ruling 33)', async () => {
  f = await launchFake(fixtureWith({ importing: { done: 3, total: 12 } }));
  await expect(f.window.locator('.side .importing')).toHaveText('Importing history… 3 of 12 files');
});

test('no import progress line once the import is done', async () => {
  f = await launchFake();
  await expect(f.window.locator('.side .grp', { hasText: 'Waiting on you' })).toBeVisible();
  await expect(f.window.locator('.side')).not.toContainText('Importing history');
});
