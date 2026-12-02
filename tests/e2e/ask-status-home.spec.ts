// Ask for status from Overview's Running now tile and the home feed (ask-for-status spec 5.5; plan Task 6).
// MOCK: FakeCore stands in for Core (see ./app.ts); its askStatus applies the shared rule to the fixture's statusFacts.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SETTINGS } from '../../src/shared/defaults';
import { askTip, DEFAULT_STATUS_PROMPT, hhmm, waitingToAsk, type StatusFacts } from '../../src/shared/status';
import type { FeedEntry, Machine, Resend, Session, Settings, Snapshot, ThreadItem } from '../../src/shared/types';
import { fakeCalls, launchFake, patchSnapshot, type FakeApp } from './app';

const MIN = 60_000;
const NOW = new Date(2026, 10, 25, 14, 5).getTime();
const ago = (m: number) => NOW - m * MIN;

function fixture() {
  const machines: Machine[] = [{ id: 'local', label: 'This Mac', state: 'connected', since: ago(600), enabled: true }];
  const session = (name: string, o: Partial<Session> = {}): Session => ({
    id: name, machine: 'local', name, cwd: `/Users/me/Projects/demo/${name}`, transcriptPath: `/Users/me/.claude/projects/demo/${name}.jsonl`,
    pid: 4000, status: 'idle', target: { kind: 'tmux', machine: 'local', pane: '%1', label: `${name.split('-')[0]}:0` },
    muted: false, lastActivity: ago(2), seenAt: ago(60), ...o
  });
  const busy = (text: string): Partial<Session> => ({ status: 'busy', activity: { text, ts: ago(1) } });
  const sessions: Session[] = [
    session('claymore-b8', busy('Exporting invoices')),
    session('eval-runner-12', busy('Running eval run 4')), // asked, no reply yet
    session('stretch-3f', busy('Rebuilding the index')), // its status prompt waits in auto-resend
    session('infra-tf-5e', { ...busy('Planning the bucket'), target: { kind: 'none' } }), // can't be typed into
    session('docs-91'), // its update is 3 minutes old: Ask for status shows it
    session('cutlass'), // its update is 40 minutes old, with work since: Ask for status asks
    session('legacy-81') // finished a turn
  ];
  const threads: Record<string, ThreadItem[]> = Object.fromEntries(sessions.map((s) => [s.id, []]));
  const item = (sid: string, kind: ThreadItem['kind'], ts: number, text: string, extra: Partial<ThreadItem> = {}): ThreadItem => {
    const it: ThreadItem = { id: `${sid}-${threads[sid]!.length}`, sessionId: sid, kind, ts, text, ...extra };
    threads[sid]!.push(it);
    return it;
  };
  const feed: FeedEntry[] = [];
  const update = (sid: string, m: number, question: string, text: string) => {
    const asked = item(sid, 'user', ago(m + 1), question, { source: 'app', mark: 'status' });
    const u = item(sid, 'agent', ago(m), text, { mark: 'update' });
    feed.push({ item: u, asked });
    return { itemId: u.id, ts: u.ts, text: u.text, asked: { itemId: asked.id, ts: asked.ts, text: asked.text } };
  };
  const docsUpdate = update('docs-91', 3, DEFAULT_STATUS_PROMPT, 'Two of the five pages are written; the API page is next.');
  const cutlassUpdate = update('cutlass', 40, DEFAULT_STATUS_PROMPT, 'The migration is half done.');
  item('cutlass', 'tools', ago(30), 'Ran 2 commands');
  feed.push({ item: item('legacy-81', 'agent', ago(10), 'Cleaned up the old branches.', { mark: 'turn-end' }) });
  item('eval-runner-12', 'user', ago(1), DEFAULT_STATUS_PROMPT, { source: 'app', mark: 'status' });
  feed.sort((a, b) => b.item.ts - a.item.ts);

  const statusFacts: Record<string, StatusFacts> = {
    'eval-runner-12': { pending: { ts: ago(1) }, since: 0 },
    'docs-91': { last: docsUpdate, since: 0 },
    cutlass: { last: cutlassUpdate, since: 1 }
  };
  const resends: Resend[] = [
    { id: 'rs-1', sessionId: 'stretch-3f', text: DEFAULT_STATUS_PROMPT, tries: 0, of: 3, state: 'waiting', detail: "Claude's input box isn't showing", status: true }
  ];
  const settings = { ...DEFAULT_SETTINGS, hooksOffered: true, setupOffered: true, homeSeenAt: ago(60) } as Settings;
  return {
    version: '0.0.0-test', machines, sessions, asks: [], todos: [], reviews: [], settings, classifierStatus: 'model', configProblems: [],
    statusFacts, resends, threads, feed, now: NOW
  } as Snapshot & { threads: typeof threads; feed: FeedEntry[]; now: number; statusFacts: Record<string, StatusFacts>; resends: Resend[] };
}
const fx = fixture();

