// Ask all running agents for status (ask-for-status spec 5.7; plan Task 7): the confirmation, the result dialog and
// the palette's command. MOCK: FakeCore stands in for Core (see ./app.ts); its askStatus applies the shared rule to the
// fixture's statusFacts, and a send adds the status item and receipt to the thread.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SETTINGS } from '../../src/shared/defaults';
import { DEFAULT_STATUS_PROMPT, hhmm, type StatusFacts } from '../../src/shared/status';
import type { Ask, FeedEntry, Machine, Session, Settings, Snapshot, ThreadItem } from '../../src/shared/types';
import { fakeCalls, launchFake, openAgent, type FakeApp } from './app';

const MIN = 60_000;
const NOW = new Date(2026, 10, 25, 14, 5).getTime();
const ago = (m: number) => NOW - m * MIN;
const DOCS_UPDATE = 'Two of the five pages are **written**; the API page is next.';

function fixture(): string {
  const machines: Machine[] = [
    { id: 'local', label: 'This Mac', state: 'connected', since: ago(600), enabled: true },
    { id: 'build-box', label: 'build-box', state: 'signed-out', since: ago(50), enabled: true }
  ];
  const session = (name: string, o: Partial<Session> = {}): Session => ({
    id: name, machine: 'local', name, cwd: `/Users/me/Projects/demo/${name}`, transcriptPath: `/Users/me/.claude/projects/demo/${name}.jsonl`,
    pid: 4000, status: 'busy', activity: { text: `Working on ${name}`, ts: ago(1) },
    target: { kind: 'tmux', machine: o.machine ?? 'local', pane: '%1', label: `${name.split('-')[0]}:0` } as Session['target'],
    muted: false, lastActivity: ago(1), seenAt: ago(60), ...o
  });
  const sessions: Session[] = [
    session('claymore-b8'), // no update yet: asked
    session('eval-runner-12'), // asked a minute ago, no reply yet
    session('docs-91'), // its update is 3 minutes old
    session('infra-tf-5e', { target: { kind: 'none' } }), // read-only
    session('legacy-81'), // waiting on you: a question in text
    session('ingest-4c'), // at a permission prompt
    session('cutlass', { machine: 'build-box' }), // its machine is signed out: not running here
    session('stretch-3f', { trashedAt: ago(5) }) // removed
  ];
  const threads: Record<string, ThreadItem[]> = Object.fromEntries(sessions.map((s) => [s.id, []]));
  const item = (sid: string, kind: ThreadItem['kind'], ts: number, text: string, extra: Partial<ThreadItem> = {}): ThreadItem => {
    const it: ThreadItem = { id: `${sid}-${threads[sid]!.length}`, sessionId: sid, kind, ts, text, ...extra };
    threads[sid]!.push(it);
    return it;
  };
  const q = item('docs-91', 'user', ago(4), DEFAULT_STATUS_PROMPT, { source: 'app', mark: 'status' });
  const u = item('docs-91', 'agent', ago(3), DOCS_UPDATE, { mark: 'update' });
  item('eval-runner-12', 'user', ago(1), DEFAULT_STATUS_PROMPT, { source: 'app', mark: 'status' });
  const feed: FeedEntry[] = [{ item: u, asked: q }];
  const ask = (id: string, sessionId: string, kind: Ask['kind']): Ask => ({
    id, sessionId, machine: 'local', kind, itemId: null, question: `Which way for ${sessionId}?`, context: '', options: ['Yes', 'No'], blocked: true,
    since: ago(2), state: 'open', answerItemId: null, closedAt: null
  } as Ask);
  const statusFacts: Record<string, StatusFacts> = {
    'eval-runner-12': { pending: { ts: ago(1) }, since: 0 },
    'docs-91': { last: { itemId: u.id, ts: u.ts, text: u.text, asked: { itemId: q.id, ts: q.ts, text: q.text } }, since: 1 }
  };
  const settings = { ...DEFAULT_SETTINGS, hooksOffered: true, homeSeenAt: ago(60) } as Settings;
  const snap = {
    version: '0.0.0-test', machines, sessions, asks: [ask('a-text', 'legacy-81', 'text'), ask('a-perm', 'ingest-4c', 'permission')],
    todos: [], reviews: [], settings, classifierStatus: 'model', configProblems: [], statusFacts, threads, feed, now: NOW
  } as unknown as Snapshot;
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-status-all-')), 'status.json');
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
  await w.keyboard.press('Meta+2');
  await expect(w.locator('.hpane .hhead .name')).toHaveText('Overview');
});
test.afterEach(async () => {
  await f?.close();
});

