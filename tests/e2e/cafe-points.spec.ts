// Points and levels in the Café and Settings → Beta (plan T4.8, spec 5.16, A11). MOCK: FakeCore. No Testcontainers:
// nothing external. Talks are driven the way cafe-talk.spec.ts drives them.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import { launchFake, openSettings, fakeCalls, patchSnapshot, type FakeApp } from './app';
import { cafeSnapshot } from './cafe-fixture';
import type { Snapshot } from '../../src/shared/types';
import type { PointsSummary } from '../../src/shared/points';

type Fixture = Snapshot & { closeOnAnswer?: boolean };
const PRIYA = 'regular:corner-cafe:priya'; // ml-pipeline's regular in the TEN fixture (cafe-talk.spec.ts)

/** The TEN fixture with the Café and its points on; answers close their asks, as Core's do. */
function fixture(): string {
  const file = cafeSnapshot({ settings: { beta: { cafe: true, cafePoints: true } } });
  const snap = JSON.parse(fs.readFileSync(file, 'utf8')) as Fixture;
  snap.closeOnAnswer = true;
  fs.writeFileSync(file, JSON.stringify(snap));
  return file;
}

let f: FakeApp | undefined;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
});

const rigs = (w: Page) => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeRigs?: number }) | null)?.cafeRigs ?? 0);
const settle = (w: Page) => expect.poll(() => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeSettled?: boolean }) | null)?.cafeSettled ?? true), { timeout: 15_000 }).toBe(true);
async function open(file = fixture()): Promise<Page> {
  f = await launchFake(file);
  const w = f.window;
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor();
  await expect.poll(() => rigs(w), { timeout: 20_000 }).toBe(11);
  return w;
}
const dlg = (w: Page) => w.locator('.cafe .cafe-dlg');
const ch = (w: Page, id: string) => w.locator(`.cafe-overlay .ch[data-id="${id}"]`);
const tally = (w: Page) => w.locator('.cafe-head .cafe-tally');
async function talkTo(w: Page, id: string): Promise<void> {
  await ch(w, id).focus();
  await w.keyboard.press('Enter');
  await expect(dlg(w)).toBeVisible();
}
async function skipTyping(w: Page): Promise<void> {
  if (await w.locator('.cafe-dlg .caret').count()) await w.keyboard.press('Tab');
  await expect(w.locator('.cafe-dlg .caret')).toHaveCount(0);
}
/** Opens the You panel with Y on the map. */
async function you(w: Page) {
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('y');
  const panel = w.locator('aside.cafe-you[aria-label="You"]');
  await expect(panel).toBeVisible();
  return panel;
}
const summary = (o: Partial<PointsSummary> = {}): PointsSummary => ({
  today: { responses: 0, quick: 0 }, xp: 0, level: 1, toNext: { have: 0, need: 50 }, last7: [], badges: [], bySession: {}, ...o
});
/** Records every change to the Café's two polite regions from now on (the badge's and the census's), so "announced
 *  once" is a count across both, not a snapshot of one. */
const watchAnnounce = (w: Page) => w.evaluate(() => {
  const x = window as unknown as { announced: string[] };
  x.announced = [];
  for (const el of document.querySelectorAll('.cafe-announce, .cafe-live'))
    new MutationObserver(() => x.announced.push(`${el.className.split(' ')[0]}: ${el.textContent ?? ''}`)).observe(el, { childList: true, characterData: true, subtree: true });
});
/** The changes that mention a badge (the census changes on its own, with the people in it). */
const announced = (w: Page) => w.evaluate(() => (window as unknown as { announced: string[] }).announced.filter((t) => t.includes('earned')));

test('answering an option in the Café, and one from Home, each add 1 to Today; Mark handled adds nothing', async () => {
  const w = await open();
  await expect(tally(w)).toHaveText('Today: nothing answered yet · Level 1');

  // the Café: ml-pipeline's permission, Yes (a permission's choices are picked by click or arrows, 5.8)
  await talkTo(w, 'ml-pipeline');
  await skipTyping(w);
  await dlg(w).getByRole('button', { name: 'Yes', exact: true }).click();
  await expect(dlg(w)).toBeHidden();
  await expect(tally(w)).toContainText('Today: 1 answered');

  // Home: question-bot's prompt, its first option
  await w.keyboard.press('Meta+1');
  await w.locator('.feed [data-card="k-question"]').getByRole('button', { name: '1. Dataset A' }).click();
  await w.keyboard.press('Meta+4');
  await expect(tally(w)).toContainText('Today: 2 answered');

  // Mark handled on docs-91 sends nothing and counts nothing
  await settle(w);
  await talkTo(w, 'docs-91');
  await skipTyping(w);
  await dlg(w).getByRole('button', { name: 'Mark handled' }).click();
  await expect(dlg(w)).toBeHidden();
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'markHandled').length).toBe(1);
  await expect(tally(w)).toContainText('Today: 2 answered');
});

