// The Search view (search spec 5.1): the field, the filter bar, the results on the left and the preview on the right.
// On FakeCore with tests/fixtures/search-core.json: "migration" is in api-7a and docs-91 (This Mac), eval-12
// (build-box) and old-3d (removed); "rate" only in api-7a. MOCK: FakeCore stands in for the real Core (see ./app.ts).
import fs from 'node:fs';
import path from 'node:path';
import { test, expect as baseExpect, type Page } from '@playwright/test';
import { launchFake, openAgent, patchSnapshot, fakeCalls, type FakeApp } from './app.js';
import type { Session } from '../../src/shared/types';

// The fixture's transcripts stream in from a worker: under load results can take longer than the default 5 s
const expect = baseExpect.configure({ timeout: 15_000 });

const SEARCH_CORE = path.resolve(import.meta.dirname, '../fixtures/search-core.json');

let app: FakeApp | undefined;
test.beforeEach(async () => {
  app = await launchFake(SEARCH_CORE);
});
test.afterEach(async () => {
  if (app) await app.close();
});

const viewOf = (w: Page) => w.locator('.main').getByRole('region', { name: 'Search', exact: true });
const fieldOf = (w: Page) => viewOf(w).getByRole('combobox', { name: 'Search all sessions' });
const previewOf = (w: Page) => viewOf(w).getByRole('region', { name: 'Preview' });
const overlayOf = (w: Page) => w.locator('[role="dialog"][aria-label="Search all sessions"]');
const selectedOf = (w: Page) => viewOf(w).locator('[role="option"][aria-selected="true"]');
const heads = (w: Page) => viewOf(w).locator('.rhead .name').allTextContents();
const PLACEHOLDER = 'The match you select shows here with the messages around it.';

/** ⌘⇧P, "Open Search View", Enter. */
async function openViewFromPalette(w: Page): Promise<void> {
  await w.keyboard.press('Meta+Shift+P');
  const pal = w.locator('[role="dialog"][aria-label="Command palette"]');
  await pal.locator('input').fill('>Open Search View');
  await expect(pal.locator('[role="option"][aria-selected="true"]')).toContainText('Open Search View');
  await w.keyboard.press('Enter');
  await expect(viewOf(w)).toBeVisible();
}

/** Opens the view from ⌘⇧P and types q into its field, waiting for the results. */
async function searchInView(w: Page, q: string): Promise<void> {
  await openViewFromPalette(w);
  await fieldOf(w).fill(q);
  await expect(viewOf(w).locator('.count')).toBeVisible();
}

test('from the overlay, Enter on the term opens the view with the query and filters carried', async () => {
  const w = app!.window;
  await w.keyboard.press('Shift+Meta+f');
  const overlay = overlayOf(w);
  await overlay.locator('input[type="text"]').fill('migration');
  await overlay.locator('select[data-filter="machine"]').selectOption('build-box');
  await expect.poll(() => overlay.locator('.rhead .name').allTextContents()).toEqual(['eval-12']);
  await overlay.locator('input[type="text"]').focus();
  await w.keyboard.press('Enter');

  await expect(overlay).toHaveCount(0);
  await expect(fieldOf(w)).toHaveValue('migration');
  await expect(fieldOf(w)).toBeFocused();
  await expect(viewOf(w).locator('select[data-filter="machine"]')).toHaveValue('build-box');
  await expect.poll(() => heads(w)).toEqual(['eval-12']);
  // No See all row in the view itself, and nothing selected yet
  await expect(viewOf(w).locator('[data-key="see-all"]')).toHaveCount(0);
  await expect(selectedOf(w)).toHaveCount(0);
  await expect(previewOf(w)).toHaveText(PLACEHOLDER);
});

