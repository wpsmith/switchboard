// E2E tests for the ⇧⌘F search overlay (Task 6), on FakeCore with tests/fixtures/search-core.json:
// "migration" is in api-7a and docs-91 (This Mac), eval-12 (build-box) and old-3d (This Mac, removed).
import path from 'node:path';
import { test, expect as baseExpect, type Page } from '@playwright/test';
import { launchFake, openAgent, openSettings, fakeCalls, type FakeApp } from './app.js';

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
  await expect(overlay.locator('.mchip.busy')).toHaveCount(0); // the transcripts are in: no redraw swaps the rows under a test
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
  // The sidebar's own icon (spec 5.5), not a CSS disc
  await expect(overlay.locator('.rhead .where.remote svg')).toHaveCount(1);
  await expect(overlay.locator('.rhead .where.remote')).toHaveAttribute('aria-label', 'Remote agent on build-box');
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
  // The search runs again: old-3d is an ordinary session now, so its tag and Restore button go
  await expect(group).toBeVisible();
  await expect(group.locator('.tag.rm')).toHaveCount(0);
  await expect(group.locator('button[data-restore]')).toHaveCount(0);
});

test('Tab reaches Include removed, Space applies it with focus kept there, Esc from it closes back to the composer', async () => {
  const w = app!.window;
  await focusComposer(w);
  await w.evaluate(() => (document.activeElement as HTMLElement).setAttribute('data-e2e-back', '1'));
  const overlay = await search(w, 'migration');
  await expect.poll(() => heads(overlay)).not.toContain('old-3d');

  const removed = overlay.locator('input[data-filter="removed"]');
  for (let i = 0; i < 12 && !(await removed.evaluate((el) => el === document.activeElement)); i++) await w.keyboard.press('Tab');
  await expect(removed).toBeFocused();
  await w.keyboard.press('Space');
  await expect.poll(() => heads(overlay)).toContain('old-3d');
  await expect(removed).toBeChecked();
  await expect(removed).toBeFocused();

  await w.keyboard.press('Escape');
  await expect(overlay).not.toBeVisible();
  await expect.poll(() => w.evaluate(() => document.activeElement?.getAttribute('data-e2e-back') ?? null)).toBe('1');
});

test('Tab and Shift+Tab stay inside the dialog', async () => {
  const w = app!.window;
  const overlay = await search(w, 'migration');
  const inDialog = () => w.evaluate(() => !!document.activeElement?.closest('[role="dialog"][aria-label="Search all sessions"]'));
  await w.keyboard.press('Shift+Tab');
  expect(await inDialog()).toBe(true);
  for (let i = 0; i < 30; i++) {
    await w.keyboard.press('Tab');
    expect(await inDialog()).toBe(true);
  }
  await expect(overlay).toBeVisible();
});

test('↓ onto "N more", Enter expands the group and selects its first new hit', async () => {
  const w = app!.window;
  const overlay = await search(w, 'kafka');
  await expect.poll(() => heads(overlay)).toEqual(['ingest-4c']);
  const more = overlay.locator('button.more');
  await expect(more).toHaveText('1 more in ingest-4c');
  const field = overlay.locator('input[type="text"]');
  for (let i = 0; i < 4; i++) await w.keyboard.press('ArrowDown');
  await expect(more).toHaveAttribute('aria-selected', 'true');
  await expect(field).toHaveAttribute('aria-activedescendant', (await more.getAttribute('id'))!);

  await w.keyboard.press('Enter');
  await expect(more).toHaveCount(0);
  await expect(overlay.locator('.rrow[data-hit]')).toHaveCount(4);
  const selected = overlay.locator('[role="option"][aria-selected="true"]');
  await expect(selected).toHaveAttribute('data-hit', (await overlay.locator('.rrow[data-hit]').nth(3).getAttribute('data-hit'))!);
  await w.keyboard.press('ArrowDown'); // from the last hit, round to See all
  await expect(overlay.locator('.rrow.seeall')).toHaveAttribute('aria-selected', 'true');
});

