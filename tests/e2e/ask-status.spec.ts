// Ask for status in the agent header (ask-for-status spec 5.1, 5.2, 5.4, 5.8; plan Task 4) on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for the real Core: its askStatus applies the shared rule to the fixture's statusFacts, and a
// send adds the status item and receipt to the thread. The window's clock and FakeCore's start at the same NOW.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SETTINGS } from '../../src/shared/defaults';
import { DEFAULT_STATUS_PROMPT, hhmm, type StatusFacts } from '../../src/shared/status';
import type { Machine, Session, Settings, Snapshot, ThreadItem } from '../../src/shared/types';
import { fakeCalls, launchFake, openAgent, openSettings, patchSnapshot, type FakeApp } from './app';

const MIN = 60_000;
const NOW = new Date(2026, 10, 25, 14, 5).getTime();
const ago = (m: number) => NOW - m * MIN;

const DOCS_UPDATE = 'Docs review is **80%** done. Found 12 outdated sections; fixing the install page next.';
const ST_UPDATE = 'Dispatch routes are merged. Nothing is blocking me.';

function fixture(): string {
  const machines: Machine[] = [
    { id: 'local', label: 'This Mac', state: 'connected', since: ago(600), enabled: true },
    { id: 'build-box', label: 'build-box', state: 'connected', since: ago(600), enabled: true },
    { id: 'cutlass', label: 'cutlass', state: 'signed-out', since: ago(50), enabled: true }
  ];
  const session = (name: string, o: Partial<Session> = {}): Session => ({
    id: name, machine: 'local', name, cwd: `/Users/me/Projects/demo/${name}`, transcriptPath: `/Users/me/.claude/projects/demo/${name}.jsonl`,
    pid: 4000, status: 'idle', target: { kind: 'tmux', machine: o.machine ?? 'local', pane: '%1', label: `${name.split('-')[0]}:0` } as Session['target'],
    muted: false, lastActivity: ago(2), ...o
  });
  const sessions: Session[] = [
    session('claymore-b8'),
    session('eval-runner-12', { status: 'busy' }),
    session('docs-91'),
    session('stretch-3f'),
    session('infra-tf-5e', { machine: 'build-box', status: 'busy' }),
    session('legacy-81', { target: { kind: 'none' } }),
    session('ingest-4c', { status: 'ended' }),
    session('cutlass', { machine: 'cutlass' })
  ];
  const threads: Record<string, ThreadItem[]> = Object.fromEntries(sessions.map((s) => [s.id, []]));
  const item = (sid: string, kind: ThreadItem['kind'], ts: number, text: string, extra: Partial<ThreadItem> = {}): ThreadItem => {
    const it: ThreadItem = { id: `${sid}-${threads[sid]!.length}`, sessionId: sid, kind, ts, text, ...extra };
    threads[sid]!.push(it);
    return it;
  };
  for (const s of sessions) item(s.id, 'agent', ago(40), `Working on ${s.name}.`);
  const exchange = (sid: string, askedAt: number, repliedAt: number, text: string) => {
    const q = item(sid, 'user', askedAt, DEFAULT_STATUS_PROMPT, { source: 'app', mark: 'status' });
    item(sid, 'receipt', askedAt, `Asked for status at ${hhmm(askedAt)}. Typed into tmux pane x:0.`);
    item(sid, 'tools', askedAt + 20_000, 'Read 2 files');
    const u = item(sid, 'agent', repliedAt, text, { mark: 'update' });
    return { itemId: u.id, ts: u.ts, text: u.text, asked: { itemId: q.id, ts: q.ts, text: q.text } };
  };
  const docs = exchange('docs-91', ago(5), ago(3), DOCS_UPDATE);
  const st = exchange('stretch-3f', ago(13), ago(11), ST_UPDATE);
  item('eval-runner-12', 'user', ago(1), DEFAULT_STATUS_PROMPT, { source: 'app', mark: 'status' });
  const statusFacts: Record<string, StatusFacts> = {
    'eval-runner-12': { pending: { ts: ago(1) }, since: 0 },
    'docs-91': { last: docs, since: 2, idleAt: ago(2) },
    'stretch-3f': { last: st, since: 0, idleAt: ago(10) }
  };
  const settings = { ...DEFAULT_SETTINGS, hooksOffered: true, setupOffered: true } as Settings;
  const snap: Snapshot & { threads: typeof threads; now: number } = {
    version: '0.0.0-test', machines, sessions, asks: [], todos: [], reviews: [], settings, classifierStatus: 'model', configProblems: [],
    statusFacts, threads, now: NOW
  } as Snapshot & { threads: typeof threads; now: number };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-status-')), 'status.json');
  fs.writeFileSync(file, JSON.stringify(snap));
  return file;
}