const confirmDlg = () => w.getByRole('dialog', { name: 'Ask all running agents for status?' });
const resultDlg = () => w.getByRole('dialog', { name: /^Status from \d+ running agents?$/ });
const box = (id: string) => confirmDlg().getByRole('checkbox', { name: new RegExp(`^${id}\\b`) });
const go = () => confirmDlg().locator('.acts .chip.pri');
const askCalls = async () => (await fakeCalls(w)).filter((c) => c.method === 'askStatus');
const openAll = async () => {
  await w.locator('.tiles [data-askall]').click();
  await expect(confirmDlg()).toBeVisible();
};
const group = (d: ReturnType<typeof confirmDlg>, title: string) => d.locator(`h5:text-is("${title}") + .list`);

test('the confirmation: will be asked ticked, pending unticked with when, recent unticked, skipped with the reason', async () => {
  await openAll();
  const d = confirmDlg();
  const asked = group(d, 'Will be asked'), recent = group(d, 'Will show their recent update'), skipped = group(d, 'Skipped');
  await expect(asked.getByRole('checkbox')).toHaveCount(2);
  await expect(box('claymore-b8')).toBeChecked();
  await expect(box('eval-runner-12')).not.toBeChecked();
  await expect(asked.locator('.row', { hasText: 'eval-runner-12' })).toContainText(`asked at ${hhmm(ago(1))}, no reply yet`);
  await expect(recent.getByRole('checkbox')).toHaveCount(1);
  await expect(box('docs-91')).not.toBeChecked();
  await expect(recent.locator('.row', { hasText: 'docs-91' })).toContainText(`status from ${hhmm(ago(3))}, 3 min old`);
  await expect(skipped.locator('.row')).toHaveText([/infra-tf-5e\s*Read-only: not in tmux or herdr/, /legacy-81\s*Waiting on you: answer it instead/, /ingest-4c\s*At a prompt/]);
  await expect(skipped.getByRole('checkbox')).toHaveCount(0);
  // Not running here: signed out, removed
  for (const id of ['cutlass', 'stretch-3f']) await expect(d.getByText(id)).toHaveCount(0);
  await expect(go()).toHaveText('Ask 1, show 2');
  await expect(d.locator('button button')).toHaveCount(0);
});

test('the button counts what each tick does', async () => {
  await openAll();
  await box('docs-91').check();
  await expect(go()).toHaveText('Ask 2, show 1');
  await box('eval-runner-12').check();
  await expect(go()).toHaveText('Ask 3 agents');
  for (const id of ['claymore-b8', 'eval-runner-12', 'docs-91']) await box(id).uncheck();
  await expect(go()).toHaveText('Show 2 updates');
  await box('claymore-b8').check();
  await expect(go()).toHaveText('Ask 1, show 2');
});

test('Cancel asks nothing', async () => {
  await openAll();
  await confirmDlg().getByRole('button', { name: 'Cancel' }).click();
  await expect(confirmDlg()).toHaveCount(0);
  expect(await askCalls()).toEqual([]);
});

