// Opening a search hit (search spec 5.6): paging back to the match, the marks, the find bar and ⌘G / ⇧⌘G.
// Driven the real way, through the ⇧⌘F overlay, on FakeCore with tests/fixtures/search-core.json: old-3d (removed)
// has 1,200 items with "migration" at items 40 and 800 (ids old-3d-msg-40 and old-3d-msg-800).
// MOCK: FakeCore stands in for the real Core (see ./app.ts).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect as baseExpect, type Page } from '@playwright/test';
import { launchFake, patchSnapshot, fakeCalls, type FakeApp } from './app.js';

// The fixture's transcripts stream in from a worker: under load results can take longer than the default 5 s
const expect = baseExpect.configure({ timeout: 15_000 });

const SEARCH_CORE = path.resolve(import.meta.dirname, '../fixtures/search-core.json');
const todo = (itemId: string, sessionId: string) => ({ itemId, sessionId, done: false, createdAt: 1700200000000, text: 'a to-do' });

let app: FakeApp | undefined;
test.beforeEach(async () => {
  app = await launchFake(SEARCH_CORE);
});
test.afterEach(async () => {
  if (app) await app.close();
});

const bar = (w: Page) => w.getByRole('search', { name: 'Matches in this session' });

/** ⇧⌘F, "migration", Include removed, then ↓ until old-3d's hit at item 40 is selected, and Enter. */
async function openOld40(w: Page): Promise<void> {
  await w.keyboard.press('Shift+Meta+f');
  const overlay = w.locator('[role="dialog"][aria-label="Search all sessions"]');
  await overlay.locator('input[type="text"]').fill('migration');
  await overlay.locator('input[data-filter="removed"]').check();
  await expect(overlay.locator('.rhead .name', { hasText: 'old-3d' })).toBeVisible();
  await overlay.locator('input[type="text"]').focus();
  const selected = overlay.locator('[role="option"][aria-selected="true"]');
  for (let i = 0; i < 20; i++) {
    await w.keyboard.press('ArrowDown');
    if ((await selected.getAttribute('data-hit')) === 'old-3d-msg-40') break;
  }
  await expect(selected).toHaveAttribute('data-hit', 'old-3d-msg-40');
  await w.keyboard.press('Enter');
  await expect(overlay).not.toBeVisible();
}

test('an old match: the thread pages back to item 40 of 1,200 and stays on it', async () => {
  const w = app!.window;
  await openOld40(w);
  const target = w.locator('#msg-old-3d-msg-40');
  await expect(target).toBeInViewport();
  await expect(target).toHaveClass(/\bhit-cur\b/);
  await expect(bar(w)).toContainText('1 of 2 in old-3d');
  await expect(bar(w)).toContainText('“migration”');
  await expect(bar(w).getByRole('button', { name: 'Previous match' })).toHaveAttribute('title', 'Previous match (⇧⌘G)');
  await expect(bar(w).getByRole('button', { name: 'Next match' })).toHaveAttribute('title', 'Next match (⌘G)');
  await expect(bar(w).getByRole('button', { name: 'Clear' })).toHaveAttribute('title', 'Esc');
  await expect(bar(w)).not.toContainText('← Results'); // only from the Search view
  await expect(bar(w)).not.toContainText('Preview'); // only the sidebar previews
  await expect(w.locator('#msg-old-3d-msg-1')).toBeAttached(); // paged right back to the first item
  await expect(w.getByRole('button', { name: 'Earlier messages' })).toHaveCount(0);
  await expect(target).toBeInViewport();
  // A new Snapshot refetches the newest page; that paint mustn't scroll the match away
  const fetched = async () => (await fakeCalls(w)).filter((c) => c.method === 'getThread' && c.args[0] === 'old-3d' && c.args[1] === undefined).length;
  const before = await fetched();
  await patchSnapshot(app!.app, { todos: [todo('api-7a-msg-2', 'api-7a')] });
  await expect.poll(fetched).toBeGreaterThan(before);
  await expect(w.locator('.side .todo-row')).toHaveCount(1);
  await expect(target).toBeInViewport();
  // Opening (not previewing) tells Core the session is on screen, so it's marked seen
  expect((await fakeCalls(w)).filter((c) => c.method === 'setViewing').map((c) => c.args[0])).toContain('old-3d');
});

test('marks: every hit item is marked, never inside an attribute, and the marks survive a Snapshot redraw', async () => {
  const w = app!.window;
  await openOld40(w);
  const marks40 = w.locator('#msg-old-3d-msg-40 .txt mark.hit'), marks800 = w.locator('#msg-old-3d-msg-800 .txt mark.hit');
  await expect(marks40.first()).toHaveText(/migration/i);
  await expect(marks800.first()).toHaveText(/migration/i);
  await expect(w.locator('.msgs mark.hit', { hasNotText: /migration/i })).toHaveCount(0);
  await expect(w.locator('#msg-old-3d-msg-41 mark.hit')).toHaveCount(0);

  // A to-do on item 800 changes its row, so the thread redraws from a new Snapshot
  await patchSnapshot(app!.app, { todos: [{ itemId: 'old-3d-msg-800', sessionId: 'old-3d', done: false, createdAt: 1700200000000, text: 'migration' }] });
  await expect(w.locator('#msg-old-3d-msg-800 .tdbtn.on')).toBeAttached();
  await expect(marks40.first()).toHaveText(/migration/i);
  await expect(marks800.first()).toHaveText(/migration/i);
  await expect(w.locator('#msg-old-3d-msg-40')).toHaveClass(/\bhit-cur\b/);
});

