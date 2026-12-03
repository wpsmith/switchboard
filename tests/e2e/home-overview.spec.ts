// Overview (home feed plan Task 7): the four tiles, their filters, the reset and narrow windows, and Review
// Focus 5 (Running caps its list). MOCK: FakeCore stands in for Core (see ./app.ts).
import { test, expect, type Page } from '@playwright/test';
import { patchSnapshot, type FakeApp } from './app';
import { HOME_NOW, homeFixture, launchHome } from './home-fixture';

let f: FakeApp;
test.afterEach(async () => f?.close());

const hm = (w: Page, ts: number) => w.evaluate((t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }), ts);
const tile = (w: Page, k: string) => w.locator(`.tiles [data-tile="${k}"]`);
/** The Running now tile is a div (it holds the row icons); its filter is the title's Show all button (ask-for-status spec 5.5). */
const runTile = (w: Page) => w.locator('.tiles .tile:has([data-tile="running"])');

async function openOverview(o: Parameters<typeof homeFixture>[0] = {}): Promise<Page> {
  f = await launchHome(o);
  const w = f.window;
  await expect(w.locator('.hpane .hhead')).toBeVisible();
  await w.keyboard.press('Meta+2');
  await expect(w.locator('.hpane .hhead .name')).toHaveText('Overview');
  await expect(w.locator('.feed .fc.t').first()).toBeVisible(); // the feed has loaded
  return w;
}

test('the tile counts', async () => {
  const w = await openOverview();
  const wait = tile(w, 'waiting');
  await expect(wait.locator('.big > span').first()).toHaveText('7');
  await expect(wait.locator('.big small')).toHaveText('oldest');
  await expect(wait.locator('.big .clock.l')).toBeVisible();
  await expect(wait.locator('.wbar .l')).toHaveCount(1);
  await expect(wait.locator('.wbar .w')).toHaveCount(1);
  await expect(wait.locator('.ls li').first()).toHaveText('1 over an hour · 6 under');
  await expect(wait.locator('.ls li')).toHaveCount(3); // the split, then the first 2 asks
  await expect(wait).toHaveAttribute('title', 'Answer them one by one in Focus (⌘3)');

  // Review Focus 5: 4 busy, 3 shown, then "+1 more".
  const run = runTile(w);
  await expect(run.locator('.big > span').first()).toHaveText('4');
  await expect(run.locator('.big small')).toHaveText('agents busy');
  await expect(run.locator('.ls li')).toHaveCount(3);
  await expect(run.locator('.foot .more')).toHaveText('+1 more'); // in the foot, beside Ask all running

  const fin = tile(w, 'finished');
  await expect(fin.locator('.big > span').first()).toHaveText('2'); // the muted old-3d turn isn't counted
  await expect(fin.locator('.big small')).toHaveText('2 updates you asked for');
  await expect(fin.locator('.tl')).toContainText('Finished since');

  const mach = tile(w, 'machines');
  await expect(mach.locator('.big > span').first()).toHaveText('2/3');
  await expect(mach.locator('.ls li', { hasText: 'gpu-box' })).toContainText('Signed out');
});

test('the Waiting tile opens Focus', async () => {
  const w = await openOverview();
  await tile(w, 'waiting').click();
  await expect(w.locator('.views [aria-label="Focus"]')).toHaveAttribute('aria-pressed', 'true');
});

test('the Running filter, then clearing it two ways', async () => {
  const w = await openOverview();
  const all = await w.locator('.feed').innerHTML();
  await tile(w, 'running').click();
  await expect(tile(w, 'running')).toHaveAttribute('aria-pressed', 'true');
  await expect(tile(w, 'running')).toHaveClass(/\bon\b/);
  await expect(tile(w, 'running')).toHaveAttribute('data-tip', 'Show everything');
  await expect(w.locator('.filt')).toHaveText(/Showing Running now/);
  await expect(w.locator('.feed .fc.mini')).toHaveCount(4);
  await expect(w.locator('.feed .fc.mini').first().getByRole('button', { name: 'Open' })).toBeVisible();
  await expect(w.locator('.hhead .sortseg')).toHaveCount(0);

  await tile(w, 'running').click();
  await expect(tile(w, 'running')).toHaveAttribute('aria-pressed', 'false');
  await expect(w.locator('.filt')).toBeEmpty();
  await expect.poll(() => w.locator('.feed').innerHTML()).toBe(all);

  await tile(w, 'running').click();
  await w.locator('.filt').getByRole('button', { name: 'Show everything' }).click();
  await expect(w.locator('.filt')).toBeEmpty();
  await expect.poll(() => w.locator('.feed').innerHTML()).toBe(all);
});

