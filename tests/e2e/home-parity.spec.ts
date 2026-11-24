// The home pane against the approved mockup (docs/designs/home-feed.html): the details a side-by-side check found
// different. MOCK: FakeCore stands in for Core (see ./app.ts).
import { test, expect, type Page } from '@playwright/test';
import { launchFake, patchSnapshot, type FakeApp } from './app';
import { homeFixture } from './home-fixture';
import type { Ask } from '../../src/shared/types';

let f: FakeApp;
test.afterEach(async () => f?.close());

async function open(key = 'Meta+1'): Promise<Page> {
  f = await launchFake(homeFixture());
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
  await expect(w.locator('.fc.t', { hasText: 'export stands' }).locator('.who .tm')).toHaveText(/^(\d+m|\d+h|now)$/);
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