let f: FakeApp;
let w: Page;

test.beforeEach(async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-status-home-')), 'status.json');
  fs.writeFileSync(file, JSON.stringify(fx));
  f = await launchFake(file);
  w = f.window;
  await w.clock.install({ time: NOW });
  await w.reload();
  await w.locator('html[data-keys-ready]').waitFor({ state: 'attached' });
  await w.keyboard.press('Meta+2');
  await expect(w.locator('.hpane .hhead .name')).toHaveText('Overview');
  await expect(w.locator('.feed .fc.t').first()).toBeVisible(); // the feed has loaded
});
test.afterEach(async () => {
  await f?.close();
});

const sess = (id: string) => fx.sessions.find((s) => s.id === id)!;
const tipOf = (id: string) => askTip(sess(id), fx.machines[0], fx.asks, fx.statusFacts[id], NOW, 5, fx.resends.find((r) => r.sessionId === id));
const runTile = () => w.locator('.tiles .tile:has([data-tile="running"])');
const filterBtn = () => w.locator('.tiles button[data-tile="running"]');
const rowIcon = (id: string) => runTile().locator(`.ls li .aski[data-ask="${id}"]`);
const callsOf = async (m: string) => (await fakeCalls(w)).filter((c) => c.method === m);
const askCalls = () => callsOf('askStatus');
const card = (text: string) => w.locator('.feed .fc', { hasText: text });

test('the Running now tile is a div holding a Show all filter button, a row icon each, and Ask all running', async () => {
  await expect(runTile()).toHaveCount(1);
  expect(await runTile().evaluate((e) => e.tagName)).toBe('DIV');
  await expect(filterBtn()).toHaveAccessibleName('Show all');
  await expect(filterBtn()).toHaveAttribute('aria-pressed', 'false');
  await expect(runTile().locator('.ls li .aski')).toHaveCount(3); // 4 busy, 3 shown, then "+1 more"
  await expect(runTile().locator('.foot .more')).toHaveText('+1 more');
  for (const id of ['claymore-b8', 'eval-runner-12', 'stretch-3f']) {
    const [t1, t2] = tipOf(id);
    await expect(rowIcon(id)).toHaveAttribute('data-tip', t1);
    await expect(rowIcon(id)).toHaveAttribute('data-tip2', t2);
  }
  await expect(rowIcon('eval-runner-12')).toHaveClass(/st-pending/);
  await expect(runTile().locator('.foot button')).toHaveText('Ask all running for status…');
  // Nothing is cut off by the tile's fixed height, at full width and narrow.
  const inside = () => runTile().evaluate((t) => [...t.querySelectorAll('.ls li, .foot button')].every((e) => e.getBoundingClientRect().bottom <= t.getBoundingClientRect().bottom - 4));
  expect(await inside()).toBe(true);
  await f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 800));
  await expect.poll(() => w.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(900);
  expect(await inside()).toBe(true);
  await expect(w.locator('.hpane button button')).toHaveCount(0);

  await rowIcon('claymore-b8').hover();
  await expect(w.locator('.tipbox .t1')).toHaveText(tipOf('claymore-b8')[0]);
});