test('the Finished filter lists only the new rows, with the sort toggle', async () => {
  const w = await openOverview();
  await tile(w, 'finished').click();
  await expect(w.locator('.filt')).toContainText('Showing Finished since');
  await expect(w.locator('.feed .fc.t')).toHaveCount(2);
  await expect(w.locator('.feed [data-card]')).toHaveCount(0);
  await expect(w.locator('.feed')).not.toContainText('Cleaned up the old branches.');
  await expect(w.locator('.hhead .sortseg')).toHaveCount(1);
});

test('the Machines filter: the sign-in card, then a row per machine', async () => {
  const w = await openOverview();
  await tile(w, 'machines').click();
  const kids = w.locator('.feed > *');
  await expect(kids.nth(0)).toHaveClass(/fgrp/);
  await expect(kids.nth(1)).toHaveAttribute('data-card', 'k-gpu');
  await expect(w.locator('.feed > .fr')).toHaveCount(3);
  await expect(w.locator('.feed > .fr').nth(2)).toContainText('gpu-box');
  await expect(w.locator('.feed > .fr').nth(2)).toContainText('EC2 over AWS SSM, profile dev · 0 agents');
  // The AWS machine's cloud, in its row and its sign-in card; none by the plain one.
  await expect(w.locator('.feed > .fr').nth(2).getByRole('img', { name: 'AWS · profile dev · eu-west-1' })).toHaveAttribute('title', 'AWS · profile dev · eu-west-1');
  await expect(kids.nth(1).locator('.cloud')).toHaveAttribute('title', 'AWS · profile dev · eu-west-1');
  await expect(w.locator('.feed > .fr', { hasText: 'build-box' }).locator('.cloud')).toHaveCount(0);
  await expect(w.locator('.hhead .sortseg')).toHaveCount(0);
});

test('the filter resets on switching to Home and back', async () => {
  const w = await openOverview();
  await tile(w, 'running').click();
  await expect(w.locator('.filt')).not.toBeEmpty();
  await w.keyboard.press('Meta+1');
  await expect(w.locator('.hpane .hhead .name')).toHaveText('Home');
  await w.keyboard.press('Meta+2');
  await expect(w.locator('.hpane .hhead .name')).toHaveText('Overview');
  await expect(w.locator('.tiles [aria-pressed="true"]')).toHaveCount(0);
  await expect(w.locator('.filt')).toBeEmpty();
});

test('narrow windows: every tile header is one line', async () => {
  const w = await openOverview();
  await f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 800));
  await expect.poll(() => w.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(900);
  const lines = await w.locator('.tile .tl').evaluateAll((els) => els.map((e) => e.scrollHeight <= e.clientHeight + 1));
  expect(lines).toEqual([true, true, true, true]);
});

test('empty: nothing waiting, and nothing new since HH:MM', async () => {
  const now = HOME_NOW;
  const w = await openOverview({ settings: { homeSeenAt: now } });
  await patchSnapshot(f.app, { asks: [] });
  await expect(tile(w, 'waiting').locator('.big > span').first()).toHaveText('0');
  await expect(tile(w, 'waiting').locator('.big small')).toHaveText('nothing waiting');
  await tile(w, 'finished').click();
  await expect(w.locator('.feed .calm')).toContainText(`Nothing new since ${await hm(w, now)}.`);
});

test('light and dark: a pressed tile is teal', async () => {
  const w = await openOverview();
  await tile(w, 'running').click();
  const colours = () => w.evaluate(() => {
    const i = document.createElement('i');
    i.style.color = 'var(--teal)';
    document.body.append(i);
    const teal = getComputedStyle(i).color;
    i.remove();
    return { border: getComputedStyle(document.querySelector('.tile:has([data-tile="running"])')!).borderTopColor, teal };
  });
  for (const colorScheme of ['light', 'dark'] as const) {
    await w.emulateMedia({ colorScheme });
    const c = await colours();
    expect(c.border).toBe(c.teal);
  }
});
