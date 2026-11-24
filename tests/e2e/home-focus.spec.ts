// Focus (home feed plan Task 8): one waiting item at a time, its context, the answer area, the queue strip,
// receipts, Later, All clear, and Review Focus 1 and 3. MOCK: FakeCore stands in for Core (see ./app.ts).
import { test, expect, type Page } from '@playwright/test';
import { fakeCalls, launchFake, patchSnapshot, type FakeApp } from './app';
import { homeFixture } from './home-fixture';
import type { Ask, Snapshot } from '../../src/shared/types';

let f: FakeApp;
test.afterEach(async () => f?.close());

const snap = (w: Page) => w.evaluate(() => (window as unknown as { inbox: { getSnapshot(): Promise<Snapshot> } }).inbox.getSnapshot());
const hm = (w: Page, ts: number) => w.evaluate((t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }), ts);
const called = async (w: Page, method: string) => (await fakeCalls(w)).filter((c) => c.method === method).map((c) => c.args);
const fcard = (w: Page) => w.locator('.hpane .fcard');
const current = (w: Page) => fcard(w).getAttribute('data-card');
const strip = (w: Page) => w.locator('.queue .qc').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.ask));
const pick = (w: Page, askId: string) => w.locator(`.queue .qc[data-ask="${askId}"]`).click();

const QUEUE = ['k-gpu', 'k-song', 'k-docs', 'k-ingest', 'k-infra', 'k-web', 'k-api'];

// One fixed instant for the fixture and the window's clock: the fixture places "new" and "earlier today" by the
// time of day, so with the real clock the context test failed from 07:28 to 08:00.
const NOW = new Date(2026, 10, 18, 15, 0).getTime();

async function openFocus(o: Parameters<typeof homeFixture>[0] = {}): Promise<Page> {
  f = await launchFake(homeFixture({ now: NOW, ...o }));
  await f.window.clock.install({ time: NOW });
  await f.window.reload();
  await expect(f.window.locator('.hpane .hhead')).toBeVisible();
  await f.window.keyboard.press('Meta+3');
  await expect(fcard(f.window)).toBeVisible();
  return f.window;
}

test('the order: blocked first, oldest first, the went-ahead ask last', async () => {
  const w = await openFocus();
  await expect(w.locator('.hhead .end')).toContainText('1 of 7');
  await expect.poll(() => current(w)).toBe('k-gpu');
  await expect.poll(() => strip(w)).toEqual(QUEUE.slice(1));
  await expect(w.locator('.queue .qhd')).toHaveText('Next · 6 · blocked first, then the ones that went ahead; oldest first in each');
});

test('answering shows the receipt and the next item; no slide under reduced motion', async () => {
  const w = await openFocus();
  await pick(w, 'k-song');
  await expect.poll(() => current(w)).toBe('k-song');
  await expect(w.locator('.fans .chint').first()).toContainText('A question prompt is a menu in the terminal, so each answer is a key press in tmux pane song:0.');
  await fcard(w).getByRole('button', { name: '1. C major' }).click();
  await expect.poll(() => called(w, 'answerOption')).toContainEqual(['k-song', 0]);
  await expect(w.locator('.hpane .banner')).toHaveText('song-7e: Typed "Exclude them" into tmux pane api:0 at 11:42');
  await expect.poll(() => current(w)).toBe('k-gpu');
  await expect(fcard(w)).toHaveClass(/\bin\b/);
  await expect(w.locator('.hhead .end')).toContainText('1 of 6');
  await w.emulateMedia({ reducedMotion: 'reduce' });
  expect(await fcard(w).evaluate((e) => getComputedStyle(e).animationName)).toBe('none');
});

test('Later shows the next item; leaving Focus and coming back starts over', async () => {
  const w = await openFocus();
  await fcard(w).getByRole('button', { name: 'Later' }).click();
  await expect.poll(() => current(w)).toBe('k-song');
  await fcard(w).getByRole('button', { name: 'Later' }).click();
  await expect.poll(() => current(w)).toBe('k-docs');
  await w.keyboard.press('Meta+1');
  await expect(w.locator('.hpane .feed')).toBeVisible();
  await w.keyboard.press('Meta+3');
  await expect.poll(() => current(w)).toBe('k-gpu');
});