let f: FakeApp;
let w: Page;

test.beforeEach(async () => {
  f = await launchFake(fixture());
  w = f.window;
  await w.clock.install({ time: NOW });
  await w.reload();
  await w.locator('html[data-keys-ready]').waitFor({ state: 'attached' });
});
test.afterEach(async () => {
  await f?.close();
});

const icon = () => w.locator('.head .aski');
const tip = () => w.locator('.tipbox');
const card = () => w.locator('.pins .reuse');
const askCalls = async () => (await fakeCalls(w)).filter((c) => c.method === 'askStatus');
const receipts = () => w.locator('.msgs .receipt', { hasText: 'Asked for status at' });

test('the header icon sits before the bell, with the state class each state draws', async () => {
  await openAgent(w, 'claymore-b8');
  await expect(icon()).toHaveCount(1);
  expect(await icon().evaluate((e) => e.nextElementSibling?.classList.contains('bell'))).toBe(true);
  await expect(icon()).toHaveAttribute('data-ask', 'claymore-b8');
  await expect(icon()).toHaveAttribute('aria-label', 'Ask claymore-b8 for status (⇧⌘U). Types your status prompt into tmux pane claymore:0.');
  await expect(icon().locator('svg')).toHaveCount(1);
  for (const [name, cls] of [['eval-runner-12', /st-pending/], ['docs-91', /st-reuse/], ['stretch-3f', /st-reuse/]] as const) {
    await openAgent(w, name);
    await expect(icon()).toHaveClass(cls);
  }
});

const TIPS: [string, string, string][] = [
  ['claymore-b8', 'Ask claymore-b8 for status (⇧⌘U)', 'Types your status prompt into tmux pane claymore:0.'],
  ['infra-tf-5e', 'Ask infra-tf-5e for status (⇧⌘U)', "Types your status prompt into tmux pane infra:0, over SSH. It's busy, so it waits in Claude's queue."],
  ['eval-runner-12', `Asked eval-runner-12 at ${hhmm(ago(1))} (1 min ago); no reply yet`, "It's busy, so your message is still in Claude's queue. Click to see it, or ask anyway."],
  ['docs-91', `Showing the update from ${hhmm(ago(3))} (3 min ago)`, 'Click to read it. Ask anyway from there.'],
  ['stretch-3f', `Showing the update from ${hhmm(ago(11))}: nothing has changed since`, 'Click to read it. Ask anyway from there.'],
  ['legacy-81', "Can't ask legacy-81 for status", "It isn't in tmux or herdr, so Switchboard can read it but can't type into it."]
];

for (const [name, l1, l2] of TIPS) {
  test(`hover and keyboard focus show the two-line tooltip: ${name}`, async () => {
    await openAgent(w, name);
    await icon().hover();
    await expect(tip()).toBeVisible();
    await expect(tip().locator('.t1')).toHaveText(l1);
    await expect(tip().locator('.t2')).toHaveText(l2);
    await w.mouse.move(5, 600);
    await expect(tip()).toBeHidden();
    await icon().focus();
    await w.keyboard.press('Shift+Tab');
    await w.keyboard.press('Tab');
    await expect(icon()).toBeFocused();
    await expect(tip()).toBeVisible();
    await expect(tip().locator('.t1')).toHaveText(l1);
  });
}

test('a disabled icon is focusable and aria-disabled; its click toasts the reason and asks nothing', async () => {
  await openAgent(w, 'ingest-4c');
  await expect(icon()).toHaveAttribute('aria-disabled', 'true');
  await expect(icon()).not.toHaveAttribute('disabled');
  await icon().focus();
  await expect(icon()).toBeFocused();
  await w.keyboard.press('Enter');
  const toast = w.locator('.toast[role="status"]');
  await expect(toast).toHaveText("Can't ask ingest-4c for status. The session has ended. Resume it to ask for status.");
  await w.clock.fastForward(6500);
  await expect(toast).toHaveCount(0);
  await icon().click({ force: true }); // Playwright waits for aria-disabled controls to be enabled; a person needn't
  await expect(toast).toBeVisible();
  expect(await askCalls()).toEqual([]);
});

test('a signed-out machine disables it with the sign-in reason', async () => {
  await openAgent(w, 'cutlass');
  await icon().hover();
  await expect(tip().locator('.t2')).toHaveText('cutlass is signed out. Sign in to AWS to reach this agent.');
});