test("clicking the title's filter button filters; clicking a row's icon asks and doesn't", async () => {
  await filterBtn().click();
  await expect(filterBtn()).toHaveAttribute('aria-pressed', 'true');
  await expect(runTile()).toHaveClass(/\bon\b/);
  await expect(w.locator('.filt')).toHaveText(/Showing Running now/);
  await filterBtn().click();
  await expect(filterBtn()).toHaveAttribute('aria-pressed', 'false');
  await expect(w.locator('.filt')).toBeEmpty();

  await rowIcon('claymore-b8').click();
  await expect.poll(askCalls).toEqual([{ method: 'askStatus', args: ['claymore-b8', { fresh: false }] }]);
  await expect(filterBtn()).toHaveAttribute('aria-pressed', 'false');
  await expect(w.locator('.filt')).toBeEmpty();
});

test('Ask all running for status… runs agents.askStatusAll', async () => {
  await runTile().locator('.foot button').click();
  await expect.poll(async () => (await callsOf('executeCommand')).map((c) => c.args[0])).toContain('agents.askStatusAll');
  await expect(w.locator('.filt')).toBeEmpty();
});
test('keyboard: the filter button, each row icon with its tooltip, Ask all running, then the next tile', async () => {
  await filterBtn().focus();
  await w.keyboard.press('Space');
  await expect(filterBtn()).toHaveAttribute('aria-pressed', 'true');
  await w.keyboard.press('Enter');
  await expect(filterBtn()).toHaveAttribute('aria-pressed', 'false');
  for (const id of ['claymore-b8', 'eval-runner-12', 'stretch-3f']) {
    await w.keyboard.press('Tab');
    await expect(rowIcon(id)).toBeFocused();
    await expect(w.locator('.tipbox .t1')).toHaveText(tipOf(id)[0]);
  }
  await w.keyboard.press('Tab');
  await expect(runTile().locator('.foot button')).toBeFocused();
  await w.keyboard.press('Tab');
  await expect(w.locator('.tiles [data-tile="finished"]')).toBeFocused();
});

test('the Running filter cards get the icon too', async () => {
  await filterBtn().click();
  await expect(w.locator('.feed .fc.mini .aski')).toHaveCount(4);
  await expect(w.locator('.feed .fc.mini .aski[data-ask="infra-tf-5e"]')).toHaveAttribute('aria-disabled', 'true');
});

test('an update card shows its age and the icon', async () => {
  const c = card('The migration is half done.');
  await expect(c.locator('.who .end .tm')).toHaveText(`${hhmm(ago(40))} · 40 min old`);
  await expect(c.locator('.aski[data-ask="cutlass"]')).toHaveCount(1);
  await expect(c.locator('.rwhy')).toHaveCount(0);
  await expect(c.locator('[data-ask-anyway]')).toHaveCount(0);
});

test('the update Ask for status would show says so, with Ask anyway in place of the icon', async () => {
  const c = card('Two of the five pages are written');
  await expect(c.locator('.who .end .tm')).toHaveText(`${hhmm(ago(3))} · 3 min old`);
  await expect(c.locator('.rwhy.small')).toHaveText(`Ask for status shows the status from ${hhmm(ago(3))}, which you got 3 minutes ago.`);
  await expect(c.locator('.aski')).toHaveCount(0);
  const anyway = c.getByRole('button', { name: 'Ask anyway' });
  await expect(anyway).toBeVisible();
  await anyway.click();
  await expect.poll(askCalls).toEqual([{ method: 'askStatus', args: ['docs-91', { fresh: true }] }]);
});

test('a finished-turn card has the icon', async () => {
  const c = card('Cleaned up the old branches.');
  await expect(c.locator('.aski[data-ask="legacy-81"]')).toHaveCount(1);
});