test('↓ updates the preview: the match with the items around it, marked, and "Open <session> ↵"', async () => {
  const w = app!.window;
  await searchInView(w, 'migration');
  await expect(previewOf(w)).toHaveText(PLACEHOLDER);

  await w.keyboard.press('ArrowDown');
  const first = (await selectedOf(w).getAttribute('data-hit'))!;
  const firstName = (await viewOf(w).locator('.rhead .name').first().textContent())!;
  await expect(previewOf(w).locator('.target')).toHaveAttribute('data-item', first);
  await expect(previewOf(w).locator('.target mark').first()).toHaveText(/migration/i);
  await expect.poll(() => previewOf(w).locator('.m').count()).toBeGreaterThan(1); // the item before or after it, too
  // Again, now the getAround items have replaced the snippet placeholder
  await expect(previewOf(w).locator('.target')).toHaveAttribute('data-item', first);
  await expect(previewOf(w).locator('.target mark').first()).toHaveText(/migration/i);
  await expect(previewOf(w).getByRole('button', { name: `Open ${firstName} ↵` })).toBeVisible();
  await expect(fieldOf(w)).toBeFocused();

  await w.keyboard.press('ArrowDown');
  const second = (await selectedOf(w).getAttribute('data-hit'))!;
  expect(second).not.toBe(first);
  await expect(previewOf(w).locator('.target')).toHaveAttribute('data-item', second);
  // The preview fetched the items around each match
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'getAround').map((c) => c.args[1])).toEqual(expect.arrayContaining([first, second]));
});

test('Enter opens the session, and ← Results restores the list and the selection', async () => {
  const w = app!.window;
  await searchInView(w, 'migration');
  await w.keyboard.press('ArrowDown');
  await w.keyboard.press('ArrowDown');
  const key = (await selectedOf(w).getAttribute('data-hit'))!;
  const name = (await previewOf(w).locator('.ph b').textContent())!;
  await w.keyboard.press('Enter');

  await expect(viewOf(w)).toHaveCount(0);
  await expect(w.locator('.main .head .name', { hasText: name }).first()).toBeVisible();
  await expect(w.locator(`#msg-${key}`)).toHaveClass(/\bhit-cur\b/);
  // The query is kept as a recent search
  await expect.poll(() => w.evaluate(() => localStorage.getItem('switchboard.recentSearches'))).toBe(JSON.stringify(['migration']));
  const bar = w.getByRole('search', { name: 'Matches in this session' });
  await bar.getByRole('button', { name: '← Results' }).click();

  await expect(fieldOf(w)).toHaveValue('migration');
  await expect(fieldOf(w)).toBeFocused();
  await expect(selectedOf(w)).toHaveAttribute('data-hit', key);
  await expect(previewOf(w).locator('.target')).toHaveAttribute('data-item', key);

  // The Open button opens it too
  await previewOf(w).getByRole('button', { name: `Open ${name} ↵` }).click();
  await expect(viewOf(w)).toHaveCount(0);
  await expect(w.locator(`#msg-${key}`)).toHaveClass(/\bhit-cur\b/);
});

test('Close returns to the home pane it came from, keeping the query for ⇧⌘F', async () => {
  const w = app!.window;
  await expect(w.locator('.main .hpane')).toBeVisible();
  await searchInView(w, 'migration');
  await expect(w.locator('.main .hpane')).toHaveCount(0);
  await viewOf(w).getByRole('button', { name: 'Close' }).click();
  await expect(viewOf(w)).toHaveCount(0);
  await expect(w.locator('.main .hpane')).toBeVisible();
  await w.keyboard.press('Shift+Meta+f');
  await expect(overlayOf(w).locator('input[type="text"]')).toHaveValue('migration');
});

test('Esc in the field returns to the session it came from', async () => {
  const w = app!.window;
  await openAgent(w, 'docs-91');
  await searchInView(w, 'migration');
  await fieldOf(w).press('Escape');
  await expect(viewOf(w)).toHaveCount(0);
  await expect(w.locator('.main .head .name', { hasText: 'docs-91' }).first()).toBeVisible();
});

test('search.openView from ⌘⇧P opens it empty, with recent searches', async () => {
  const w = app!.window;
  await w.evaluate(() => localStorage.setItem('switchboard.recentSearches', JSON.stringify(['rate limit', 'flaky test'])));
  await openViewFromPalette(w);
  await expect(fieldOf(w)).toHaveValue('');
  await expect(fieldOf(w)).toBeFocused();
  await expect(fieldOf(w)).toHaveAttribute('placeholder', 'Search all sessions');
  const view = viewOf(w);
  await expect(view.getByRole('heading', { name: 'Recent searches' })).toBeVisible();
  await expect(view.locator('[data-recent]')).toHaveText(['rate limit', 'flaky test']);
  await expect(view).toContainText('Typos are fine: migratoin finds migration.');
  await expect(view).toContainText('Words can be in any order.');
  await expect(previewOf(w)).toHaveText(PLACEHOLDER);
  // A recent search runs again
  await view.locator('[data-recent]', { hasText: 'flaky test' }).click();
  await expect(fieldOf(w)).toHaveValue('flaky test');
  await expect.poll(() => heads(w)).toEqual(['eval-12']);
});