test('a held send keeps the item, with the reason and the draft', async () => {
  const w = await openFocus({ sendResult: { ok: false, held: 'menu-showing', detail: 'A menu is showing in the pane' } });
  await pick(w, 'k-api');
  const box = fcard(w).locator('.composer textarea');
  await box.fill('Use 2525');
  await box.press('Enter');
  await expect(fcard(w).locator('.held')).toContainText('A menu is showing in the pane');
  await expect.poll(() => current(w)).toBe('k-api');
  await expect(box).toHaveValue('Use 2525');
  await expect(w.locator('.hpane .banner')).toHaveCount(0);
});

test('the sign-in card opens the sign-in confirmation', async () => {
  const w = await openFocus();
  await fcard(w).getByRole('button', { name: 'Sign in to AWS' }).click();
  await expect(w.locator('.main .head .name')).toHaveText('Sign in to AWS');
});

test("the context: 3 before, the ask with a red rule, what it did since", async () => {
  const w = await openFocus();
  await pick(w, 'k-api');
  const ctx = fcard(w).locator('.ctxs');
  await expect(ctx.locator('.cm.cq')).toContainText('Should I exclude the rows with a null customer');
  expect(await ctx.locator('.cm.cq .txt').evaluate((e) => getComputedStyle(e).borderLeftColor))
    .toBe(await w.evaluate(() => { const i = document.createElement('i'); i.style.color = 'var(--late)'; document.body.append(i); const c = getComputedStyle(i).color; i.remove(); return c; }));
  const before = await ctx.evaluate((e) => {
    const kids = [...e.children], at = kids.findIndex((k) => k.classList.contains('cq'));
    return kids.slice(0, at).map((k) => k.textContent!.trim());
  });
  expect(before).toHaveLength(3);
  expect(before[0]).toContain('The schema copied cleanly');
  expect(before[2]).toContain('null');
  await expect(ctx.locator('.since')).toHaveText('Since it asked, 1h 52m ago, it kept going');
  const after = await ctx.evaluate((e) => {
    const kids = [...e.children], at = kids.findIndex((k) => k.classList.contains('since'));
    return kids.slice(at + 1).map((k) => k.textContent!.trim()).join('\n');
  });
  for (const t of ['Ran 5 commands', 'Orders and customers are done.', 'Exporting invoices']) expect(after).toContain(t);
  await expect(fcard(w).locator('.fh')).toContainText('still working');
  await expect(fcard(w).locator('.fans')).toContainText('It went ahead with a guess; answering corrects it.');
  await expect(fcard(w).locator('.composer textarea')).toHaveAttribute('placeholder', 'Or write your own answer to api-7a');
});

test('the permission card: Yes presses 1, No presses 3', async () => {
  const w = await openFocus();
  await pick(w, 'k-web');
  await expect(fcard(w).locator('.fans .chint').first()).toHaveText('Yes presses 1, No presses 3 in tmux pane web:0. To say what to do instead, open the thread.');
  await expect(fcard(w).locator('.scr')).toContainText('npm install');
  await fcard(w).getByRole('button', { name: 'No', exact: true }).click();
  await expect.poll(() => called(w, 'answerOption')).toContainEqual(['k-web', 2]);
});

test('selecting from the strip makes it current', async () => {
  const w = await openFocus();
  await pick(w, 'k-ingest');
  await expect.poll(() => current(w)).toBe('k-ingest');
  await expect(w.locator('.hhead .end')).toContainText('4 of 7');
  await expect(fcard(w).locator('.fh .st')).toContainText('stopped at');
  await expect(w.locator('.queue .qc[data-ask="k-gpu"]')).toBeVisible();
});