test('the You panel lists First cup after the first response', async () => {
  const w = await open();
  let panel = await you(w);
  await expect(panel.locator('.you-badges-earned')).toContainText('None yet');
  await expect(panel.locator('.you-badges-not-earned')).toContainText('First cup');
  // 7 calendar days, today last, gaps as 0
  await expect(panel.locator('.you-last7 li')).toHaveCount(7);
  await w.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(w.locator('.cafe-map')).toBeFocused();

  await talkTo(w, 'question-bot');
  await skipTyping(w);
  await w.keyboard.press('1');
  await expect(dlg(w)).toBeHidden();

  panel = await you(w);
  await expect(panel.locator('.you-badges-earned')).toContainText('First cup');
  await expect(panel.locator('.you-badges-earned')).toContainText('your first response');
  await expect(panel.locator('.you-badges-not-earned')).not.toContainText('First cup');
  await expect(panel.locator('.you-last7 li').last()).toContainText(': 1 answered');
});

test('the points pill is the You panel’s disclosure: named You, expanded while open; Close and Escape give focus back to it', async () => {
  const w = await open();
  const pill = w.getByRole('button', { name: /^You: Today: nothing answered yet · Level 1$/ });
  await expect(pill).toHaveAttribute('aria-controls', 'cafe-you');
  await expect(pill).toHaveAttribute('aria-expanded', 'false');
  await pill.click();
  const panel = w.locator('aside#cafe-you');
  await expect(panel).toBeVisible();
  await expect(pill).toHaveAttribute('aria-expanded', 'true');
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toHaveCount(0);
  await expect(pill).toHaveAttribute('aria-expanded', 'false');
  await expect(pill).toBeFocused();
  await pill.press('Enter');
  await expect(panel).toBeVisible();
  await w.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(pill).toBeFocused();
});

test('a regular’s name tag shows its badge by name once points_sessions passes 10 quick responses', async () => {
  const w = await open();
  // ml-pipeline (Priya's) passes 10 quick responses: the window sees it's due and records it (5.16), and the tag shows it
  await patchSnapshot(f!.app, { points: summary({ today: { responses: 10, quick: 10 }, xp: 100, level: 2, toNext: { have: 100, need: 150 }, bySession: { 'ml-pipeline': { responses: 10, quick: 10, turns: 5 } } }) });
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'recordBadge').map((c) => c.args)).toEqual([['regulars-favourite', PRIYA]]);
  await expect(ch(w, 'ml-pipeline').locator('.tag .badge')).toHaveText(["Regular's favourite"]);
  await expect(ch(w, 'ml-pipeline')).toHaveAttribute('aria-description', /, Regular's favourite$/); // A11: read out, not only drawn
  await expect(ch(w, 'question-bot').locator('.tag .badge')).toHaveCount(0); // another regular's agent
});

test('turning beta.cafePoints off hides the tally, the panel button and the badges', async () => {
  const w = await open();
  await patchSnapshot(f!.app, { points: summary({ badges: [{ id: 'regulars-favourite', scope: PRIYA, earnedAt: Date.now() }], bySession: { 'ml-pipeline': { responses: 0, quick: 0, turns: 5 } } }) });
  // on: the pill, the panel, and the agent's level and badge on its tag (so the "off" checks below can fail)
  await expect(tally(w)).toBeVisible();
  await expect(ch(w, 'ml-pipeline').locator('.tag .lvl')).toHaveText('Lv 2');
  await expect(ch(w, 'ml-pipeline').locator('.tag .badge')).toHaveText(["Regular's favourite"]);
  await you(w);

  await openSettings(w, 'Beta');
  const sw = w.getByRole('switch', { name: 'Points and levels' });
  await expect(sw).toBeChecked();
  await sw.click();
  await expect(sw).not.toBeChecked();
  await w.keyboard.press('Escape');

  await expect(tally(w)).toHaveCount(0);
  await expect(w.locator('.cafe-you')).toHaveCount(0); // the open panel went with it
  await expect(ch(w, 'ml-pipeline').locator('.tag .lvl, .tag .badge')).toHaveCount(0);
  await expect(ch(w, 'ml-pipeline')).not.toHaveAttribute('aria-description', /./);
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('y');
  await expect(w.locator('.cafe-you')).toHaveCount(0); // Y does nothing while off
});