test('clicking a recent update pins the card with spec 5.4 lines, types nothing; × closes it', async () => {
  await openAgent(w, 'docs-91');
  await icon().click();
  await expect(card()).toBeVisible();
  await expect(card().locator('.rh')).toContainText('Recent status');
  await expect(card().locator('.agechip')).toHaveText(`From ${hhmm(ago(3))} · 3 min old`);
  await expect(card().locator('.rwhy')).toHaveText(`Showing the status from ${hhmm(ago(3))}, which you got 3 minutes ago.`);
  await expect(card().locator('.rmore')).toHaveText('Updates under 5 minutes old are shown instead of asking again. It has kept working since: 2 new transcript lines.');
  await expect(card().locator('.asked')).toHaveText(`You asked “${DEFAULT_STATUS_PROMPT}” at ${hhmm(ago(5))}`);
  await expect(card().locator('.rbody strong')).toHaveText('80%'); // the update's Markdown, in full
  await expect(card().getByRole('button', { name: 'Ask anyway' })).toHaveClass(/pri/);
  await expect(card()).toContainText('Nothing was typed into tmux pane docs:0.');
  expect(await askCalls()).toEqual([{ method: 'askStatus', args: ['docs-91', { fresh: false }] }]);
  await expect(receipts()).toHaveCount(1); // the fixture's, none new
  await card().getByRole('button', { name: 'Close' }).click();
  await expect(card()).toHaveCount(0);
});

test('the pinned card keeps keyboard focus and its scroll across Snapshots', async () => {
  await openAgent(w, 'docs-91');
  await icon().click();
  const anyway = card().getByRole('button', { name: 'Ask anyway' });
  await anyway.focus();
  await f.app.evaluate(({ ipcMain }) => void ipcMain.emit('inbox:__patch', {}, { todos: [] })); // any Snapshot
  await expect(w.locator('.msgs')).toBeVisible();
  await expect.poll(() => fakeCalls(w).then((c) => c.filter((x) => x.method === 'getThread').length)).toBeGreaterThan(1); // it redrew
  await expect(anyway).toBeFocused();
  await expect(card()).toHaveAttribute('role', 'status'); // its appearance is announced
});

test('Show in thread scrolls to and flashes the update', async () => {
  await openAgent(w, 'docs-91');
  await icon().click();
  await card().getByRole('button', { name: 'Show in thread' }).click();
  await expect(w.locator('.msgs .m.supd.flash')).toHaveCount(1);
});

test('clicking an unchanged one pins "Nothing has changed"', async () => {
  await openAgent(w, 'stretch-3f');
  await icon().click();
  await expect(card().locator('.rh')).toContainText('Nothing has changed');
  await expect(card().locator('.rwhy')).toHaveText(`Showing the status from ${hhmm(ago(11))}: stretch-3f hasn't done anything since then (no new messages or tool calls).`);
  await expect(card().locator('.rmore')).toHaveText(`Read its transcript up to ${hhmm(NOW)} · no new lines since ${hhmm(ago(11))} · idle the whole time.`);
});

test('clicking while pending pins "Waiting for its reply"; Show my question flashes it', async () => {
  await openAgent(w, 'eval-runner-12');
  await icon().click();
  await expect(card()).toHaveClass(/pend/);
  await expect(card().locator('.rh')).toContainText('Waiting for its reply');
  await expect(card().locator('.agechip')).toHaveText(`Asked ${hhmm(ago(1))} · 1 min ago`);
  await expect(card().locator('.rwhy')).toHaveText(`Asked at ${hhmm(ago(1))}, 1 minute ago; eval-runner-12 hasn't replied yet.`);
  await expect(card().locator('.rmore')).toHaveText("It's busy, so your message is still in Claude's queue. Ask anyway types a second copy.");
  await card().getByRole('button', { name: 'Show my question' }).click();
  await expect(w.locator('.msgs .m.me.flash')).toHaveCount(1);
});