test('% rate m:build-box, then ⌘↵ in ⌘P, shows the view with Machine set to build-box', async () => {
  const w = app!.window;
  await w.keyboard.press('Meta+P');
  const pal = w.locator('[role="dialog"][aria-label="Command palette"]');
  await pal.locator('input').fill('% rate m:build-box');
  await w.keyboard.press('Meta+Enter');
  await expect(pal).toHaveCount(0);
  await expect(fieldOf(w)).toHaveValue('rate');
  await expect(viewOf(w).locator('select[data-filter="machine"]')).toHaveValue('build-box');
  // "rate" is only in api-7a, on This Mac
  await expect(viewOf(w)).toContainText('No matches for “rate”');
  await expect(viewOf(w)).toContainText('Filters are on.');
});

test('⇧⌘F with the view showing focuses its field instead of opening the overlay', async () => {
  const w = app!.window;
  await searchInView(w, 'migration');
  await viewOf(w).locator('select[data-filter="since"]').focus();
  await expect(fieldOf(w)).not.toBeFocused();
  await w.keyboard.press('Shift+Meta+f');
  await expect(fieldOf(w)).toBeFocused();
  await expect(overlayOf(w)).toHaveCount(0);
});

test('a Snapshot while typing redraws the results in place: the field keeps focus, text and caret', async () => {
  const w = app!.window;
  await openViewFromPalette(w);
  await fieldOf(w).pressSequentially('migr');
  await expect.poll(() => heads(w)).toContain('api-7a');
  await fieldOf(w).evaluate((el: HTMLInputElement) => el.setSelectionRange(2, 2));

  const snap = JSON.parse(fs.readFileSync(SEARCH_CORE, 'utf8')) as { sessions: Session[] };
  await patchSnapshot(app!.app, { sessions: snap.sessions.map((s) => (s.id === 'api-7a' ? { ...s, name: 'api-7a-renamed' } : s)) });
  await expect.poll(() => heads(w)).toContain('api-7a-renamed'); // redrawn from the new Snapshot

  await expect(fieldOf(w)).toBeFocused();
  await expect(fieldOf(w)).toHaveValue('migr');
  expect(await fieldOf(w).evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([2, 2]);
  await w.keyboard.type('X');
  await expect(fieldOf(w)).toHaveValue('miXgr');
});

test('⌘↵ in the sidebar field opens the view with the query, and the sidebar is back as it was', async () => {
  const w = app!.window;
  await expect(w.locator('.main .hpane')).toBeVisible();
  const side = w.locator('.side-search').getByRole('combobox');
  await side.focus();
  await w.keyboard.type('migration');
  await expect(w.locator('.main .findbar .pill')).toHaveText('Preview · Enter to open');
  await w.keyboard.press('Meta+Enter');

  await expect(fieldOf(w)).toHaveValue('migration');
  await expect(fieldOf(w)).toBeFocused();
  await expect.poll(() => heads(w)).toEqual(expect.arrayContaining(['api-7a', 'docs-91', 'eval-12']));
  await expect(side).toHaveValue('');
  await expect(w.locator('#side-list .grp').first()).toBeVisible();
  // Close goes back to the home pane, not to the session the sidebar previewed
  await viewOf(w).getByRole('button', { name: 'Close' }).click();
  await expect(w.locator('.main .hpane')).toBeVisible();
});

test('leaving the view by a sidebar click stops its search, as Esc and Close do (spec 5.11)', async () => {
  const w = app!.window;
  await searchInView(w, 'migration');
  const cancels = async () => (await fakeCalls(w)).filter((c) => c.method === 'cancelSearch').map((c) => c.args[0] as number);
  const before = await cancels();
  await w.locator('#side-list .swipe .item', { hasText: 'docs-91' }).first().click();
  await expect(viewOf(w)).toHaveCount(0);
  await expect.poll(async () => (await cancels()).length).toBeGreaterThan(before.length);
  // The search was only stopped: ⇧⌘F still has the query
  await w.keyboard.press('Shift+Meta+f');
  await expect(overlayOf(w).locator('input[type="text"]')).toHaveValue('migration');
});
