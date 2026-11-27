// The home pane against the approved mockup (docs/designs/home-feed.html): the details a side-by-side check found
// different. MOCK: FakeCore stands in for Core (see ./app.ts).
import { test, expect, type Page } from '@playwright/test';
import { patchSnapshot, type FakeApp } from './app';
import { launchHome } from './home-fixture';
import type { Ask } from '../../src/shared/types';

let f: FakeApp;
test.afterEach(async () => f?.close());

async function open(key = 'Meta+1'): Promise<Page> {
  f = await launchHome();
  const w = f.window;
  await expect(w.locator('.hpane .hhead')).toBeVisible();
  await w.keyboard.press(key);
  await expect(w.locator('.feed .fc.t, .fcard').first()).toBeVisible();
  return w;
}

/** The fixture's failure, with the last step core adds after the error (detector.ts). */
async function withLastStep(w: Page): Promise<void> {
  const asks = await w.evaluate(() => (window as unknown as { inbox: { getSnapshot(): Promise<{ asks: Ask[] }> } }).inbox.getSnapshot().then((s) => s.asks));
  await patchSnapshot(f.app, { asks: asks.map((a) => (a.id === 'k-ingest' ? { ...a, context: `${a.context}\n\nLast step: Ran 3 commands` } : a)) });
}

test('the header lines up with the feed, at 22px', async () => {
  const w = await open();
  await expect(w.locator('.hpane .hhead')).toHaveCSS('padding-left', '22px');
});

test('a failure card is red, with how long ago it stopped, the error and the last step', async () => {
  const w = await open();
  await withLastStep(w);
  const card = w.locator('.fc[data-card="k-ingest"]');
  await expect(card).toHaveClass(/\bl\b/);
  await expect(card.locator('.who .end .tm')).toHaveText(/^\d+m ago$/);
  await expect(card.locator('.who .clock')).toHaveCount(0);
  await expect(card.locator('.err')).toHaveText('API Error: 529 Overloaded');
  await expect(card.locator('.ctx')).toHaveText('Last step: Ran 3 commands');
});

test('feed times are relative today and "yesterday HH:MM" before midnight', async () => {
  const w = await open();
  // An update card shows its time and age (ask-for-status spec 5.5); turn cards stay relative.
  await expect(w.locator('.fc.t', { hasText: 'export stands' }).locator('.who .tm')).toHaveText(/^\d\d:\d\d · (just now|\d+ min old|\d+h old)$/);
  await expect(w.locator('section[aria-label="Yesterday"] .tm').first()).toHaveText(/^yesterday \d\d:\d\d$/);
});

test('a review card shows its file in mono after the context', async () => {
  const w = await open();
  await expect(w.locator('.fc[data-card="k-docs"] .ctx .mono')).toHaveText('~/Projects/demo/docs/.lavish/outline.html');
});

test('the sidebar says "failed" for a failed turn, not a clock', async () => {
  const w = await open();
  await expect(w.locator('.side .tag.fail')).toHaveCount(2); // Waiting on you, and the agent's row under This Mac
  await expect(w.locator('.side .tag.fail').first()).toHaveText('failed');
});

test('Overview: the oldest two waiting, the newest finished first, and a teal Show everything', async () => {
  const w = await open('Meta+2');
  await expect(w.locator('[data-tile="waiting"] .ls li b')).toHaveText(['api-7a', 'gpu-box']);
  await expect(w.locator('[data-tile="finished"] .ls li b').first()).toHaveText('docs-91');
  await w.locator('[data-tile="running"]').click();
  await expect(w.locator('.filt .lnk.t')).toHaveText('Show everything');
});

test('Focus: the sign-in card shows the command, and a failure leads with its error', async () => {
  const w = await open('Meta+3');
  const card = w.locator('.fcard[data-card="k-gpu"]');
  await expect(card.locator('.cm .meta')).toHaveText('Signing in runs');
  await expect(card.locator('.scr')).toHaveText('aws sso login --profile dev');
  await expect(card.locator('.cm.cq')).toHaveCount(0);

  await withLastStep(w);
  await w.locator('.qc[data-ask="k-ingest"]').click();
  const fail = w.locator('.fcard[data-card="k-ingest"]');
  await expect(fail.locator('.cm.cq .bad')).toHaveText('API Error: 529 Overloaded');
  await expect(fail.locator('.cm .txt.ctx')).toHaveText('Last step: Ran 3 commands');
});

test('All clear: a running row is the icon, then the name', async () => {
  const w = await open('Meta+3');
  await patchSnapshot(f.app, { asks: [] });
  const row = w.locator('.box', { hasText: 'Running now' }).locator('.fr').first();
  await expect(row.locator(':scope > :nth-child(2)')).toHaveClass(/where/);
  await expect(row.locator(':scope > :nth-child(3)')).toHaveText('api-7a');
});

// The first user's changes on top of the mockup (2026-11-23): icon buttons, shorter sort labels, the app's tooltip.
const tipBox = (w: Page) => w.locator('.tipbox');

