// To-dos and saved answers in the renderer (spec 6.6, prototype markers 6, 10, 13, 14) on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for the real Core; it keeps to-dos and saved answers in memory.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, launchFake, type FakeApp } from './app';

const CLAYMORE = '5e550001-0000-4000-8000-000000000001';
const BASE = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
let f: FakeApp;
let dir = '';

/** The core fixture with no to-dos, and ask a1 answered from the app with "1025 is right". */
function keepingFixture(): string {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-fixture-'));
  const reply = { id: 'cb-reply', sessionId: CLAYMORE, kind: 'user', ts: 1795092700000, text: '1025 is right', source: 'app', askId: 'a1' };
  const thread = [...BASE.threads[CLAYMORE]];
  thread.splice(3, 0, reply);
  const asks = BASE.asks.map((a: { id: string }) => (a.id === 'a1' ? { ...a, state: 'answered', answerItemId: 'cb-reply', closedAt: 1795092700000 } : a));
  const file = path.join(dir, 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify({ ...BASE, todos: [], asks, threads: { ...BASE.threads, [CLAYMORE]: thread } }));
  return file;
}

const msg = (text: string) => f.window.locator('.msgs .m', { hasText: text });
const STORAGE = 'Storage layer is wired to MinIO';

test.beforeEach(async () => {
  f = await launchFake(keepingFixture());
  await f.window.locator('.side .item.compact[data-go]', { hasText: 'claymore-b8' }).click();
});

test.afterEach(async () => {
  await f?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('clicking the to-do icon on a message turns it on and the sidebar shows To do (1)', async () => {
  const td = msg(STORAGE).locator('.tdbtn');
  await expect(td).toHaveAttribute('aria-pressed', 'false');
  await expect(f.window.locator('.side')).not.toContainText('To do (');
  await td.click();
  await expect(td).toHaveAttribute('aria-pressed', 'true');
  await expect(f.window.locator('.side .grp', { hasText: 'To do' })).toHaveText('To do (1)');
  await expect(f.window.locator('.side .todo-row')).toContainText(STORAGE);
});

test('ticking the sidebar checkbox strikes the row through and sets the icon back to the plus', async () => {
  const td = msg(STORAGE).locator('.tdbtn');
  await td.click();
  const row = f.window.locator('.side .todo-row', { hasText: STORAGE });
  await row.getByRole('checkbox', { name: `Mark done: ${STORAGE}` }).check();
  await expect(row).toHaveClass(/\bdone\b/);
  await expect(row.locator('.snip')).toHaveCSS('text-decoration-line', 'line-through');
  await expect(td).toHaveAttribute('aria-pressed', 'false');
  await expect(f.window.locator('.side .grp', { hasText: 'To do' })).toHaveText('To do (0)');
});

test('Save answer appears above an app reply to an ask, and the Saved answers view finds it by searching port', async () => {
  const reply = msg('1025 is right');
  await expect(f.window.locator('.msgs').getByRole('button', { name: 'Save answer' })).toHaveCount(1);
  await reply.getByRole('button', { name: 'Save answer' }).click();
  await expect(reply.locator('.tag.done')).toHaveText('Saved');
  await expect(f.window.locator('.side [data-saved]')).toHaveText('1 saved answer');
  await f.window.locator('.side [data-saved]').click();
  await f.window.getByRole('searchbox', { name: 'Search saved answers' }).fill('port');
  const found = f.window.locator('.sv', { hasText: 'Which SMTP port should Mailpit use locally, 1025 or 2525?' });
  await expect(found).toBeVisible();
  await expect(found.locator('.a')).toHaveText('1025 is right');
  await expect(found.locator('.src')).toContainText('claymore-b8');
  await f.window.getByRole('searchbox', { name: 'Search saved answers' }).fill('nothing like it');
  await expect(f.window.locator('.sv-empty')).toHaveText('No saved answers match.');
});
