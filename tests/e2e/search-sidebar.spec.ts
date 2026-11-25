// The sidebar search field (search spec 5.1), docked at the bottom of the sidebar. On FakeCore with
// tests/fixtures/search-core.json: "migration" is in api-7a and docs-91 (This Mac), eval-12 (build-box) and old-3d
// (removed). MOCK: FakeCore stands in for the real Core (see ./app.ts).
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { launchFake, openAgent, patchSnapshot, fakeCalls, type FakeApp } from './app.js';
import type { Session, Snapshot } from '../../src/shared/types';

const SEARCH_CORE = path.resolve(import.meta.dirname, '../fixtures/search-core.json');

let app: FakeApp | undefined;
test.afterEach(async () => {
  if (app) await app.close();
  app = undefined;
});
async function launch(env: Record<string, string> = {}): Promise<Page> {
  app = await launchFake(SEARCH_CORE, [], env);
  await app.window.locator('#side-list .grp').first().waitFor();
  return app.window;
}
/** A short window, so the sidebar's list scrolls. */
const shorten = () => app!.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(900, 360));

const fieldOf = (w: Page) => w.locator('.side-search').getByRole('combobox', { name: 'Search all sessions in the sidebar' });
const listOf = (w: Page) => w.locator('#side-list');
const selectedOf = (w: Page) => listOf(w).locator('[role="option"][aria-selected="true"]');
const pillOf = (w: Page) => w.locator('.main .findbar .pill');
const mainName = (w: Page) => w.locator('.main .head .name').first();
const sideTop = (w: Page) => listOf(w).evaluate((el) => el.scrollTop);
const snapOf = (w: Page) => w.evaluate(() => (window as unknown as { inbox: { getSnapshot(): Promise<Snapshot> } }).inbox.getSnapshot());
/** Each section header, as `key:expanded`. */
const sections = (w: Page) => listOf(w).locator('.grp').evaluateAll((els) => els.map((e) => `${(e as HTMLElement).dataset.sec}:${e.getAttribute('aria-expanded')}`));

/** Types q into the sidebar field and waits for the best match's preview. */
async function typeSearch(w: Page, q: string): Promise<void> {
  await fieldOf(w).focus();
  await w.keyboard.type(q);
  await expect(listOf(w).locator('.rrow').first()).toBeVisible();
  await expect(pillOf(w)).toHaveText('Preview · Enter to open');
}

