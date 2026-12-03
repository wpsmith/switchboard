// Ask for status from the sidebar: hover icon, pending state, right-click menu (ask-for-status spec 5.5; plan Task 5).
// MOCK: FakeCore's showAgentMenu only records the call, so no native menu pops here; Core builds and pops it
// (core.status.test.ts), and menu.test.ts checks the template.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SETTINGS } from '../../src/shared/defaults';
import { askTip, DEFAULT_STATUS_PROMPT, hhmm, type StatusFacts } from '../../src/shared/status';
import type { Machine, Resend, Session, Settings, Snapshot, ThreadItem } from '../../src/shared/types';
import { fakeCalls, launchFake, patchSnapshot, type FakeApp } from './app';

const MIN = 60_000;
const NOW = new Date(2026, 10, 25, 14, 5).getTime();
const ago = (m: number) => NOW - m * MIN;

function fixture(): Snapshot {
  const machines: Machine[] = [
    { id: 'local', label: 'This Mac', state: 'connected', since: ago(600), enabled: true }
  ];
  const session = (name: string, o: Partial<Session> = {}): Session => ({
    id: name, machine: 'local', name, cwd: `/Users/me/Projects/demo/${name}`, transcriptPath: `/Users/me/.claude/projects/demo/${name}.jsonl`,
    pid: 4000, status: 'idle', target: { kind: 'tmux', machine: 'local', pane: '%1', label: `${name.split('-')[0]}:0` },
    muted: false, lastActivity: ago(2), ...o
  });
  const sessions: Session[] = [
    session('claymore-b8'),
    session('eval-runner-12', { status: 'busy' }),
    session('docs-91'),
    session('stretch-3f'),
    session('cutlass', { seenAt: ago(60) }) // its agent line at ago(40) is unread
  ];
  const threads: Record<string, ThreadItem[]> = Object.fromEntries(sessions.map((s) => [s.id, []]));
  const item = (sid: string, kind: ThreadItem['kind'], ts: number, text: string, extra: Partial<ThreadItem> = {}): ThreadItem => {
    const it: ThreadItem = { id: `${sid}-${threads[sid]!.length}`, sessionId: sid, kind, ts, text, ...extra };
    threads[sid]!.push(it);
    return it;
  };
  for (const s of sessions) item(s.id, 'agent', ago(40), `Working on ${s.name}.`);
  const q = item('eval-runner-12', 'user', ago(1), DEFAULT_STATUS_PROMPT, { source: 'app', mark: 'status' });
  item('eval-runner-12', 'receipt', ago(1), `Asked for status at ${hhmm(ago(1))}. Typed into tmux pane eval:0.`);
  const statusFacts: Record<string, StatusFacts> = {
    'eval-runner-12': { pending: { ts: ago(1) }, since: 0 }
  };
  const asks = [
    { id: 'ask-1', sessionId: 'docs-91', machine: 'local' as const, kind: 'question-prompt' as const, itemId: 'item-1', question: 'Which branch?', context: '', options: ['main', 'next'], state: 'open' as const, since: ago(5) }
  ];
  const resends: Resend[] = [
    { id: 'rs-1', sessionId: 'stretch-3f', text: DEFAULT_STATUS_PROMPT, tries: 0, of: 3, state: 'waiting', detail: "Claude's input box isn't showing", status: true }
  ];
  const settings = { ...DEFAULT_SETTINGS, hooksOffered: true, setupOffered: true } as Settings;
  return {
    version: '0.0.0-test', machines, sessions, asks, todos: [], reviews: [], settings, classifierStatus: 'model', configProblems: [],
    statusFacts, resends, threads, now: NOW
  } as Snapshot & { threads: typeof threads; now: number };
}
const fx = fixture();

let f: FakeApp;
let w: Page;

test.beforeEach(async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-status-side-')), 'status.json');
  fs.writeFileSync(file, JSON.stringify(fx));
  f = await launchFake(file);
  w = f.window;
  await w.clock.install({ time: NOW });
  await w.reload();
  await w.locator('html[data-keys-ready]').waitFor({ state: 'attached' });
});
test.afterEach(async () => {
  await f?.close();
});

