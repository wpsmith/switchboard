// The Home feed (home feed plan Task 6): groups, Needs you order, cards and their actions, seen, the sort
// toggle, and Review Focus 1, 3 and 4. MOCK: FakeCore stands in for Core (see ./app.ts).
import { test, expect, type Page } from '@playwright/test';
import { fakeCalls, launchFake, patchSnapshot, type FakeApp } from './app';
import { HOME_NOW, homeFixture, launchHome } from './home-fixture';
import type { Ask, FeedEntry, Snapshot } from '../../src/shared/types';

let f: FakeApp;
test.afterEach(async () => f?.close());

type Inbox = { getSnapshot(): Promise<Snapshot>; getFeed(since: number): Promise<FeedEntry[]>; trashSession(id: string): Promise<void> };
const snap = (w: Page) => w.evaluate(() => (window as unknown as { inbox: Inbox }).inbox.getSnapshot());
/** HH:MM the way the window writes it. */
const hm = (w: Page, ts: number) => w.evaluate((t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }), ts);
const called = async (w: Page, method: string) => (await fakeCalls(w)).filter((c) => c.method === method).map((c) => c.args);
const card = (w: Page, askId: string) => w.locator(`.feed [data-card="${askId}"]`);
const group = (w: Page, name: string) => w.getByRole('region', { name, exact: true });
const cardOrder = (w: Page) => w.locator('.feed [data-card]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.card));

async function openHome(o: Parameters<typeof homeFixture>[0] = {}): Promise<Page> {
  f = await launchHome(o);
  await expect(f.window.locator('.hpane .hhead')).toBeVisible();
  await f.window.keyboard.press('Meta+1');
  await expect(f.window.locator('.hpane .hhead .name')).toHaveText('Home');
  await expect(f.window.locator('.feed .fc.t').first()).toBeVisible(); // the feed has loaded
  return f.window;
}

const BLOCKED = ['k-gpu', 'k-song', 'k-docs', 'k-ingest', 'k-infra', 'k-web'];

test('the groups and subheads', async () => {
  const w = await openHome();
  const seen = (await snap(w)).settings.homeSeenAt!;
  await expect(w.locator('.feed .fgrp')).toHaveText(['Now', 'Earlier today', 'Yesterday']);
  await expect(w.locator('.feed .fsub')).toHaveText([
    'Needs you · 7 · blocked first, then the ones that went ahead; oldest first in each',
    `New since you last looked at ${await hm(w, seen)} · 2`
  ]);
  await expect(w.locator('.hhead .sum')).toContainText(`7 waiting on you · 1 over an hour · 2 new since ${await hm(w, seen)} · 4 running · 8 agents on 3 machines`);
});

test('Needs you: blocked first by since, in both sort orders; the late clock', async () => {
  const w = await openHome();
  await expect.poll(() => cardOrder(w)).toEqual([...BLOCKED, 'k-api']);
  await expect(card(w, 'k-api').locator('.who .clock.l')).toBeVisible();
  await expect(w.locator('.hhead .sum .lt')).toHaveText('1 over an hour');
  await w.locator('.sortseg').getByRole('button', { name: 'by Newest' }).click();
  await expect.poll(() => cardOrder(w)).toEqual([...BLOCKED].reverse().concat('k-api'));
  await expect(w.locator('.feed .fsub').first()).toContainText('newest first in each');
});

test('quick answers: a text option, a question prompt, a permission No', async () => {
  const w = await openHome();
  await expect(w.locator('.side')).toContainText('Waiting on you (7)');
  await card(w, 'k-api').getByRole('button', { name: 'Exclude them' }).click();
  await expect.poll(() => called(w, 'send')).toContainEqual(['api-7a', 'Exclude them', 'k-api']);
  await expect(w.locator('.feed .fr.rc')).toHaveCount(1);
  await expect(w.locator('.feed .fr.rc')).toContainText('api-7a');
  await expect(w.locator('.feed .fr.rc')).toContainText('Typed "Exclude them" into tmux pane api:0 at 11:42');
  await expect(card(w, 'k-api')).toHaveCount(0);
  await expect(w.locator('.side')).toContainText('Waiting on you (6)');

  await card(w, 'k-song').getByRole('button', { name: '1. C major' }).click();
  await expect.poll(() => called(w, 'answerOption')).toContainEqual(['k-song', 0]);
  await card(w, 'k-web').getByRole('button', { name: 'No', exact: true }).click();
  await expect.poll(() => called(w, 'answerOption')).toContainEqual(['k-web', 2]);
  await expect(w.locator('.feed .fr.rc')).toHaveCount(3);
});

test('Reply…: Shift+Enter adds a line, Enter sends', async () => {
  const w = await openHome();
  await card(w, 'k-api').getByRole('button', { name: 'Reply…' }).click();
  await expect(card(w, 'k-api').getByRole('button', { name: 'Close reply' })).toBeVisible();
  const box = card(w, 'k-api').locator('textarea');
  await expect(box).toBeFocused();
  await box.pressSequentially('Use 2525');
  await box.press('Shift+Enter');
  await box.pressSequentially('thanks');
  await box.press('Enter');
  await expect.poll(() => called(w, 'send')).toContainEqual(['api-7a', 'Use 2525\nthanks', 'k-api']);
  await expect(w.locator('.feed .fr.rc')).toHaveCount(1);
});

test('a held send keeps the card, the reason and the draft', async () => {
  const w = await openHome({ sendResult: { ok: false, held: 'menu-showing', detail: 'A menu is showing in the pane' } });
  await card(w, 'k-api').getByRole('button', { name: 'Reply…' }).click();
  const box = card(w, 'k-api').locator('textarea');
  await box.fill('Use 2525');
  await box.press('Enter');
  await expect(card(w, 'k-api').locator('.held')).toContainText('A menu is showing in the pane');
  await expect(box).toHaveValue('Use 2525');
  // A quick answer (typed through asks.answerOption) and Tell it to continue are held the same way.
  await card(w, 'k-api').getByRole('button', { name: 'Exclude them' }).click();
  await expect.poll(() => called(w, 'send')).toContainEqual(['api-7a', 'Exclude them', 'k-api']);
  await card(w, 'k-ingest').getByRole('button', { name: 'Tell it to continue' }).click();
  await expect(card(w, 'k-ingest').locator('.held')).toContainText('A menu is showing in the pane');
  await expect(card(w, 'k-api').locator('.held')).toContainText('A menu is showing in the pane');
  await expect(w.locator('.feed .fr.rc')).toHaveCount(0);
});

test('Mark handled, and the to-do icon', async () => {
  const w = await openHome();
  await card(w, 'k-api').locator('.tdbtn').click();
  await expect(w.locator('.side .todo-row')).toContainText('api-7a');
  await card(w, 'k-song').getByRole('button', { name: 'Mark handled' }).click();
  await expect.poll(() => called(w, 'markHandled')).toContainEqual(['k-song']);
  await expect(w.locator('.feed .fr.rc')).toContainText(/Marked handled at \d\d:\d\d\. Nothing was sent\./);
});

test('the long update folds, and Show all renders its table', async () => {
  const w = await openHome();
  const up = w.locator('.feed .fc.t', { hasText: 'Give me an update on the export.' });
  await expect(up.locator('.md')).toHaveClass(/\blong\b/);
  await up.getByRole('button', { name: 'Show all' }).click();
  await expect(up.locator('.md')).not.toHaveClass(/\blong\b/);
  await expect(up.locator('.md table tbody tr')).toHaveCount(4);
  await expect(up.getByRole('button', { name: 'Show less' })).toBeVisible();
});

test('Mark read, then Mark all as seen', async () => {
  const w = await openHome();
  const feed = await w.evaluate(() => (window as unknown as { inbox: Inbox }).inbox.getFeed(0));
  const docs = feed.find((e) => e.item.sessionId === 'docs-91' && e.item.mark === 'update')!;
  const up = w.locator('.feed .fc.t', { hasText: 'How far along are the docs?' });
  await expect(up.locator('.tag.new')).toHaveText('New');
  await up.getByRole('button', { name: 'Mark read' }).click();
  await expect.poll(() => called(w, 'markSeen')).toContainEqual(['docs-91', docs.item.ts]);
  await expect(up.locator('.tag.new')).toHaveCount(0);
  await expect(group(w, 'Earlier today')).toContainText('How far along are the docs?');

  await w.locator('.hhead').getByRole('button', { name: 'Mark all as seen' }).click();
  await expect.poll(async () => (await called(w, 'updateSettings')).some(([p]) => typeof (p as { homeSeenAt?: number }).homeSeenAt === 'number')).toBe(true);
  const seen = ((await called(w, 'updateSettings')).map(([p]) => p as { homeSeenAt?: number }).find((p) => p.homeSeenAt)!).homeSeenAt!;
  await expect(w.locator('.feed .fsub', { hasText: 'New since' })).toHaveCount(0);
  await expect(w.locator('.hhead .sum')).toContainText(`nothing new since ${await hm(w, seen)}`);
});

test('the sort toggle reverses Earlier today and is kept across a reload', async () => {
  const w = await openHome();
  const rows = () => group(w, 'Earlier today').locator(':scope > :not(.fgrp)').allInnerTexts();
  await expect.poll(async () => (await rows())[0]).toContain('Finished 3 turns');
  await w.locator('.sortseg').getByRole('button', { name: 'by Newest' }).click();
  await expect.poll(() => called(w, 'updateSettings')).toContainEqual([{ home: { sortOrder: 'newest' } }]);
  await expect.poll(async () => (await rows())[0]).toContain('old-3d');
  await expect.poll(async () => (await rows()).at(-1)).toContain('Finished 3 turns');
  await w.reload();
  await expect(w.locator('.hpane .hhead .name')).toHaveText('Home');
  await expect(w.locator('.sortseg [aria-pressed="true"]')).toHaveText('by Newest');
  await w.keyboard.press('Meta+2');
  await expect(w.locator('.hpane .hhead .name')).toHaveText('Overview');
  await expect(w.locator('.sortseg [aria-pressed="true"]')).toHaveText('by Newest');
});

test("a muted agent's turn is under Earlier today, not New", async () => {
  const w = await openHome();
  await expect(group(w, 'Earlier today')).toContainText('Cleaned up the old branches.');
  await expect(group(w, 'Now')).not.toContainText('Cleaned up the old branches.');
});

test('read-only: no quick answers or Reply, with the reason; Mark handled still works', async () => {
  const w = await openHome();
  await expect(card(w, 'k-infra').getByRole('button', { name: 'Reply…' })).toBeDisabled();
  await expect(card(w, 'k-infra')).toContainText('Not in tmux or herdr');
  await card(w, 'k-infra').getByRole('button', { name: 'Mark handled' }).click();
  await expect.poll(() => called(w, 'markHandled')).toContainEqual(['k-infra']);
});

test('a run of finished turns folds and expands', async () => {
  const w = await openHome();
  const fold = group(w, 'Earlier today').getByRole('button', { name: /Finished 3 turns/ });
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  for (const n of [1, 2, 3]) await expect(group(w, 'Earlier today')).toContainText(`Eval run ${n} finished`);
});

test('the failure card: Show in terminal, then Tell it to continue', async () => {
  const w = await openHome();
  await expect(card(w, 'k-ingest')).toContainText('Turn failed');
  await expect(card(w, 'k-ingest').locator('.err')).toHaveText('API Error: 529 Overloaded');
  await card(w, 'k-ingest').getByRole('button', { name: 'Show in terminal' }).click();
  await expect.poll(() => called(w, 'focusTerminal')).toContainEqual(['ingest-4c']);
  await card(w, 'k-ingest').getByRole('button', { name: 'Tell it to continue' }).click();
  await expect.poll(() => called(w, 'send')).toContainEqual(['ingest-4c', 'continue', 'k-ingest']);
});

test("the machine card: Sign in to AWS, and I've signed in", async () => {
  const w = await openHome();
  await expect(card(w, 'k-gpu').locator('.who')).toContainText('gpu-box');
  await expect(card(w, 'k-gpu').locator('.who')).toContainText('EC2 over AWS SSM, profile dev');
  await card(w, 'k-gpu').getByRole('button', { name: "I've signed in" }).click();
  await expect.poll(() => called(w, 'checkMachine')).toContainEqual(['gpu-box']);
  await card(w, 'k-gpu').getByRole('button', { name: 'Sign in to AWS' }).click();
  await expect(w.locator('.main .head .name')).toHaveText('Sign in to AWS');
});

test('the review card opens the review tab', async () => {
  const w = await openHome();
  await card(w, 'k-docs').getByRole('button', { name: 'Open review' }).click();
  await expect(w.locator('.main .head .name')).toHaveText('docs-91');
  await expect(w.locator('.main .tab.on')).toContainText('Review: Docs outline: two layouts');
});

test('Open thread leaves the home pane for the agent, and ⌘1 comes back', async () => {
  const w = await openHome();
  await card(w, 'k-api').getByRole('button', { name: 'Open thread' }).click();
  await expect(w.locator('.main .head .name')).toHaveText('api-7a');
  await expect(w.locator('.hpane')).toHaveCount(0);
  await w.keyboard.press('Meta+1');
  await expect(card(w, 'k-api')).toBeVisible();
});

test("the card's agent name opens the thread at the ask's message, paging back to it, and flashes it", async () => {
  const w = await openHome({ longApi: true });
  const name = card(w, 'k-api').locator('.who').getByRole('button', { name: 'api-7a' });
  await expect(name).toHaveAccessibleDescription('Open this message in the thread');
  await name.click();
  await expect(w.locator('.main .head .name')).toHaveText('api-7a');
  await expect(w.locator('.hpane')).toHaveCount(0);
  await expect(w.locator('#msg-api-7a-6')).toHaveClass(/\bflash\b/); // the ask's message, 800 messages up
  await expect(w.locator('#msg-api-7a-6')).toBeInViewport();
});

test('the calm line', async () => {
  const now = HOME_NOW;
  const w = await openHome({ settings: { homeSeenAt: now } });
  await patchSnapshot(f.app, { asks: [] });
  await expect(w.locator('.feed .calm')).toContainText('Nothing needs you.');
  await expect(w.locator('.feed .calm')).toContainText(`Nothing new since ${await hm(w, now)}. 4 agents are running.`);
});

test('Review Focus 1: a redraw keeps the draft, the caret and the focus; no change, no rewrite', async () => {
  const now = HOME_NOW;
  f = await launchFake(homeFixture({ now }));
  const w = f.window;
  await w.clock.install({ time: now });
  await w.clock.pauseAt(now + 1000); // no clock ticks or debounced fetches during the test
  await w.reload();
  await w.keyboard.press('Meta+1');
  await expect(w.locator('.feed .fc.t').first()).toBeVisible();
  await card(w, 'k-api').getByRole('button', { name: 'Reply…' }).click();
  const box = card(w, 'k-api').locator('textarea');
  await box.pressSequentially('half a rep');
  await box.press('ArrowLeft');
  const todo = { itemId: 'api-7a-0', sessionId: 'api-7a', done: false, createdAt: now, text: 'Export the reporting tables to the new warehouse.' };
  await patchSnapshot(f.app, { todos: [todo] });
  await expect(w.locator('.side .todo-row')).toHaveCount(1);
  await expect(box).toHaveValue('half a rep');
  await expect(box).toBeFocused();
  expect(await box.evaluate((t) => (t as HTMLTextAreaElement).selectionStart)).toBe(9);

  await w.locator('.feed').evaluate((el) => ((el as HTMLElement & { mark?: number }).mark = 1));
  await patchSnapshot(f.app, { configProblems: [] });
  await expect.poll(async () => (await fakeCalls(w)).length).toBeGreaterThan(0);
  await w.waitForTimeout(300);
  expect(await w.locator('.feed').evaluate((el) => (el as HTMLElement & { mark?: number }).mark)).toBe(1);
});

test('Review Focus 3: an ask closed elsewhere leaves with no receipt', async () => {
  const w = await openHome();
  await w.evaluate(() => (window as unknown as { inbox: Inbox }).inbox.trashSession('web-b8'));
  await expect(card(w, 'k-web')).toHaveCount(0);
  await expect(w.locator('.feed .fr.rc')).toHaveCount(0);
  await expect(w.locator('.feed')).not.toContainText('web-b8');

  const asks: Ask[] = (await snap(w)).asks.map((a) => (a.id === 'k-infra' ? { ...a, state: 'answered-in-terminal', closedAt: HOME_NOW } : a));
  await patchSnapshot(f.app, { asks });
  await expect(card(w, 'k-infra')).toHaveCount(0);
  await expect(w.locator('.feed .fr.rc')).toHaveCount(0);
  await expect(group(w, 'Earlier today')).toContainText('Answered in the terminal: “Which region should the new bucket go in?”');
});

test('Review Focus 4: across midnight, Earlier today moves to Yesterday and the feed refetches', async () => {
  const d = new Date();
  const late = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 30).getTime();
  f = await launchFake(homeFixture({ now: late }));
  const w = f.window;
  await w.clock.install({ time: late });
  await w.reload();
  await w.keyboard.press('Meta+1');
  await expect(group(w, 'Earlier today')).toContainText('Finished 3 turns');
  await expect(group(w, 'Yesterday')).toContainText('The landing page builds again.');
  const before = (await called(w, 'getFeed')).length;
  await w.clock.fastForward('01:00');
  await expect(group(w, 'Yesterday')).toContainText('Finished 3 turns');
  await expect(group(w, 'Yesterday')).not.toContainText('The landing page builds again.');
  const today = new Date(new Date(late).setHours(0, 0, 0, 0)).getTime();
  await expect.poll(async () => (await called(w, 'getFeed')).slice(before)).toContainEqual([today]);
});

test('light and dark: the pressed switcher is teal and the late clock is red', async () => {
  const w = await openHome();
  const colours = () => w.evaluate(() => {
    const probe = (v: string) => {
      const i = document.createElement('i');
      i.style.color = `var(${v})`;
      document.body.append(i);
      const c = getComputedStyle(i).color;
      i.remove();
      return c;
    };
    const col = (sel: string) => getComputedStyle(document.querySelector(sel)!).color;
    return { pressed: col('.views [aria-pressed="true"]'), teal: probe('--teal'), clock: col('[data-card="k-api"] .clock.l'), late: probe('--late') };
  });
  for (const colorScheme of ['light', 'dark'] as const) {
    await w.emulateMedia({ colorScheme });
    const c = await colours();
    expect(c.pressed).toBe(c.teal);
    expect(c.clock).toBe(c.late);
  }
});