test('the field is docked at the bottom of the sidebar, plain, and stays in view as the list scrolls', async () => {
  const w = await launch();
  await shorten();
  await expect(w.locator('#side > #side-list + .side-search.srch')).toHaveCount(1);
  await expect(fieldOf(w)).toHaveAttribute('placeholder', 'Search all sessions');
  await expect(w.locator('.side-search .sc')).toHaveCount(0); // no ⇧⌘F hint (lead ruling)
  const gap = () => w.evaluate(() => Math.round(document.getElementById('side')!.getBoundingClientRect().bottom - document.querySelector('.side-search')!.getBoundingClientRect().bottom));
  await expect.poll(gap).toBe(0);
  expect(await listOf(w).evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await listOf(w).evaluate((el) => { el.scrollTop = el.scrollHeight; });
  expect(await sideTop(w)).toBeGreaterThan(0);
  await expect.poll(gap).toBe(0);
  // The list's last row ends above the field, not under it
  const [last, top] = await w.evaluate(() => [document.querySelector('#side-list > :last-child')!.getBoundingClientRect().bottom, document.querySelector('.side-search')!.getBoundingClientRect().top]);
  expect(last).toBeLessThanOrEqual(top + 1);
  // Focus (Tab, say) never moves the list
  const at = await sideTop(w);
  await fieldOf(w).focus();
  expect(await sideTop(w)).toBe(at);
});

test('focused and empty, the field shows the "Recent:" line; a recent search runs again', async () => {
  const w = await launch();
  await w.evaluate(() => localStorage.setItem('switchboard.recentSearches', JSON.stringify(['flaky test', 'rate limit'])));
  const line = w.locator('.side-search .recentline');
  await expect(line).toBeHidden();
  await fieldOf(w).focus();
  await expect(line).toBeVisible();
  await expect(line).toContainText('Recent:');
  await expect(line.locator('button')).toHaveText(['flaky test', 'rate limit']);
  await line.getByRole('button', { name: 'flaky test' }).click();
  await expect(fieldOf(w)).toHaveValue('flaky test');
  await expect(fieldOf(w)).toBeFocused();
  await expect.poll(() => listOf(w).locator('.rhead .name').allTextContents()).toEqual(['eval-12']);
  await expect(line).toBeHidden();
});

test('typing shows compact results anchored above the field, best first, and previews the best match', async () => {
  const w = await launch();
  await typeSearch(w, 'migration');
  await expect(listOf(w).locator('.grp')).toHaveCount(0); // the sections give way to the results
  await expect(listOf(w)).toHaveAttribute('role', 'listbox');
  await expect(fieldOf(w)).toBeFocused();
  const first = listOf(w).locator('[role="option"]').first();
  await expect(first).toHaveAttribute('aria-selected', 'true');
  const name = (await listOf(w).locator('.rhead .name').first().textContent())!;
  await expect(mainName(w)).toHaveText(name);
  await expect(w.locator(`#msg-${await first.getAttribute('data-hit')}`)).toHaveClass(/\bhit-cur\b/);
  // Anchored to the field: the results end where it starts
  const [bottom, top] = await w.evaluate(() => [document.getElementById('side-list')!.getBoundingClientRect().bottom, document.querySelector('.side-search')!.getBoundingClientRect().top]);
  expect(Math.abs(bottom - top)).toBeLessThan(2);
  // Two hits per session at most
  for (const n of await listOf(w).locator('.rhead').count().then((c) => Array.from({ length: c }, (_, i) => i))) {
    expect(await listOf(w).locator('.rhead').nth(n).evaluate((h) => {
      let k = 0;
      for (let e = h.nextElementSibling; e && !e.classList.contains('rhead'); e = e.nextElementSibling) if (e.classList.contains('rrow')) k++;
      return k;
    })).toBeLessThanOrEqual(2);
  }
});

test('filters are shared: one set in the sidebar reads "Filters · on" and carries to the overlay', async () => {
  const w = await launch();
  await typeSearch(w, 'migration');
  await expect(mainName(w)).toHaveText('eval-12'); // the best match, on build-box
  const tog = w.locator('.side-search .ftoggle');
  await expect(tog).toHaveText('Filters');
  await tog.click();
  await expect(tog).toHaveAttribute('aria-pressed', 'true');
  await w.locator('.side-search select[data-filter="machine"]').selectOption('local');
  await expect(tog).toHaveText('Filters · on');
  await expect.poll(async () => (await listOf(w).locator('.rhead .name').allTextContents()).sort()).toEqual(['api-7a', 'docs-91']);
  // The preview follows: eval-12 no longer matches, so the main pane previews the new best match
  const best = (await listOf(w).locator('.rhead .name').first().textContent())!;
  await expect(mainName(w)).toHaveText(best);
  await expect(pillOf(w)).toBeVisible();
  await expect(w.locator(`#msg-${await selectedOf(w).getAttribute('data-hit')}`)).toHaveClass(/\bhit-cur\b/);
  await w.locator('.main .head').click();
  await w.keyboard.press('Shift+Meta+f');
  const overlay = w.locator('[role="dialog"][aria-label="Search all sessions"]');
  await expect(overlay.locator('select[data-filter="machine"]')).toHaveValue('local');
  await expect(overlay.locator('input[type="text"]')).toHaveValue('migration');
});

test('a Snapshot while typing redraws the results only: the field keeps its text, caret and focus', async () => {
  const w = await launch();
  await fieldOf(w).focus();
  await w.keyboard.type('migr');
  await expect.poll(() => listOf(w).locator('.rhead .name').allTextContents()).toContain('api-7a');
  await fieldOf(w).evaluate((el: HTMLInputElement) => el.setSelectionRange(2, 2));

  const snap = JSON.parse(fs.readFileSync(SEARCH_CORE, 'utf8')) as { sessions: Session[] };
  await patchSnapshot(app!.app, { sessions: snap.sessions.map((s) => (s.id === 'api-7a' ? { ...s, name: 'api-7a-renamed' } : s)) });
  await expect.poll(() => listOf(w).locator('.rhead .name').allTextContents()).toContain('api-7a-renamed');

  await expect(fieldOf(w)).toBeFocused();
  await expect(fieldOf(w)).toHaveValue('migr');
  expect(await fieldOf(w).evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([2, 2]);
  await w.keyboard.type('X');
  await expect(fieldOf(w)).toHaveValue('miXgr');
});

test('↑ ↓ preview without marking anything seen (R1); Enter opens the session and focuses its thread', async () => {
  const w = await launch();
  // eval-12 has one unread reply: seen before its agent message
  const base = JSON.parse(fs.readFileSync(SEARCH_CORE, 'utf8')) as { sessions: Session[] };
  await patchSnapshot(app!.app, { sessions: base.sessions.map((s) => (s.id === 'eval-12' ? { ...s, seenAt: 1700040150000 } : s)) });
  const badge = listOf(w).locator('.item', { hasText: 'eval-12' }).locator('.unread');
  await expect(badge).toHaveText('1');
  const seen = async () => Object.fromEntries((await snapOf(w)).sessions.map((s) => [s.id, s.seenAt ?? null]));
  const before = await seen();
  const viewing = async () => (await fakeCalls(w)).filter((c) => c.method === 'setViewing').map((c) => c.args[0]);

  await typeSearch(w, 'migration');
  const visited = new Set<string>();
  const n = await listOf(w).locator('[role="option"]').count();
  for (let i = 0; i < n; i++) {
    const key = await selectedOf(w).getAttribute('data-hit');
    if (key) {
      await expect(w.locator(`#msg-${key}`)).toHaveClass(/\bhit-cur\b/);
      await expect(pillOf(w)).toBeVisible();
      visited.add((await mainName(w).textContent())!);
    }
    await expect(fieldOf(w)).toBeFocused();
    await w.keyboard.press('ArrowDown');
  }
  expect([...visited].sort()).toEqual(['api-7a', 'docs-91', 'eval-12']);
  expect((await viewing()).filter((id) => visited.has(id as string))).toEqual([]);
  expect(await seen()).toEqual(before);

  // Esc: the sidebar is back, and eval-12 still has its unread reply
  await w.keyboard.press('Escape');
  await expect(badge).toHaveText('1');
  expect(await seen()).toEqual(before);

  // Enter on a match opens it: focus moves into the thread, and Core hears it's on screen
  await typeSearch(w, 'migration');
  const name = (await mainName(w).textContent())!;
  await w.keyboard.press('Enter');
  await expect(w.locator('.main .msgs')).toBeFocused();
  await expect(pillOf(w)).toHaveCount(0);
  await expect.poll(viewing).toContain(name);
  await expect.poll(async () => (await seen())[name]).not.toBe(before[name]);
});

test('Esc brings the sidebar back exactly: collapsed sections, scroll and selection; a second Esc leaves the field', async () => {
  const w = await launch();
  await shorten();
  await openAgent(w, 'docs-91');
  await listOf(w).locator('.grp[data-sec="machine:build-box"]').click();
  const shape = await sections(w);
  expect(shape).toContain('trash:false'); // the Trash starts collapsed
  expect(shape).toContain('machine:build-box:false');
  await listOf(w).evaluate((el) => { el.scrollTop = Math.min(37, el.scrollHeight - el.clientHeight); });
  const top = await sideTop(w);
  expect(top).toBeGreaterThan(0);

  await typeSearch(w, 'migration');
  await w.keyboard.press('ArrowDown');
  await w.keyboard.press('Escape');

  await expect(fieldOf(w)).toHaveValue('');
  await expect(fieldOf(w)).toBeFocused();
  await expect.poll(() => sections(w)).toEqual(shape);
  expect(await sideTop(w)).toBe(top);
  await expect(listOf(w).locator('.item.sel')).toContainText('docs-91');
  await expect(mainName(w)).toHaveText('docs-91');
  await expect(w.locator('.main .findbar')).toHaveCount(0);

  await w.keyboard.press('Escape');
  await expect(fieldOf(w)).not.toBeFocused();
});

test('emptying the field, or Clear in the find bar, brings the sections back too', async () => {
  const w = await launch();
  await expect(w.locator('.main .hpane')).toBeVisible();
  await typeSearch(w, 'migration');
  await w.keyboard.press('Meta+a');
  await w.keyboard.press('Backspace');
  await expect(listOf(w).locator('.grp').first()).toBeVisible();
  await expect(listOf(w)).not.toHaveAttribute('role', 'listbox');
  await expect(w.locator('.main .hpane')).toBeVisible(); // the preview is gone, and the home pane is back

  await typeSearch(w, 'migration');
  await w.locator('.main .findbar').getByRole('button', { name: 'Clear' }).click();
  await expect(listOf(w).locator('.grp').first()).toBeVisible();
  await expect(fieldOf(w)).toHaveValue('');
  await expect(w.locator('.main .hpane')).toBeVisible();
});

test('with ⌘B the field hides with the sidebar, and ⇧⌘F still opens the overlay', async () => {
  const w = await launch();
  await expect(fieldOf(w)).toBeVisible();
  await w.keyboard.press('Meta+b');
  await expect(w.locator('#side')).toHaveAttribute('inert', '');
  const input = w.locator('.side-search input'); // inert, it has no role to find it by
  await expect(input).toBeHidden();
  expect(await input.evaluate((el) => { el.focus(); return document.activeElement === el; })).toBe(false);
  await w.keyboard.press('Shift+Meta+f');
  await expect(w.locator('[role="dialog"][aria-label="Search all sessions"]')).toBeVisible();
});

test('without the search.open command (search not switched on), there is no field (R4)', async () => {
  const w = await launch({ SWITCHBOARD_SEARCH: '0' });
  type Api = { listCommands(): Promise<{ id: string }[]> };
  const ids = await w.evaluate(async () => (await (window as unknown as { inbox: Api }).inbox.listCommands()).map((c) => c.id));
  expect(ids).not.toContain('search.open');
  await expect(listOf(w).locator('.grp').first()).toBeVisible();
  await expect(w.locator('.side-search')).toHaveCount(0);
});

test('with the Search view showing, a search typed in the sidebar is the sidebar\'s own: previews never stop it', async () => {
  const w = await launch();
  await w.keyboard.press('Meta+Shift+P');
  const pal = w.locator('[role="dialog"][aria-label="Command palette"]');
  await pal.locator('input').fill('>Open Search View');
  await expect(pal.locator('[role="option"][aria-selected="true"]')).toContainText('Open Search View');
  await w.keyboard.press('Enter');
  await expect(w.locator('.main .sview')).toBeVisible();

  await typeSearch(w, 'migration');
  const calls = await fakeCalls(w);
  const id = calls.filter((c) => c.method === 'search').at(-1)!.args[0] as number;
  await w.keyboard.press('ArrowDown');
  await expect(pillOf(w)).toBeVisible();
  // Calls reach FakeCore in order, so a cancel sent by a preview is in this log
  expect((await fakeCalls(w)).filter((c) => c.method === 'cancelSearch').map((c) => c.args[0])).not.toContain(id);
  await expect(listOf(w).locator('.rrow').first()).toBeVisible();
});