test('a selection inside the matched message survives an unrelated Snapshot', async () => {
  const w = app!.window;
  await openOld40(w);
  await expect(w.locator('#msg-old-3d-msg-40 .txt mark.hit').first()).toBeAttached();
  await w.evaluate(() => {
    // From the first text node to the last, as a mouse drag across the message selects
    const walk = document.createTreeWalker(document.querySelector('#msg-old-3d-msg-40 .txt')!, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walk.nextNode()) if ((walk.currentNode as Text).data.trim()) texts.push(walk.currentNode as Text);
    const r = document.createRange();
    r.setStart(texts[0], 0);
    r.setEnd(texts.at(-1)!, texts.at(-1)!.data.length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
  });
  const selected = () => w.evaluate(() => getSelection()!.toString().trim());
  expect(await selected()).toBe("Let's work on the database migration script");
  const fetched = async () => (await fakeCalls(w)).filter((c) => c.method === 'getThread' && c.args[0] === 'old-3d' && c.args[1] === undefined).length;
  const before = await fetched();
  await patchSnapshot(app!.app, { todos: [todo('api-7a-msg-2', 'api-7a')] }); // another session's to-do
  await expect(w.locator('.side .todo-row')).toHaveCount(1);
  await expect.poll(fetched).toBeGreaterThan(before);
  await expect.poll(selected).toBe("Let's work on the database migration script");
});

test('steps: ⌘G goes to 2 of 2, ⇧⌘G back; Esc clears the marks and the find bar', async () => {
  const w = app!.window;
  await openOld40(w);
  await expect(bar(w)).toContainText('1 of 2 in old-3d');
  await w.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  await w.keyboard.press('Meta+g');
  await expect(bar(w)).toContainText('2 of 2 in old-3d');
  await expect(w.locator('#msg-old-3d-msg-800')).toHaveClass(/\bhit-cur\b/);
  await expect(w.locator('#msg-old-3d-msg-800')).toBeInViewport();
  await expect(w.locator('#msg-old-3d-msg-40')).not.toHaveClass(/\bhit-cur\b/);

  await w.keyboard.press('Shift+Meta+g');
  await expect(bar(w)).toContainText('1 of 2 in old-3d');
  await expect(w.locator('#msg-old-3d-msg-40')).toHaveClass(/\bhit-cur\b/);
  await expect(w.locator('#msg-old-3d-msg-40')).toBeInViewport();

  await bar(w).getByRole('button', { name: 'Next match' }).click();
  await expect(bar(w)).toContainText('2 of 2 in old-3d');

  await w.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await w.keyboard.press('Escape');
  await expect(bar(w)).toHaveCount(0);
  await expect(w.locator('.msgs mark.hit')).toHaveCount(0);
  await expect(w.locator('.msgs .hit-cur')).toHaveCount(0);
  // With the marks gone, ⌘G does nothing (its `when` is off)
  await w.keyboard.press('Meta+g');
  await expect(w.locator('.msgs mark.hit')).toHaveCount(0);
});

test('going to another session clears the find state', async () => {
  const w = app!.window;
  await openOld40(w);
  await expect(bar(w)).toBeVisible();
  await w.locator('.side .swipe .item', { hasText: 'api-7a' }).first().click();
  await expect(w.locator('.main .head .name', { hasText: 'api-7a' })).toBeVisible();
  await expect(bar(w)).toHaveCount(0);
  await expect(w.locator('.msgs mark.hit')).toHaveCount(0);
});

test('removed: a removed session opens with Removed and Restore in its head', async () => {
  const w = app!.window;
  await openOld40(w);
  const head = w.locator('.main .head');
  await expect(head.locator('.name')).toHaveText('old-3d');
  await expect(head).toContainText('Removed');
  const restore = head.getByRole('button', { name: 'Restore' });
  await expect(restore).toBeVisible();
  await restore.click();
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'restoreSession').map((c) => c.args[0])).toEqual(['old-3d']);
  await expect(head.getByRole('button', { name: 'Restore' })).toHaveCount(0);
  await expect(head).not.toContainText('Removed');
});

test("a target that isn't there doesn't page the next session back", async () => {
  // old-3d listed (not removed) so the sidebar opens it; api-7a has a to-do whose message isn't in its thread
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-open-'));
  const base = JSON.parse(fs.readFileSync(SEARCH_CORE, 'utf8'));
  const sessions = base.sessions.map((s: { id: string }) => (s.id === 'old-3d' ? { ...s, trashedAt: null } : s));
  const file = path.join(dir, 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify({ ...base, sessions, todos: [todo('api-7a-gone', 'api-7a')] }));
  await app!.close();
  app = await launchFake(file);
  try {
    const w = app.window;
    await w.locator('.side .todo-row .item[data-msg="api-7a-gone"]').click();
    await expect(w.locator('.main .head .name')).toHaveText('api-7a');
    await expect(w.locator('#msg-api-7a-msg-1')).toBeAttached();
    await w.locator('.side .swipe .item', { hasText: 'old-3d' }).first().click();
    await expect(w.locator('#msg-old-3d-msg-1200')).toBeAttached();
    // Paging back would disable Earlier messages in the same paint that drew the newest page
    await expect(w.getByRole('button', { name: 'Earlier messages' })).toBeEnabled();
    expect((await fakeCalls(w)).filter((c) => c.method === 'getThread' && c.args[1] !== undefined)).toEqual([]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