test('after midnight the tally reads nothing answered yet, and no badge is announced twice (Review Focus 5)', async () => {
  const w = await open();
  const evening = new Date();
  evening.setHours(23, 59, 50, 0);
  await w.clock.setFixedTime(evening);
  const earnedAt = evening.getTime();
  await patchSnapshot(f!.app, { points: summary({ today: { responses: 5, quick: 2 }, xp: 50, level: 2, toNext: { have: 50, need: 150 }, badges: [{ id: 'first-cup', scope: 'you', earnedAt }] }) });
  await expect(tally(w)).toContainText('Today: 5 answered, 2 in under a minute');
  await expect(w.locator('.cafe-announce')).toHaveText('You earned First cup.');

  await watchAnnounce(w);
  const morning = new Date(evening);
  morning.setDate(morning.getDate() + 1);
  morning.setHours(0, 0, 10, 0);
  await w.clock.setFixedTime(morning);
  // Core's midnight push: today is a new, empty row; the badge is the same one
  await patchSnapshot(f!.app, { points: summary({ xp: 50, level: 2, toNext: { have: 50, need: 150 }, badges: [{ id: 'first-cup', scope: 'you', earnedAt }] }) });
  await expect(tally(w)).toHaveText('Today: nothing answered yet · Level 2');
  expect(await announced(w)).toEqual([]);
});

test('Reset progress… asks first, then resetPoints is called', async () => {
  f = await launchFake(fixture());
  const w = f.window;
  await openSettings(w, 'Beta');
  const reset = w.getByRole('button', { name: 'Reset progress…' });
  const resets = async () => (await fakeCalls(w)).filter((c) => c.method === 'resetPoints').length;
  const asked: string[] = [];

  // Cancel: asked, and nothing reset
  w.once('dialog', (d) => { asked.push(`${d.type()}: ${d.message()}`); void d.dismiss(); });
  await reset.click();
  await expect.poll(() => asked.length).toBe(1);
  expect(await resets()).toBe(0);

  // OK: asked again, and reset once
  w.once('dialog', (d) => { asked.push(`${d.type()}: ${d.message()}`); void d.accept(); });
  await reset.click();
  await expect.poll(resets).toBe(1);
  expect(asked).toEqual(Array(2).fill("confirm: Clear your tally, experience and badges? This can't be undone."));
});

test('earning a badge is announced once in the text equivalent, and nothing sounds or notifies', async () => {
  const w = await open(cafeSnapshot({ settings: { beta: { cafe: true, cafePoints: true, cafeSounds: true } } }));
  await settle(w);
  await w.evaluate(() => {
    (document.querySelector('.cafe canvas') as HTMLCanvasElement & { cafeSounds: string[] }).cafeSounds.length = 0;
    const x = window as unknown as { notified: number };
    x.notified = 0;
    window.Notification = class { constructor() { x.notified++; } } as unknown as typeof Notification;
  });
  await watchAnnounce(w);

  // First cup appears between two pushes (as Core pushes it with the response that earns it; no answer, so no café
  // movement sound can confound the check), then another push with it still there
  await patchSnapshot(f!.app, { points: summary({ today: { responses: 1, quick: 0 }, xp: 10, badges: [{ id: 'first-cup', scope: 'you', earnedAt: Date.now() }] }) });
  await expect(w.locator('.cafe-announce[aria-live="polite"]')).toHaveText('You earned First cup.');
  await patchSnapshot(f!.app, { points: summary({ today: { responses: 2, quick: 0 }, xp: 20, badges: [{ id: 'first-cup', scope: 'you', earnedAt: Date.now() }] }) });
  await expect(tally(w)).toContainText('Today: 2 answered');

  expect(await announced(w)).toEqual(['cafe-announce: You earned First cup.']); // once, in one region
  expect(await w.evaluate(() => (document.querySelector('.cafe canvas') as HTMLCanvasElement & { cafeSounds: string[] }).cafeSounds)).toEqual([]);
  expect(await w.evaluate(() => (window as unknown as { notified: number }).notified)).toBe(0);
});