test('All clear after the seventh, with this visit\'s receipts and Running now', async () => {
  const w = await openFocus();
  const seen = (await snap(w)).settings.homeSeenAt!;
  for (let n = 7; n > 0; n--) {
    const id = await current(w);
    const c = fcard(w);
    if (id === 'k-song') await c.getByRole('button', { name: '1. C major' }).click();
    else if (id === 'k-web') await c.getByRole('button', { name: 'Yes', exact: true }).click();
    else if (id === 'k-ingest') await c.getByRole('button', { name: 'Tell it to continue' }).click();
    else if (id === 'k-api') await c.getByRole('button', { name: 'Exclude them' }).click();
    else await c.getByRole('button', { name: 'Mark handled' }).click(); // the machine, the review and infra-5e
    if (n > 1) await expect.poll(() => current(w)).not.toBe(id);
  }
  const clear = w.locator('.hpane .clear');
  await expect(clear.locator('h2')).toHaveText('All clear');
  await expect(clear).toContainText('Nothing is waiting on you. You answered or handled 7 just now. New asks come straight here.');
  const since = clear.locator('.box', { hasText: 'Since you last looked' });
  await expect(since.locator('h3')).toHaveText(`Since you last looked at ${await hm(w, seen)}`);
  await expect(since).toContainText('Marked handled at');
  await expect(since).toContainText('api-7a');
  await expect(clear.locator('.box h3').nth(1)).toHaveText('Running now · 4');
  await expect(w.locator('.queue')).toHaveCount(0);
});

test('a new ask joins the strip and never replaces the current one', async () => {
  const w = await openFocus();
  await pick(w, 'k-infra');
  await expect.poll(() => current(w)).toBe('k-infra');
  const s = await snap(w);
  const old: Ask = { ...s.asks.find((a) => a.id === 'k-song')!, id: 'k-new', since: NOW - 300 * 60_000, sessionId: 'eval-12', itemId: null };
  await patchSnapshot(f.app, { asks: [...s.asks, old] });
  await expect.poll(() => strip(w)).toEqual(['k-new', ...QUEUE.filter((x) => x !== 'k-infra')]);
  expect(await current(w)).toBe('k-infra');
});

test("Review Focus 1: a redraw keeps the composer's draft, caret and focus", async () => {
  const w = await openFocus();
  await pick(w, 'k-api');
  const box = fcard(w).locator('.composer textarea');
  await box.pressSequentially('half a rep');
  await box.press('ArrowLeft');
  await fcard(w).evaluate((e) => ((e as HTMLElement & { mark?: number }).mark = 1));
  // A new ask changes the strip, so the pane is rewritten, not skipped as unchanged.
  const s = await snap(w);
  const ask: Ask = { ...s.asks.find((a) => a.id === 'k-song')!, id: 'k-new', since: NOW - 300 * 60_000, sessionId: 'eval-12', itemId: null };
  await patchSnapshot(f.app, { asks: [...s.asks, ask] });
  await expect(w.locator('.queue .qc[data-ask="k-new"]')).toBeVisible();
  expect(await fcard(w).evaluate((e) => (e as HTMLElement & { mark?: number }).mark)).toBeUndefined();
  await expect(box).toHaveValue('half a rep');
  await expect(box).toBeFocused();
  expect(await box.evaluate((t) => (t as HTMLTextAreaElement).selectionStart)).toBe(9);
});

test('Review Focus 3: the current ask closed elsewhere moves on with no banner', async () => {
  const w = await openFocus();
  await pick(w, 'k-infra');
  await expect.poll(() => current(w)).toBe('k-infra');
  const asks = (await snap(w)).asks.map((a) => (a.id === 'k-infra' ? { ...a, state: 'answered-in-terminal' as const, closedAt: NOW } : a));
  await patchSnapshot(f.app, { asks });
  await expect.poll(() => current(w)).toBe('k-gpu');
  await expect(w.locator('.hpane .banner')).toHaveCount(0);

  // Its agent trashed while it's current.
  await pick(w, 'k-web');
  await expect.poll(() => current(w)).toBe('k-web');
  await w.evaluate(() => (window as unknown as { inbox: { trashSession(id: string): Promise<void> } }).inbox.trashSession('web-b8'));
  await expect.poll(() => current(w)).toBe('k-gpu');
  await expect.poll(() => strip(w)).not.toContain('k-web');
  await expect(w.locator('.hpane .banner')).toHaveCount(0);
});

test('light and dark: the red header is --late-soft', async () => {
  const w = await openFocus();
  await pick(w, 'k-api');
  for (const colorScheme of ['light', 'dark'] as const) {
    await w.emulateMedia({ colorScheme });
    const c = await w.evaluate(() => {
      const i = document.createElement('i');
      i.style.background = 'var(--late-soft)';
      document.body.append(i);
      const want = getComputedStyle(i).backgroundColor;
      i.remove();
      return { want, got: getComputedStyle(document.querySelector('.fh.l')!).backgroundColor };
    });
    expect(c.got).toBe(c.want);
  }
});