test('a mousedown opens the filter selects; one on a result keeps the field focused; one on the scrim closes', async () => {
  const w = app!.window;
  const overlay = await search(w, 'migration');
  const prevented = (sel: string) => overlay.locator(sel).first().evaluate((el) => {
    const e = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(await prevented('select[data-filter="machine"]')).toBe(false);
  expect(await prevented('select[data-filter="since"]')).toBe(false);
  expect(await prevented('.rrow[data-hit]')).toBe(true);
  await w.locator('.pal-wrap.srch').click({ position: { x: 5, y: 300 } });
  await expect(overlay).not.toBeVisible();
});

test('the overlay\'s styles stay in the overlay: ⌘P and the sidebar look as they do on main', async () => {
  const w = app!.window;
  // The sidebar's local/remote icon: main's .where is a 13 px icon, no disc
  const where = w.locator('.side .where').first();
  await expect(where).toBeVisible();
  const icon = () => where.evaluate((el) => {
    const c = getComputedStyle(el), r = el.getBoundingClientRect();
    return { w: Math.round(r.width), bg: c.backgroundColor, radius: c.borderRadius, display: c.display };
  });
  const before = await icon();
  expect(before).toEqual({ w: 13, bg: 'rgba(0, 0, 0, 0)', radius: '0px', display: 'flex' }); // an inline-flex in the flex row computes to flex

  // ⌘P: main's .pal is min(560px, 100% - 32px) wide, over no scrim
  const pal = async () => {
    await w.keyboard.press('Meta+P');
    const box = w.locator('.pal[aria-label="Command palette"]');
    await expect(box).toBeVisible();
    const m = await box.evaluate((el) => ({ w: el.getBoundingClientRect().width, parent: el.parentElement!.getBoundingClientRect().width, bg: getComputedStyle(el.parentElement!).backgroundColor }));
    await w.keyboard.press('Escape');
    await expect(box).toHaveCount(0);
    return m;
  };
  const p = await pal();
  expect(Math.round(p.w)).toBe(Math.round(Math.min(560, p.parent - 32)));
  expect(p.bg).toBe('rgba(0, 0, 0, 0)');

  // The same after the overlay has been open
  await search(w, 'migration');
  await w.keyboard.press('Escape');
  expect(await icon()).toEqual(before);
  expect(await pal()).toEqual(p);
});

test('a group head shows the session\'s folder, home-relative as the thread head shows it', async () => {
  const overlay = await search(app!.window, 'migration');
  await expect(overlay.locator('.rhead', { hasText: 'api-7a' }).locator('.dir')).toHaveText('~/Projects/demo/api');
});

test('while the first results are on their way, no "No matches" line shows', async () => {
  const w = app!.window;
  await w.keyboard.press('Shift+Meta+f');
  const overlay = overlayOf(w);
  // Typed and read in one step: what the list shows before the debounce and the IPC have run
  const html = await overlay.locator('input[type="text"]').evaluate((el) => {
    (el as HTMLInputElement).value = 'migration';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return el.closest('.pal')!.querySelector('.pal-list')!.innerHTML;
  });
  expect(html).not.toContain('No matches');
  await expect(overlay.locator('.count')).toBeVisible();
});

test('a click on a part that takes no focus (the footer) keeps focus in the dialog, so Esc still closes it', async () => {
  const w = app!.window;
  const box = await focusComposer(w);
  const overlay = await search(w, 'migration');
  await overlay.locator('.pfoot').click();
  await expect(overlay.locator('input[type="text"]')).toBeFocused();
  await w.keyboard.press('Escape');
  await expect(overlay).toHaveCount(0);
  await expect(box).toBeFocused();
});

test('⇧⌘F with the Settings modal open shows the overlay over the modal, focused', async () => {
  const w = app!.window;
  await openSettings(w);
  await w.keyboard.press('Shift+Meta+f');
  const overlay = overlayOf(w);
  await expect(w.locator('dialog.smodal[open] .pal-wrap.srch')).toHaveCount(1);
  await expect(overlay.locator('input[type="text"]')).toBeFocused();
  await w.keyboard.type('migration');
  await expect(overlay.locator('.count')).toBeVisible();
});

test('the footer lists the spec\'s keys only', async () => {
  const w = app!.window;
  await w.keyboard.press('Shift+Meta+f');
  await expect(overlayOf(w).locator('.pfoot > span:not(.sp)')).toHaveText(['↑ ↓ move', '↵ open', 'Tab filters', 'Esc close', 'Messages and transcripts']);
});

test('dark theme screenshot is readable', async () => {
  // Times are local and the locale sets their form: pin both so the baseline is the same on any machine
  await app!.close();
  app = await launchFake(SEARCH_CORE, ['--lang=en-US'], { TZ: 'UTC' });
  const w = app.window;
  await w.emulateMedia({ colorScheme: 'dark' }); // styles.css follows prefers-color-scheme
  const overlay = await search(w, 'migration');
  await expect.poll(() => heads(overlay)).toEqual(expect.arrayContaining(['api-7a', 'docs-91', 'eval-12']));
  await expect(overlay).toHaveScreenshot('search-overlay-dark.png', { threshold: 0.2 });
});