test('asking: one askStatus per asked agent, no toast; the result lists asked, shown and skipped', async () => {
  await openAll();
  await go().click();
  const r = resultDlg();
  await expect(r).toBeVisible();
  await expect(confirmDlg()).toHaveCount(0);
  expect(await askCalls()).toEqual([{ method: 'askStatus', args: ['claymore-b8', { fresh: false }] }]);
  await expect(r.locator('h3')).toHaveText('Status from 3 running agents');
  await expect(r.locator('p').first()).toHaveText("Asked 1; their replies show in Home as they arrive. Didn't ask 2 again, so nothing was typed into them.");
  await expect(group(r, `Asked at ${hhmm(NOW)}`).locator('.row')).toHaveText([/claymore-b8\s*Busy: it waits in Claude's queue/]);
  const shown = group(r, 'Not asked again');
  await expect(shown.locator('.row')).toHaveCount(2);
  await expect(shown.locator('.row', { hasText: 'eval-runner-12' })).toContainText(`Asked at ${hhmm(ago(1))}, 1 minute ago; eval-runner-12 hasn't replied yet.`);
  await expect(shown.locator('.row', { hasText: 'docs-91' })).toContainText(`Showing the status from ${hhmm(ago(3))}, which you got 3 minutes ago.`);
  await expect(group(r, 'Skipped').locator('.row')).toHaveCount(3);
  await expect(w.locator('.toast')).toHaveCount(0);
  await expect(r.locator('button button')).toHaveCount(0);

  // Show expands the update in place; Hide folds it
  const docs = shown.locator('.rrow', { hasText: 'docs-91' });
  await expect(shown.locator('.rrow', { hasText: 'eval-runner-12' }).getByRole('button', { name: 'Show' })).toHaveCount(0); // no update to show
  await docs.getByRole('button', { name: 'Show' }).click();
  await expect(docs.locator('.rbody')).toBeVisible();
  await expect(docs.locator('.rbody strong')).toHaveText('written');
  await expect(docs.getByRole('button', { name: 'Hide' })).toHaveAttribute('aria-expanded', 'true');
  await docs.getByRole('button', { name: 'Hide' }).click();
  await expect(docs.locator('.rbody')).toBeHidden();

  // Ask anyway sends fresh, and the agent moves to Asked
  await docs.getByRole('button', { name: 'Ask anyway' }).click();
  await expect.poll(askCalls).toEqual([
    { method: 'askStatus', args: ['claymore-b8', { fresh: false }] },
    { method: 'askStatus', args: ['docs-91', { fresh: true }] }
  ]);
  await expect(group(r, `Asked at ${hhmm(NOW)}`).locator('.row')).toHaveText([/claymore-b8/, /docs-91\s*Busy: it waits in Claude's queue/]);
  await expect(shown.locator('.row')).toHaveCount(1);
  await expect(w.locator('.toast')).toHaveCount(0);
  await r.getByRole('button', { name: 'Done' }).click();
  await expect(r).toHaveCount(0);
});

test('ticking a recent and a pending agent asks them fresh; each thread gets its own receipt', async () => {
  await openAll();
  await box('docs-91').check();
  await box('eval-runner-12').check();
  await go().click();
  await expect(resultDlg().locator('h3')).toHaveText('Status from 3 running agents');
  expect(await askCalls()).toEqual([
    { method: 'askStatus', args: ['claymore-b8', { fresh: false }] },
    { method: 'askStatus', args: ['eval-runner-12', { fresh: true }] },
    { method: 'askStatus', args: ['docs-91', { fresh: true }] }
  ]);
  await expect(group(resultDlg(), `Asked at ${hhmm(NOW)}`).locator('.row')).toHaveCount(3);
  await expect(resultDlg().locator('h5', { hasText: 'Not asked again' })).toHaveCount(0);
  await resultDlg().getByRole('button', { name: 'Done' }).click();
  for (const id of ['claymore-b8', 'docs-91']) {
    await openAgent(w, id);
    await expect(w.locator('.msgs .receipt', { hasText: 'Asked for status at' })).toHaveCount(1);
  }
});

test('both dialogs keep focus inside and close on Esc', async () => {
  await openAll();
  for (let i = 0; i < 8; i++) {
    await w.keyboard.press('Tab');
    expect(await confirmDlg().evaluate((e) => e.contains(document.activeElement))).toBe(true);
  }
  await w.keyboard.press('Escape');
  await expect(confirmDlg()).toHaveCount(0);
  expect(await askCalls()).toEqual([]);

  await openAll();
  await go().click();
  await expect(resultDlg()).toBeVisible();
  for (let i = 0; i < 8; i++) {
    await w.keyboard.press('Tab');
    expect(await resultDlg().evaluate((e) => e.contains(document.activeElement))).toBe(true);
  }
  await w.keyboard.press('Escape');
  await expect(resultDlg()).toHaveCount(0);
});

test('from the palette, "Agents: Ask All Running for Status" opens the same confirmation', async () => {
  await w.keyboard.press('Meta+Shift+P');
  const pal = w.getByRole('dialog', { name: 'Command palette' });
  await w.keyboard.type('ask all running');
  await expect(pal.getByRole('option').first()).toContainText('Agents: Ask All Running for Status');
  await w.keyboard.press('Enter');
  await expect(confirmDlg()).toBeVisible();
  await expect(box('claymore-b8')).toBeChecked();
  await expect(go()).toHaveText('Ask 1, show 2');
});
