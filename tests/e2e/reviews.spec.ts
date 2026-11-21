// Lavish reviews in the app (spec 6.7, prototype markers 9, 17-19) on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for the real Core; this file serves each review page itself on a local port.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, launchFake, type FakeApp } from './app';

const BASE = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const ENDED = '30efa232-db81-49e5-85fe-8e0605e18b8c';
let f: FakeApp, server: http.Server, dir: string, base: string;

test.beforeEach(async () => {
  server = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<title>${req.url}</title><p>page</p>`));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const reviews = [
    ...BASE.reviews.map((r: { id: string }) => ({ ...r, url: `${base}/session/${r.id}` })),
    { id: 'r3', machine: 'local', file: '/Users/me/Projects/agents/demo-agents/.lavish/issue-506-a11y-wcag-aa.html', title: 'Issue 506: WCAG AA fixes',
      url: `${base}/session/r3`, status: 'feedback', pendingNotes: 8, listening: false, sessionId: null, lastSessionUuid: ENDED, lastSessionCwd: '/Users/me/Projects/agents/demo-agents' }
  ];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-reviews-'));
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({ ...BASE, reviews }));
  f = await launchFake(path.join(dir, 'snapshot.json'));
});

test.afterEach(async () => {
  await f?.close();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

type Call = { method: string; args: unknown[] };
const calls = () => f.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls());
// As the acceptance harness tells them apart: a WebContentsView's contents report type 'window' but own no window.
const webViews = () => f.app.evaluate(({ webContents, BrowserWindow }) => {
  const pages = new Set(BrowserWindow.getAllWindows().map((b) => b.webContents));
  return webContents.getAllWebContents()
    .filter((w) => w.getType() === 'webview' || w.getType() === 'browserView' || (w.getType() === 'window' && !pages.has(w)))
    .map((w) => w.getURL());
});
const openSession = (name: string) =>
  f.window.locator('.side .item.compact[data-go]').filter({ has: f.window.locator('.name').getByText(name, { exact: true }) }).click();
const tab = (title: string) => f.window.locator('.tabs').getByRole('button', { name: `Review: ${title}`, exact: true });

test('a review card in the thread opens the review in a tab with a web view on its URL', async () => {
  await openSession('cutlass');
  const card = f.window.locator('.msgs .rvcard');
  await expect(card).toContainText('Opened a review: Filters panel: three layouts');
  await expect(card).toContainText('cutlass is waiting for your notes');
  await expect(f.window.locator('.tabs .tab.on')).toHaveText('Thread');
  await card.getByRole('button', { name: 'Open review', exact: true }).click();
  await expect(tab('Filters panel: three layouts')).toHaveClass(/\bon\b/);
  await expect(f.window.locator('.rv-bar')).toContainText('Filters panel: three layouts');
  await expect.poll(webViews).toEqual([`${base}/session/r1`]);
  await f.window.locator('.tabs').getByRole('button', { name: 'Thread', exact: true }).click();
  await expect.poll(webViews, { message: 'the web view goes when the tab does' }).toEqual([]);
});

test('relaying notes asks first, and only sends after confirming', async () => {
  await openSession('stretch-3f');
  await tab('Permit export: column review').click();
  await expect(f.window.getByRole('button', { name: 'Relaunch the session that made it' })).toHaveCount(0);
  await f.window.getByRole('button', { name: 'Send the 2 notes to stretch-3f as a message', exact: true }).click();
  const dialog = f.window.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect.poll(webViews, { message: 'the web view steps aside for the dialog' }).toEqual([]);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  expect((await calls()).some((c) => c.method === 'relayNotes')).toBe(false);

  await f.window.getByRole('button', { name: 'Send the 2 notes to stretch-3f as a message', exact: true }).click();
  await dialog.getByRole('button', { name: /^Send/ }).click();
  await expect.poll(calls).toContainEqual({ method: 'relayNotes', args: ['r2'] });
});

test('a review with no live session is listed on its own and offers to relaunch it', async () => {
  await expect(f.window.locator('.side .grp', { hasText: 'Reviews with no session' })).toBeVisible();
  const row = f.window.locator('.side .item', { hasText: 'Issue 506: WCAG AA fixes' });
  await expect(row).toContainText('8');
  await row.click();
  await expect(f.window.locator('.head')).toContainText("Its session isn't running");
  await expect(f.window.locator('.rv-foot')).toContainText('Made by session 30efa232');
  await expect.poll(webViews).toEqual([`${base}/session/r3`]);
  await f.window.getByRole('button', { name: 'Relaunch the session that made it', exact: true }).click();
  await expect.poll(calls).toContainEqual({ method: 'relaunchForReview', args: ['r3'] });
});

// Final review I6: Lavish pages are agent-written HTML, so the review view is kept apart and gets nothing.
type Opened = { opened: string[] };
/** Runs `js` in the review web view (main side) and returns its result. */
const inReview = (js: string) => f.app.evaluate(async ({ webContents, BrowserWindow }, js) => {
  const pages = new Set(BrowserWindow.getAllWindows().map((b) => b.webContents));
  const wc = webContents.getAllWebContents().find((w) => !pages.has(w) && /^https?:/.test(w.getURL()))!;
  return wc.executeJavaScript(js, true);
}, js);
const reviewSession = () => f.app.evaluate(({ webContents, BrowserWindow, session }) => {
  const pages = new Set(BrowserWindow.getAllWindows().map((b) => b.webContents));
  const wc = webContents.getAllWebContents().find((w) => !pages.has(w) && /^https?:/.test(w.getURL()))!;
  return { isDefault: wc.session === session.defaultSession, persistent: wc.session.isPersistent() };
});

async function openReview(): Promise<void> {
  await openSession('cutlass');
  await f.window.locator('.msgs .rvcard').getByRole('button', { name: 'Open review', exact: true }).click();
  await expect.poll(webViews).toEqual([`${base}/session/r1`]);
  await f.app.evaluate(({ shell }) => {
    (globalThis as unknown as Opened).opened = [];
    shell.openExternal = async (url: string) => void (globalThis as unknown as Opened).opened.push(url); // MOCK: no real browser
  });
}

test('the review view has its own in-memory session and is refused every permission', async () => {
  await openReview();
  expect(await reviewSession()).toEqual({ isDefault: false, persistent: false });
  expect(await inReview('Notification.requestPermission()')).toBe('denied');
  expect(await inReview(`navigator.permissions.query({ name: 'notifications' }).then((p) => p.state)`)).toBe('denied');
  expect(await inReview(`navigator.clipboard.readText().then(() => 'read', (e) => e.name)`)).toBe('NotAllowedError');
});

test('the review view moves within its own origin; a link elsewhere opens in the browser instead', async () => {
  await openReview();
  await inReview(`location.href = '/session/r1/next'`);
  await expect.poll(webViews).toEqual([`${base}/session/r1/next`]);
  const away = base.replace('127.0.0.1', 'localhost') + '/elsewhere';
  await inReview(`location.href = ${JSON.stringify(away)}`);
  await expect.poll(() => f.app.evaluate(() => (globalThis as unknown as Opened).opened)).toEqual([away]);
  expect(await webViews()).toEqual([`${base}/session/r1/next`]);
  await inReview(`location.href = 'file:///etc/hosts'`);
  await f.window.waitForTimeout(500);
  expect(await webViews()).toEqual([`${base}/session/r1/next`]);
  expect(await f.app.evaluate(() => (globalThis as unknown as Opened).opened), 'only web links go to the browser').toEqual([away]);
});