test('pending agents get a dashed row under Now until the reply', async () => {
  const now = w.locator('section[aria-label="Now"]');
  await expect(now.locator('.fsub', { hasText: 'Asked for status' })).toHaveText('Asked for status · 2 · waiting for the reply');
  const rows = now.locator('.fr.pend');
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: 'eval-runner-12' }).locator('.txt')).toHaveText("Asked for status 1 min ago. It's busy, so it's in Claude's queue.");
  await expect(rows.filter({ hasText: 'stretch-3f' }).locator('.txt')).toHaveText(waitingToAsk({ tries: 0, of: 3 }));
  await expect(rows.first()).toHaveCSS('border-top-style', 'dashed');
  await expect(rows.first().getByRole('button', { name: 'Open' })).toBeVisible();

  // The reply arrives (and the queued prompt goes): the rows go.
  const reply = { itemId: 'eval-runner-12-reply', ts: NOW, text: 'Run 4 is at 80%.' };
  await patchSnapshot(f.app, { statusFacts: { ...fx.statusFacts, 'eval-runner-12': { last: reply, since: 0 } }, resends: [] });
  await expect(rows).toHaveCount(0);
  await expect(now.locator('.fsub', { hasText: 'Asked for status' })).toHaveCount(0);
});

test('a pending agent that can no longer be asked loses its row, as its icon and sidebar mark drop to the blocked look', async () => {
  const rows = w.locator('section[aria-label="Now"] .fr.pend');
  await expect(rows).toHaveCount(2);
  await patchSnapshot(f.app, { sessions: fx.sessions.map((s) => (s.id === 'eval-runner-12' ? { ...s, target: { kind: 'none' } } : s)) });
  await expect(rows.filter({ hasText: 'eval-runner-12' })).toHaveCount(0);
  await expect(rows).toHaveCount(1); // stretch-3f's queued prompt still waits
});

test("asking from a card's icon adds its pending row", async () => {
  await card('The migration is half done.').locator('.aski').click();
  await expect.poll(askCalls).toEqual([{ method: 'askStatus', args: ['cutlass', { fresh: false }] }]);
  await expect(w.locator('.fr.pend', { hasText: 'cutlass' }).locator('.txt')).toHaveText('Asked for status just now. Waiting for its reply.');
});

test("a feed card's icon keeps focus and its tooltip across a redraw, though the tile shows the same agent", async () => {
  await filterBtn().click(); // the Running filter: claymore-b8 is in the tile and in the feed
  await expect(w.locator('.hpane button button')).toHaveCount(0);
  const cardIcon = w.locator('.feed .fc.mini .aski[data-ask="claymore-b8"]');
  await cardIcon.focus();
  await expect(cardIcon).toBeFocused();
  await patchSnapshot(f.app, { sessions: fx.sessions.map((s) => (s.id === 'claymore-b8' ? { ...s, activity: { text: 'Exporting audit_log', ts: NOW } } : s)) });
  await expect(runTile().locator('.ls li', { hasText: 'Exporting audit_log' })).toHaveCount(1); // it redrew
  await expect(cardIcon).toBeFocused();
  const ids = await w.locator('.hpane [data-tipid]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.tipid));
  expect(new Set(ids).size).toBe(ids.length); // every placement its own id
});

test("tooltips: the filter button's on keyboard focus, and Ask anyway's says why and what it does", async () => {
  await w.locator('.tiles [data-tile="waiting"]').focus();
  await w.keyboard.press('Tab');
  await expect(filterBtn()).toBeFocused();
  await expect(w.locator('.tipbox')).toHaveText('Show only Running now');
  const anyway = card('Two of the five pages are written').getByRole('button', { name: 'Ask anyway' });
  await expect(anyway).toHaveAttribute('data-tip', `Ask for status shows the status from ${hhmm(ago(3))}, which you got 3 minutes ago. Ask anyway sends a new request.`);
});