const row = (id: string) => w.locator(`.swipe[data-swipe="${id}"]`);
const rowButton = (id: string) => row(id).locator('button.item');
const rowIcon = (id: string) => row(id).locator('.aski');
const rowEnd = (id: string) => row(id).locator('.end');
const waitingRow = (askId: string) => w.locator(`.side button.item[data-ask="${askId}"]`);

test('hovering a row shows the ask icon in place of its time', async () => {
  await expect(rowEnd('claymore-b8').locator('.when')).toBeVisible();
  await expect(rowIcon('claymore-b8')).toBeHidden();
  await rowButton('claymore-b8').hover();
  await expect(rowIcon('claymore-b8')).toBeVisible();
  await expect(rowEnd('claymore-b8').locator('.when')).toHaveCSS('opacity', '0');
});

test('focusing a row button shows the icon', async () => {
  await expect(rowIcon('docs-91')).toBeHidden();
  await rowButton('docs-91').focus();
  await expect(rowIcon('docs-91')).toBeVisible();
});

test('tabbing to the icon keeps it visible and shows tooltip', async () => {
  await rowButton('claymore-b8').focus();
  await w.keyboard.press('Tab');
  await expect(rowIcon('claymore-b8')).toBeFocused();
  await expect(rowIcon('claymore-b8')).toBeVisible();
  await expect(w.locator('.tipbox')).toBeVisible();
});

test('a pending agent shows the teal icon without hover', async () => {
  const mark = rowEnd('eval-runner-12').locator('.askedmark');
  await expect(mark).toBeVisible();
  await expect(mark.locator('svg')).toHaveCount(1);
  // askTip's lines through the app tooltip, as the header icon shows them (spec 5.1); no native title
  const s = fx.sessions.find((x) => x.id === 'eval-runner-12')!;
  const [t1, t2] = askTip(s, fx.machines[0], fx.asks, fx.statusFacts['eval-runner-12'], NOW, 5);
  await expect(mark).toHaveAttribute('data-tip', t1);
  await expect(mark).toHaveAttribute('data-tip2', t2);
  await expect(mark).not.toHaveAttribute('title', /./);
});

test('a status prompt queued in auto-resend shows the pending mark with its Waiting to ask tip', async () => {
  const mark = rowEnd('stretch-3f').locator('.askedmark');
  await expect(mark).toBeVisible();
  await expect(rowEnd('stretch-3f').locator('.when')).toHaveCount(0);
  await expect(mark).toHaveAttribute('data-tip', /^Waiting to ask .*\(resend 1 of 3\)$/);
});

test('the hover icon does not sit on an unread badge or the pending mark', async () => {
  for (const id of ['cutlass', 'eval-runner-12']) {
    await rowButton(id).hover();
    await expect(rowIcon(id)).toBeVisible();
    const icon = (await rowIcon(id).boundingBox())!;
    const end = rowEnd(id).locator('.unread, .askedmark');
    await expect(end).toHaveCount(1);
    if (id === 'eval-runner-12') {
      await expect(end).toHaveCSS('opacity', '0'); // the button takes its place
      continue;
    }
    const badge = (await end.boundingBox())!;
    expect(badge.x + badge.width).toBeLessThanOrEqual(icon.x);
  }
});

test('no ask icon on Waiting on you rows', async () => {
  await expect(waitingRow('ask-1')).toBeVisible(); // docs-91's open ask
  await expect(waitingRow('ask-1').locator('xpath=following-sibling::*[1]')).not.toHaveClass(/aski/);
  await expect(w.locator('.side .aski:not(.swipe .aski)')).toHaveCount(0); // every icon is a machine row's
  await expect(rowIcon('docs-91')).toHaveCount(1); // its machine row still has one
});

test('the icon is hidden while a row is slid open', async () => {
  // Slide the row open
  const r = row('claymore-b8');
  await r.evaluate((el) => el.classList.add('open'));
  await expect(r).toHaveClass(/open/);
  await rowButton('claymore-b8').hover();
  await expect(rowIcon('claymore-b8')).toBeHidden();
});

test('no nested buttons: button button count is zero', async () => {
  const nested = w.locator('button button');
  await expect(nested).toHaveCount(0);
});

