// E2E tests for the ⇧⌘F search overlay (Task 6), on FakeCore with tests/fixtures/search-core.json:
// "migration" is in api-7a and docs-91 (This Mac), eval-12 (build-box) and old-3d (This Mac, removed).
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { launchFake, openAgent, fakeCalls, type FakeApp } from './app.js';

const SEARCH_CORE = path.resolve(import.meta.dirname, '../fixtures/search-core.json');

let app: FakeApp | undefined;

test.beforeEach(async () => {
  app = await launchFake(SEARCH_CORE);
});

test.afterEach(async () => {
  if (app) await app.close();
});

const overlayOf = (w: Page) => w.locator('[role="dialog"][aria-label="Search all sessions"]');

/** Opens api-7a and puts focus in its composer. */
async function focusComposer(w: Page) {
  await openAgent(w, 'api-7a');
  const box = w.getByRole('textbox', { name: 'Message api-7a' });
  await box.focus();
  await expect(box).toBeFocused();
  return box;
}

/** Opens the overlay and types q, waiting for the count line. */
async function search(w: Page, q: string) {
  await w.keyboard.press('Shift+Meta+f');
  const overlay = overlayOf(w);
  await overlay.locator('input[type="text"]').fill(q);
  await expect(overlay.locator('.count')).toBeVisible();
  return overlay;
}

const heads = (overlay: ReturnType<typeof overlayOf>) => overlay.locator('.rhead .name').allTextContents();

test('⇧⌘F while composer has focus opens overlay with focus in field', async () => {
  const w = app!.window;
  await focusComposer(w);
  await w.keyboard.press('Shift+Meta+f');
  const overlay = overlayOf(w);
  await expect(overlay).toBeVisible();
  const field = overlay.locator('input[type="text"]');
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('placeholder', 'Search all sessions');
});

test('typing migratoin shows grouped results and count line', async () => {
  const overlay = await search(app!.window, 'migratoin');
  await expect(overlay.locator('.count')).toHaveText(/^\d+ matches in \d+ sessions?/);
  await expect(overlay.locator('.rhead').first()).toBeVisible();
  // Only typo tolerance can match: the fixture says "migration", never "migratoin"
  await expect(overlay.locator('.rrow .snip').first()).toContainText(/migration/i);
});

test('↓ then Enter opens session', async () => {
  const w = app!.window;
  const overlay = await search(w, 'migration');
  await w.keyboard.press('ArrowDown');
  const selected = overlay.locator('[role="option"][aria-selected="true"]');
  await expect(selected).toHaveAttribute('data-hit', /.+/);
  // The first hit belongs to the first group
  const name = (await overlay.locator('.rhead .name').first().textContent())!;
  await w.keyboard.press('Enter');
  await expect(overlay).not.toBeVisible();
  await expect(w.locator('.main .head .name', { hasText: name }).first()).toBeVisible();
});

test('Esc gives focus back to the composer', async () => {
  const w = app!.window;
  await focusComposer(w);
  await w.evaluate(() => (document.activeElement as HTMLElement).setAttribute('data-e2e-back', '1'));
  await w.keyboard.press('Shift+Meta+f');
  const overlay = overlayOf(w);
  await expect(overlay.locator('input[type="text"]')).toBeFocused();
  await w.keyboard.press('Escape');
  await expect(overlay).not.toBeVisible();
  await expect.poll(() => w.evaluate(() => document.activeElement?.getAttribute('data-e2e-back') ?? null)).toBe('1');
});

test('reopening shows same query and selection', async () => {
  const w = app!.window;
  let overlay = await search(w, 'migration');
  await w.keyboard.press('ArrowDown');
  await w.keyboard.press('ArrowDown');
  const selected = overlay.locator('[role="option"][aria-selected="true"]');
  await expect(selected).toHaveAttribute('data-hit', /.+/);
  const keyBefore = (await selected.getAttribute('data-hit'))!;

  await w.keyboard.press('Escape');
  await expect(overlay).not.toBeVisible();

  await w.keyboard.press('Shift+Meta+f');
  overlay = overlayOf(w);
  await expect(overlay.locator('input[type="text"]')).toHaveValue('migration');
  await expect(overlay.locator('[role="option"][aria-selected="true"]')).toHaveAttribute('data-hit', keyBefore);
});

test('Machine = build-box leaves only build-box sessions in the results', async () => {
  const w = app!.window;
  const overlay = await search(w, 'migration');
  const count = overlay.locator('.count');
  await expect.poll(() => heads(overlay)).toEqual(expect.arrayContaining(['api-7a', 'docs-91', 'eval-12']));
  const countBefore = (await count.textContent())!;
  expect(countBefore).toMatch(/^\d+ matches in 3 sessions/);

  await overlay.locator('select[data-filter="machine"]').selectOption('build-box');

  await expect.poll(() => heads(overlay)).toEqual(['eval-12']);
  await expect(count).toHaveText(/^\d+ matches in 1 session(?!s)/);
  expect(await count.textContent()).not.toBe(countBefore);
  await expect(overlay.locator('.rhead .mlabel')).toHaveText(['build-box']);
});

test('removed sessions: count hint, then Removed tag and Restore with Include removed', async () => {
  const w = app!.window;
  const overlay = await search(w, 'migration');
  // Off: old-3d (trashed in the fixture) is not a group, only counted
  await expect(overlay.locator('.count')).toContainText(/ · \+\d+ in removed sessions/);
  await expect.poll(() => heads(overlay)).not.toContain('old-3d');

  await overlay.locator('input[data-filter="removed"]').check();

  const group = overlay.locator('.rhead', { has: w.locator('.name', { hasText: 'old-3d' }) });
  await expect(group.locator('.tag.rm')).toHaveText('Removed');
  const restore = group.locator('button[data-restore]');
  await expect(restore).toHaveText('Restore');
  await expect(restore).toHaveAttribute('data-restore', 'old-3d');

  await restore.click();
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'restoreSession').map((c) => c.args[0])).toEqual(['old-3d']);
});

test('dark theme screenshot is readable', async () => {
  const w = app!.window;
  await w.emulateMedia({ colorScheme: 'dark' }); // styles.css follows prefers-color-scheme
  const overlay = await search(w, 'migration');
  await expect.poll(() => heads(overlay)).toEqual(expect.arrayContaining(['api-7a', 'docs-91', 'eval-12']));
  await expect(overlay).toHaveScreenshot('search-overlay-dark.png', { threshold: 0.2 });
});