test('a status prompt held in the resend queue: the tooltip and the pending card say it waits to ask; Ask anyway adds no copy', async () => {
  const WAITING = "Waiting to ask — Claude's input box isn't showing (resend 2 of 3)";
  await openAgent(w, 'eval-runner-12');
  await patchSnapshot(f.app, { resends: [{ id: 'r1', sessionId: 'eval-runner-12', text: DEFAULT_STATUS_PROMPT, status: true, tries: 1, of: 3, state: 'waiting', detail: "Claude's input box isn't showing" }] });
  await icon().hover();
  await expect(tip().locator('.t1')).toHaveText(WAITING);
  await expect(tip().locator('.t2')).toHaveText('Click to see it. Ask anyway adds no second copy.');
  await w.mouse.move(5, 600);
  await icon().click();
  await expect(card().locator('.rh')).toContainText('Waiting to ask');
  await expect(card().locator('.rwhy')).toHaveText(WAITING);
  await expect(card().locator('.rmore')).toHaveText(`Asked at ${hhmm(ago(1))}. It's typed when the input box is back; Ask anyway adds no second copy.`);
  await expect(card()).toHaveAttribute('aria-label', 'Waiting to ask for status');
  await expect(card().getByRole('button', { name: 'Show my question' })).toHaveCount(0); // nothing was typed yet
  const before = await w.locator('.msgs .m.me').count();
  await card().getByRole('button', { name: 'Ask anyway' }).click();
  await expect.poll(async () => (await askCalls()).length).toBe(2);
  await expect(card().locator('.rwhy')).toHaveText(WAITING);
  await expect(w.locator('.msgs .m.me')).toHaveCount(before);
});

test('Ask anyway asks fresh and closes the card; the receipt says so', async () => {
  await openAgent(w, 'docs-91');
  await icon().click();
  await card().getByRole('button', { name: 'Ask anyway' }).click();
  await expect(card()).toHaveCount(0);
  expect((await askCalls()).at(-1)).toEqual({ method: 'askStatus', args: ['docs-91', { fresh: true }] });
  await expect(w.locator('.msgs .receipt', { hasText: '(Ask anyway)' })).toBeVisible();
  await expect(w.locator('.toast')).toHaveCount(0); // the thread is on screen: the receipt is there
  await expect(icon()).toHaveClass(/st-pending/); // pending now
});

test('a ready icon sends: the status item shows its tag and the receipt follows', async () => {
  await openAgent(w, 'claymore-b8');
  await icon().click();
  await expect(receipts()).toHaveCount(1);
  await expect(w.locator('.msgs .m.me', { hasText: 'Status request' })).toHaveCount(1);
  expect(await askCalls()).toEqual([{ method: 'askStatus', args: ['claymore-b8', { fresh: false }] }]);
});

test('⇧⌘U does what the click does', async () => {
  await openAgent(w, 'docs-91');
  await w.locator('.msgs').click();
  await w.keyboard.press('Meta+Shift+U');
  await expect(card().locator('.rh')).toContainText('Recent status');
  await openAgent(w, 'claymore-b8');
  await w.locator('.msgs').click();
  await w.keyboard.press('Meta+Shift+U');
  await expect(receipts()).toHaveCount(1);
});

test('the palette\'s "Agent: Ask for Status" does what the click does', async () => {
  await openAgent(w, 'stretch-3f');
  await w.keyboard.press('Meta+Shift+P');
  const pal = w.getByRole('dialog', { name: 'Command palette' });
  await w.keyboard.type('ask for status');
  await expect(pal.getByRole('option').first()).toContainText('Agent: Ask for Status');
  await w.keyboard.press('Enter');
  await expect(card().locator('.rh')).toContainText('Nothing has changed');
});

/** An icon somewhere else in the window (the sidebar's and Home's come in a later task): the same handler runs. */
const askFromElsewhere = (id: string) =>
  w.evaluate((id) => {
    const b = document.createElement('button');
    b.dataset.ask = id;
    b.className = 'aski test-elsewhere';
    document.querySelector('.bar')!.append(b);
    b.click();
    b.remove();
  }, id);

test('asked from elsewhere, a shown update opens a dialog with Open thread; Esc closes it, focus stays inside', async () => {
  await openAgent(w, 'claymore-b8');
  await askFromElsewhere('docs-91');
  const d = w.getByRole('dialog', { name: 'Previous status update from docs-91' });
  await expect(d).toBeVisible();
  await expect(d.locator('.reuse .rh')).toContainText('Recent status');
  await expect(d.getByRole('button', { name: 'Show in thread' })).toHaveCount(0);
  for (let i = 0; i < 6; i++) {
    await w.keyboard.press('Tab');
    expect(await d.evaluate((e) => e.contains(document.activeElement))).toBe(true);
  }
  await w.keyboard.press('Escape');
  await expect(d).toHaveCount(0);
  await askFromElsewhere('docs-91');
  await d.getByRole('button', { name: 'Open thread' }).click();
  await expect(d).toHaveCount(0);
  await expect(w.locator('.main .head .name')).toHaveText('docs-91');
});