test('clicking the row icon calls askStatus', async () => {
  await rowButton('claymore-b8').hover();
  await rowIcon('claymore-b8').click();
  const calls = await fakeCalls(w);
  const ask = calls.filter((c) => c.method === 'askStatus');
  expect(ask).toHaveLength(1);
  expect(ask[0]?.args).toEqual(['claymore-b8', { fresh: false }]);
});

test('right-clicking a row calls showAgentMenu', async () => {
  await row('claymore-b8').click({ button: 'right' });
  const calls = await fakeCalls(w);
  const menu = calls.filter((c) => c.method === 'showAgentMenu');
  expect(menu).toHaveLength(1);
  expect(menu[0]?.args).toEqual(['claymore-b8']);
});

test("a row icon's tooltip is the header's for the same agent", async () => {
  for (const id of ['claymore-b8', 'eval-runner-12']) {
    await rowButton(id).click(); // opens its thread; the row stays in the sidebar
    const head = w.locator('.main .head .aski');
    await expect(head).toHaveAttribute('data-ask', id);
    for (const a of ['data-tip', 'data-tip2', 'aria-label']) expect(await rowIcon(id).getAttribute(a)).toBe(await head.getAttribute(a));
  }
});

test("the menu's Ask for status, run in the window, asks through the icon's handler and shows its toast", async () => {
  await f.app.evaluate(({ BrowserWindow }, c) => BrowserWindow.getAllWindows()[0]!.webContents.send('inbox:runCommand', c), { id: 'agent.askStatus', args: { id: 'claymore-b8' } });
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'askStatus').map((c) => c.args)).toEqual([['claymore-b8', { fresh: false }]]);
  await expect(w.locator('body > .toast')).toContainText('claymore-b8');
});

test('a Snapshot redraw keeps keyboard focus and the tooltip on the row icon', async () => {
  await rowButton('claymore-b8').focus();
  await w.keyboard.press('Tab');
  await expect(rowIcon('claymore-b8')).toBeFocused();
  await rowIcon('claymore-b8').evaluate((el) => el.setAttribute('data-before', '1')); // gone once the sidebar redraws
  await patchSnapshot(f.app, { sessions: fx.sessions.map((s) => (s.id === 'docs-91' ? { ...s, lastActivity: NOW } : s)) });
  await expect(rowIcon('claymore-b8')).not.toHaveAttribute('data-before', '1');
  await expect(rowIcon('claymore-b8')).toBeFocused();
  await expect(w.locator('.tipbox')).toBeVisible();
  await expect(w.locator('.tipbox .t1')).toHaveText((await rowIcon('claymore-b8').getAttribute('data-tip'))!);
});

test('agent.askStatus with an agent arg reports against that agent, not the open one', async () => {
  await rowButton('claymore-b8').click(); // claymore-b8's thread is open
  await expect(w.locator('.main .head .aski')).toHaveAttribute('data-ask', 'claymore-b8');
  await f.app.evaluate(({ BrowserWindow }, c) => BrowserWindow.getAllWindows()[0]!.webContents.send('inbox:runCommand', c), { id: 'agent.askStatus', args: { agent: 'cutlass' } });
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'askStatus').map((c) => c.args)).toEqual([['cutlass', { fresh: false }]]);
  await expect(w.locator('body > .toast')).toContainText('cutlass');
  await expect(w.locator('body > .toast')).not.toContainText('claymore-b8');
});

test('a keybinding naming an agent asks that agent and reports against it, not the open one', async () => {
  await w.evaluate(() => (window as unknown as { inbox: { addKeybinding(b: unknown): Promise<void> } }).inbox.addKeybinding({ key: 'cmd+shift+y', command: 'agent.askStatus', args: { agent: 'cutlass' } }));
  await w.reload();
  await w.locator('html[data-keys-ready]').waitFor({ state: 'attached' });
  await rowButton('claymore-b8').click();
  await expect(w.locator('.main .head .aski')).toHaveAttribute('data-ask', 'claymore-b8');
  await w.locator('.main').click({ position: { x: 5, y: 5 } }); // focus out of the reply box
  await w.keyboard.press('Meta+Shift+y');
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'askStatus').map((c) => c.args)).toEqual([['cutlass', { fresh: false }]]);
  await expect(w.locator('body > .toast')).toContainText('cutlass');
  await expect(w.locator('body > .toast')).not.toContainText('claymore-b8');
});