test('Mark all as seen is an icon button: label, tooltip, hover tint, then "Marked"', async () => {
  const w = await open();
  const b = w.locator('.hhead [data-h="allseen"]');
  await expect(b).toHaveAttribute('aria-label', 'Mark all as seen');
  await expect(b).toHaveText('');
  await expect(b.locator('svg')).toHaveCount(1);
  const idle = await b.evaluate((e) => getComputedStyle(e).backgroundColor);
  await b.hover();
  await expect(tipBox(w)).toBeVisible();
  await expect(tipBox(w)).toHaveText('Mark all as seen');
  expect(await b.evaluate((e) => getComputedStyle(e).backgroundColor)).not.toBe(idle); // the teal tint
  await b.click();
  await expect(w.locator('.hhead .ibtn.seen.on')).toHaveAttribute('data-tip', 'Marked');
  await expect(tipBox(w)).toHaveText('Marked');
  await expect(w.locator('.hhead .sum')).toContainText('nothing new since');
  await expect(w.locator('.hhead .ibtn.seen.on')).toHaveCount(0, { timeout: 4000 }); // back after a moment
  await expect(w.locator('.hhead .ibtn.seen')).toHaveAttribute('data-tip', 'Mark all as seen');
});

test('the sort toggle reads "by Oldest" and "by Newest"', async () => {
  const w = await open();
  const seg = w.locator('.sortseg');
  await expect(seg).toHaveAttribute('aria-label', 'Sort the feed');
  await expect(seg.locator('button')).toHaveText(['by Oldest', 'by Newest']);
  await expect(seg.getByRole('button', { name: 'by Oldest', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(seg.locator('button').first()).toHaveAttribute('title', /^by Oldest: /);
  await expect(seg.locator('button').last()).toHaveAttribute('title', /^by Newest: /);
});

test('the summary line shows its full text in a tooltip only when it is cut off, on hover and on focus', async () => {
  const w = await open();
  const sum = w.locator('.hhead .sum');
  await expect(sum).toHaveAttribute('tabindex', '0');
  await sum.hover();
  await expect(tipBox(w)).toBeHidden(); // 1400px wide: nothing is cut off
  await f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(900, 700));
  await expect.poll(() => sum.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
  await w.mouse.move(0, 0);
  await sum.hover();
  await expect(tipBox(w)).toBeVisible();
  await expect(tipBox(w)).toHaveText(/^7 waiting on you · 1 over an hour · 2 new since \d\d:\d\d · 4 running · 8 agents on 3 machines$/);
  await w.mouse.move(600, 600);
  await expect(tipBox(w)).toBeHidden();
  await sum.focus();
  await w.keyboard.press('Shift+Tab'); // focus-visible: from the keyboard
  await w.keyboard.press('Tab');
  await expect(sum).toBeFocused();
  await expect(tipBox(w)).toBeVisible();
  for (const colorScheme of ['light', 'dark'] as const) { // ink on the window colour, both ways
    await w.emulateMedia({ colorScheme });
    const [bg, fg] = await tipBox(w).evaluate((e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e).color]);
    expect(bg).not.toBe(fg);
  }

  // Overview's summary does the same.
  await w.keyboard.press('Meta+2');
  await w.locator('.hhead .sum').hover();
  await expect(tipBox(w)).toHaveText(/^7 waiting on you/);
});

test('Overview: each tile filter is an icon with a tooltip, pressed while its filter is on', async () => {
  const w = await open('Meta+2');
  // Running now's filter is the button itself (its tile is a div holding row icons, ask-for-status spec 5.5).
  const go = (k: string) => w.locator(k === 'running' ? '.tiles button.go.fbtn[data-tile="running"]' : `.tiles [data-tile="${k}"] .go.fbtn`);
  await expect(go('running')).toHaveAttribute('data-tip', 'Show only Running now');
  await expect(go('machines')).toHaveAttribute('data-tip', 'Show only Machines');
  await expect(go('finished')).toHaveAttribute('data-tip', /^Show only Finished since \d\d:\d\d$/);
  await expect(go('running').locator('svg')).toHaveCount(1);
  await expect(w.locator('.tiles [data-tile="waiting"] .go')).toHaveText('Open in Focus →'); // kept as words: it goes somewhere

  await go('running').hover();
  await expect(tipBox(w)).toHaveText('Show only Running now');
  await go('running').click();
  await expect(go('running')).toHaveAttribute('aria-pressed', 'true');
  await expect(go('running')).toHaveClass(/\bon\b/);
  await expect(go('running')).toHaveAttribute('data-tip', 'Show everything');
  await expect(tipBox(w)).toHaveText('Show everything');
  await expect(go('machines')).not.toHaveClass(/\bon\b/);
  const on = await go('running').evaluate((e) => getComputedStyle(e).backgroundColor);
  const [onFg, onBg] = await go('running').evaluate((e) => [getComputedStyle(e).color, getComputedStyle(e).backgroundColor]);
  expect(onFg).not.toBe(onBg); // the icon shows on its teal fill
  await w.mouse.move(0, 0);
  expect(await go('running').evaluate((e) => getComputedStyle(e).backgroundColor)).toBe(on); // stays pressed off hover

  await go('running').click();
  await expect(go('running')).not.toHaveClass(/\bon\b/);
  await expect(go('running')).toHaveAttribute('data-tip', 'Show only Running now');

  // From the keyboard: focusing a tile shows its icon's tooltip. Running now's last stop is Ask all running.
  await w.locator('.tiles .tile:has([data-tile="running"]) .foot button').focus();
  await w.keyboard.press('Tab');
  await expect(w.locator('.tiles [data-tile="finished"]')).toBeFocused();
  await expect(tipBox(w)).toHaveText(/^Show only Finished since/);
});