test('Ask anyway from the dialog asks fresh and toasts, since the thread is not on screen', async () => {
  await openAgent(w, 'claymore-b8');
  await askFromElsewhere('docs-91');
  const d = w.getByRole('dialog', { name: 'Previous status update from docs-91' });
  await d.getByRole('button', { name: 'Ask anyway' }).click();
  await expect(d).toHaveCount(0);
  expect((await askCalls()).at(-1)).toEqual({ method: 'askStatus', args: ['docs-91', { fresh: true }] });
  await expect(w.locator('.toast[role="status"]')).toHaveText('Asked docs-91 for status. The reply shows in Home, and as a panel if you are elsewhere.');
});

test('other [data-ask] buttons (Waiting rows and Focus cards hold ask ids) never ask for status', async () => {
  await openAgent(w, 'claymore-b8');
  await w.evaluate(() => {
    const b = document.createElement('button');
    b.dataset.ask = 'docs-91';
    document.querySelector('.bar')!.append(b);
    b.click();
    b.remove();
  });
  await expect(w.getByRole('dialog', { name: 'Previous status update from docs-91' })).toHaveCount(0);
  expect(await askCalls()).toEqual([]);
});

test('a send from elsewhere toasts, with the busy note for a busy agent', async () => {
  await openAgent(w, 'claymore-b8');
  await askFromElsewhere('infra-tf-5e');
  await expect(w.locator('.toast[role="status"]')).toHaveText("Asked infra-tf-5e for status. It's busy, so it waits in Claude's queue. The reply shows in Home, and as a panel if you are elsewhere.");
});

test('the card closes when the facts no longer give its choice', async () => {
  await openAgent(w, 'eval-runner-12');
  await icon().click();
  await expect(card()).toBeVisible();
  await f.app.evaluate(({ ipcMain }) => void ipcMain.emit('inbox:__patch', {}, { statusFacts: {} }));
  await expect(card()).toHaveCount(0);
});

test('a status item shows "Status request"; an update shows its label, and Show my question flashes the question', async () => {
  await openAgent(w, 'docs-91');
  await expect(w.locator('.msgs .m.me .tag.st')).toHaveText('Status request');
  const upd = w.locator('.msgs .m.supd');
  await expect(upd.locator('.meta')).toContainText('Update you asked for');
  await expect(upd.locator('.meta')).toContainText(`you asked at ${hhmm(ago(5))}`);
  await upd.getByRole('button', { name: 'Show my question' }).click();
  await expect(w.locator('.msgs .m.me.flash')).toHaveCount(1);
});

test('All settings → Status: both settings, the live preview and its warnings, and the unchanged-rule note', async () => {
  await openSettings(w);
  const search = w.locator('.aset input[type=search]');
  await search.fill('status');
  const prompt = w.locator('.aset [data-id="status.prompt"]');
  await expect(prompt).toBeVisible();
  await expect(w.locator('.aset [data-id="status.reuseWithinMin"]')).toContainText('Ask anyway');
  const pv = prompt.locator('.pv');
  await expect(pv.locator('.m.me .txt')).toHaveText(DEFAULT_STATUS_PROMPT);
  const field = prompt.getByLabel('status.prompt');
  await field.fill('   ');
  await expect(pv.locator('.m.me .txt')).toHaveText(DEFAULT_STATUS_PROMPT);
  await expect(pv.locator('.warn')).toHaveText('Empty: the default is sent.');
  await field.fill('What now?');
  await expect(pv.locator('.m.me .txt')).toHaveText('What now?');
  await expect(pv.locator('.warn')).toHaveText('');
  await field.fill('x'.repeat(401));
  await expect(pv.locator('.warn')).toHaveText('Long prompts work, but a short one gets a short answer.');
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the icon states, ${colorScheme}`, async () => {
    const icons: string[] = [];
    for (const name of ['claymore-b8', 'eval-runner-12', 'docs-91', 'legacy-81']) {
      await openAgent(w, name);
      icons.push(await icon().evaluate((e) => e.outerHTML));
    }
    await w.emulateMedia({ colorScheme });
    await w.evaluate((html) => {
      const strip = document.createElement('div');
      strip.className = 'test-strip';
      strip.style.cssText = 'position:fixed;left:0;top:0;z-index:99;display:flex;gap:8px;padding:8px;background:var(--win);zoom:3';
      strip.innerHTML = html.join('');
      document.body.append(strip);
    }, icons);
    await expect(w.locator('.test-strip')).toHaveScreenshot(`ask-icons-${colorScheme}.png`, { threshold: 0.2 });
  });
}
