// Ask for status from the sidebar: hover icon, pending state, right-click menu (ask-for-status spec 5.5; plan Task 5).
// FakeCore's showAgentMenu records the call; Core builds and pops the menu (we test the template in menu.test.ts).
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SETTINGS } from '../../src/shared/defaults';
import { DEFAULT_STATUS_PROMPT, hhmm, type StatusFacts } from '../../src/shared/status';
import type { Machine, Session, Settings, Snapshot, ThreadItem } from '../../src/shared/types';
import { fakeCalls, launchFake, type FakeApp } from './app';

const MIN = 60_000;
const NOW = new Date(2026, 10, 25, 14, 5).getTime();
const ago = (m: number) => NOW - m * MIN;

function fixture(): string {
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
    session('docs-91')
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
    { id: 'ask-1', sessionId: 'docs-91', machine: 'local' as const, kind: 'question-prompt' as const, itemId: 'item-1', question: 'Which project key?', context: '', options: ['CUT', 'PCD'], state: 'open' as const, since: ago(5) }
  ];
  const settings = { ...DEFAULT_SETTINGS, hooksOffered: true } as Settings;
  const snap: Snapshot & { threads: typeof threads; now: number } = {
    version: '0.0.0-test', machines, sessions, asks, todos: [], reviews: [], settings, classifierStatus: 'model', configProblems: [],
    statusFacts, threads, now: NOW
  } as Snapshot & { threads: typeof threads; now: number };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-status-side-')), 'status.json');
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

const row = (id: string) => w.locator(`.swipe[data-swipe="${id}"]`);
const rowButton = (id: string) => row(id).locator('button.item');
const rowIcon = (id: string) => row(id).locator('.aski');
const rowEnd = (id: string) => row(id).locator('.end');
const waitingRow = (id: string) => w.locator(`.item.wt[data-id="${id}"]`);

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
  await expect(mark).toHaveAttribute('title', /Asked for status at.*waiting for the reply/);
});

test('no ask icon on Waiting on you rows', async () => {
  // Waiting rows use a different structure (item.wt), not wrapped in .swipe
  await expect(waitingRow('docs-91')).toBeVisible(); // has an open ask in fixture
  const noIconInWaiting = w.locator('.item.wt .aski');
  await expect(noIconInWaiting).toHaveCount(0);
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

test('row icon tooltip equals header icon tooltip for the same agent', async () => {
  await w.locator('[data-go="claymore-b8"]').click(); // Open thread
  const headerIcon = w.locator('.head .aski');
  const headerTip = await headerIcon.getAttribute('aria-label');

  await w.locator('.sidetog').click(); // Back to sidebar
  await rowButton('claymore-b8').hover();
  const rowTip = await rowIcon('claymore-b8').getAttribute('aria-label');

  expect(rowTip).toBe(headerTip);
});
