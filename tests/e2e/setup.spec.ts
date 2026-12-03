// Setup (setup spec 4 and 6): the first-run window opens on it with Not now; every row state; Install → progress →
// done; a failure's reason and Try again; Update; Settings → Setup first; the gear's dot; GitHub's sign-in code.
// MOCK: FakeCore stands in for the real Core (see ./app.ts), with its Setup fixture (fake-core.ts): setupAct takes a
// row through busy (0, 50, 100 %) to done, or to failed with the row's failWith. Nothing is downloaded or installed.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SetupRow } from '../../src/shared/types';
import { FIXTURE, fakeCalls, launchFake, openSettings, type FakeApp } from './app';

type Row = SetupRow & { failWith?: string };
const BAD_SHA = "The download's SHA-256 doesn't match. Nothing was installed.";
/** One of each state the screen draws, as Setup would send them. */
const ROWS: Row[] = [
  { id: 'claude', state: 'missing', action: 'recheck', note: 'Not found on this Mac. Install it from Anthropic, then Re-check.', details: [['Install page', 'https://code.claude.com/docs/en/setup']] },
  { id: 'hook', state: 'missing', action: 'install', details: [['Settings', '/Users/someone/.claude/settings.json'], ['Change', '+ "Stop": switchboard-hook.js']] },
  { id: 'tmux', state: 'missing', action: 'install' },
  { id: 'herdr', state: 'update', version: '0.9.1', latest: '0.9.5', path: '/opt/homebrew/bin/herdr', managed: false, note: 'Run `brew upgrade herdr`.' },
  { id: 'gh', state: 'update', version: '2.96.0', latest: '2.106.0', path: '/Users/someone/.local/bin/gh', managed: true, action: 'update' },
  { id: 'ghAuth', state: 'missing', action: 'login' },
  { id: 'ollama', state: 'missing', action: 'install', failWith: BAD_SHA },
  { id: 'model', state: 'blocked', note: 'Needs Ollama running' },
  { id: 'aws', state: 'update', version: '2.31.0', latest: '2.32.0', path: '/usr/local/bin/aws', managed: true, action: 'update' },
  { id: 'cli', state: 'done', path: '/Users/someone/.local/bin/switchboard' }
];

let f: FakeApp | undefined;
const temps: string[] = [];

/** The core fixture as a first run (no setupOffered), with Setup's rows; `settings` merges into its settings. */
function fixture(rows: Row[] = ROWS, o: { settings?: Record<string, unknown>; extra?: Record<string, unknown> } = {}): string {
  const snap = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  delete snap.settings.setupOffered;
  Object.assign(snap.settings, o.settings);
  Object.assign(snap, { setup: [{ checkedAt: null, rows }] }, o.extra);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-setup-'));
  temps.push(dir);
  fs.writeFileSync(path.join(dir, 'snap.json'), JSON.stringify(snap));
  return path.join(dir, 'snap.json');
}

const screen = (w: Page) => w.locator('.main .setupv');
const row = (w: Page, id: string, where = '.main') => w.locator(`${where} .setupv li[data-id="${id}"]`);
const mark = (w: Page, id: string) => row(w, id).locator('.st');
const calls = async (a: FakeApp, method: string) => (await fakeCalls(a.window)).filter((c) => c.method === method);
/**
 * Records what row `id` shows on each redraw (its mark, and its progress text): FakeCore's busy steps are 200 ms
 * apart, too short to poll for on a loaded Mac. seen() reads the record.
 */
async function watch(w: Page, id: string): Promise<() => Promise<string[]>> {
  await w.evaluate((id) => {
    const seen: string[] = ((window as unknown as { seen: string[] }).seen = []);
    const note = () => {
      const li = document.querySelector(`.main .setupv li[data-id="${id}"]`);
      const s = li && [li.querySelector('.st')?.getAttribute('aria-label'), li.querySelector('progress')?.getAttribute('aria-label'), li.querySelector('.prog span')?.textContent].filter(Boolean).join(' | ');
      if (s && s !== seen.at(-1)) seen.push(s);
    };
    new MutationObserver(note).observe(document.querySelector('.main')!, { subtree: true, childList: true, attributes: true });
  }, id);
  return () => w.evaluate(() => (window as unknown as { seen: string[] }).seen);
}

test.afterEach(async () => {
  await f?.close();
  f = undefined;
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

test('first run opens Setup in the main pane with Not now; every row says its state in words', async () => {
  f = await launchFake(fixture());
  const w = f.window;
  await expect(w.locator('.main .head .name')).toHaveText('Setup');
  await expect(w.locator('.main .head').getByRole('button', { name: 'Not now' })).toBeVisible();
  await expect(w.locator('.main .head').getByRole('button', { name: 'Check again' })).toBeVisible();
  await expect(w.locator('dialog.smodal[open]')).toHaveCount(0); // the window stays usable
  await expect.poll(async () => (await calls(f!, 'setupCheck')).length).toBeGreaterThan(0); // it checks on opening

  // The summary: ready of the rows, the updates, and the Required rows left, with a labelled progress bar.
  // gh and its sign-in are optional extras: not among the eight, and gh's update isn't counted.
  await expect(screen(w).locator('.sum')).toContainText('1 of 8 ready');
  await expect(screen(w).locator('.sum')).toContainText('1 update'); // the AWS CLI: herdr's copy isn't Setup's, so no button
  await expect(screen(w).locator('.sum')).toContainText('Required: 2 left');
  await expect(screen(w).getByRole('progressbar', { name: 'Setup: 1 of 8 ready' })).toHaveAttribute('value', '1');
  await expect(screen(w).locator('.sg h4')).toHaveText(['Required', 'Reply from Switchboard · one is enough', 'Asking questions · optional', 'AWS · for remote machines and Bedrock, optional', 'Terminal · optional', 'GitHub · optional']);
  await expect(row(w, 'gh').locator('.why')).toHaveText("The GitHub CLI, if you use it. Switchboard doesn't need it.");
  await expect(row(w, 'ghAuth').locator('.why')).toHaveText('Signs gh in to GitHub, if you use gh.');

  await expect(mark(w, 'claude')).toHaveAttribute('aria-label', 'Missing');
  await expect(mark(w, 'cli')).toHaveAttribute('aria-label', 'Ready');
  await expect(mark(w, 'model')).toHaveAttribute('aria-label', 'Blocked');
  await expect(mark(w, 'gh')).toHaveAttribute('aria-label', 'Update available');
  await expect(row(w, 'model')).toContainText('Needs Ollama running');
  await expect(row(w, 'cli')).toContainText('~/.local/bin/switchboard');

  // Claude Code: never installed here, a link to Anthropic and Re-check.
  await expect(row(w, 'claude').getByRole('link', { name: 'Install it from Anthropic' })).toHaveAttribute('href', 'https://code.claude.com/docs/en/setup');
  await expect(row(w, 'claude').getByRole('button', { name: 'Re-check, Claude Code' })).toBeVisible();
  // The hook: its button, the change it makes, and a way to the other notification hooks.
  await expect(row(w, 'hook').getByRole('button', { name: /^Install the hook/ })).toBeVisible();
  await expect(row(w, 'hook')).toContainText('~/.claude/settings.json');
  await expect(row(w, 'hook').locator('pre.diff')).toContainText('switchboard-hook.js');
  // Each Install says what it downloads, how it's checked and where it goes.
  await expect(row(w, 'tmux')).toContainText('Checks its SHA-256');
  // An update for a copy Setup didn't install: from → to, how to update it, no button.
  await expect(row(w, 'herdr')).toContainText('0.9.1 → 0.9.5');
  await expect(row(w, 'herdr')).toContainText('brew upgrade herdr');
  await expect(row(w, 'herdr').getByRole('button')).toHaveCount(0);
  await expect(row(w, 'ghAuth').getByRole('button', { name: 'Sign in, GitHub sign-in' })).toBeVisible();
});

test('Install shows its progress and steps, then the row is done; redraws keep focus where it was', async () => {
  f = await launchFake(fixture());
  const w = f.window;
  const seen = await watch(w, 'tmux');
  await row(w, 'tmux').getByRole('button', { name: 'Install, tmux' }).click();
  await row(w, 'gh').getByRole('button', { name: 'Update, GitHub CLI (gh)' }).focus(); // while tmux's row redraws
  await expect(mark(w, 'tmux')).toHaveAttribute('aria-label', 'Ready');
  await expect(row(w, 'gh').getByRole('button', { name: 'Update, GitHub CLI (gh)' })).toBeFocused();
  expect((await seen()).filter((x) => x !== 'Missing')).toEqual([ // before the click, a redraw may note it as it was
    'Working | tmux download | Downloading tmux: 0 B of 100 B',
    'Working | tmux download | Downloading tmux: 50 B of 100 B',
    'Working | tmux install | Installing tmux…',
    'Ready'
  ]);
  await expect(row(w, 'tmux').getByRole('progressbar')).toHaveCount(0);
  await expect(screen(w).locator('.sum')).toContainText('2 of 8 ready');
  expect(await calls(f, 'setupAct')).toContainEqual({ method: 'setupAct', args: ['tmux'] });
});

test('a failed install shows why as an alert, and Try again tries again', async () => {
  f = await launchFake(fixture());
  const w = f.window;
  await row(w, 'ollama').getByRole('button', { name: 'Install, Ollama' }).click();
  await expect(row(w, 'ollama').getByRole('alert')).toHaveText(BAD_SHA);
  await expect(mark(w, 'ollama')).toHaveAttribute('aria-label', 'Failed');
  await row(w, 'ollama').getByRole('button', { name: 'Try again, Ollama' }).click();
  await expect.poll(async () => (await calls(f!, 'setupAct')).filter((c) => c.args[0] === 'ollama').length).toBe(2);
  await expect(row(w, 'ollama').getByRole('alert')).toHaveText(BAD_SHA); // FakeCore fails it every time
  await expect(mark(w, 'ollama')).toHaveAttribute('aria-label', 'Failed');
});

test("Update: the gear has a dot and says how many, leaving out gh's; it goes once the update is done", async () => {
  f = await launchFake(fixture());
  const w = f.window;
  const gear = w.locator('.bar .gear');
  await expect(gear).toHaveAttribute('data-updates', '');
  await expect(gear).toHaveAttribute('aria-label', 'Settings, 1 update available'); // the AWS CLI's, not gh's
  await expect(row(w, 'aws')).toContainText('2.31.0 → 2.32.0');
  await row(w, 'aws').getByRole('button', { name: 'Update, AWS CLI' }).click();
  await expect(mark(w, 'aws')).toHaveAttribute('aria-label', 'Ready');
  await expect(gear).not.toHaveAttribute('data-updates');
  await expect(gear).toHaveAttribute('aria-label', 'Settings');
  // gh's update still has its row and its button; it just doesn't light the gear.
  await expect(mark(w, 'gh')).toHaveAttribute('aria-label', 'Update available');
  await expect(row(w, 'gh')).toContainText('2.96.0 → 2.106.0');
  await expect(row(w, 'gh')).toContainText('Installed by Switchboard');
  await row(w, 'gh').getByRole('button', { name: 'Update, GitHub CLI (gh)' }).click();
  await expect(mark(w, 'gh')).toHaveAttribute('aria-label', 'Ready');
  await expect(row(w, 'gh')).toContainText('2.106.0, from Switchboard');
});

test('Settings lists Setup first, with the dot, Check again and no Not now', async () => {
  f = await launchFake(fixture(ROWS, { settings: { setupOffered: true } }));
  const w = f.window;
  await expect(screen(w)).toHaveCount(0); // offered already: the window opens as usual
  await w.locator('.bar .gear').click();
  const nav = w.getByRole('dialog', { name: 'Settings' }).getByRole('navigation', { name: 'Settings screens' }).getByRole('button');
  await expect(nav.first()).toHaveText('Setup');
  await openSettings(w, 'Setup');
  await expect(nav.first()).toHaveAttribute('data-updates', ''); // once Setup has checked
  await expect(nav.first()).toHaveAttribute('aria-description', 'Updates available');
  const pane = w.locator('dialog.smodal .spane');
  await expect(pane.locator('.head .name')).toHaveText('Setup');
  await expect(pane.getByRole('button', { name: 'Not now' })).toHaveCount(0);
  await expect(row(w, 'gh', 'dialog.smodal')).toContainText('2.96.0 → 2.106.0');
  await pane.getByRole('button', { name: 'Check again' }).click();
  await expect.poll(() => calls(f!, 'setupCheck')).toContainEqual({ method: 'setupCheck', args: [true] });
  // The hook row's link goes to the hook screen.
  await row(w, 'hook', 'dialog.smodal').getByRole('button', { name: 'Review your other notification hooks' }).click();
  await expect(pane.locator('.head .name')).toHaveText('Claude Code hook');
});

test('GitHub sign-in: the code, Copy code to the clipboard, and Open GitHub', async () => {
  const rows: Row[] = [...ROWS.filter((r) => r.id !== 'ghAuth'), { id: 'ghAuth', state: 'you', code: '8F3A-21C4', note: 'Enter this code on the GitHub page that opens.' }];
  f = await launchFake(fixture(rows));
  const w = f.window;
  // Stands in for the system clipboard, so the test never overwrites the user's.
  await w.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => void ((window as unknown as { copied: string }).copied = t) } }));
  await expect(mark(w, 'ghAuth')).toHaveAttribute('aria-label', 'Needs you');
  const box = row(w, 'ghAuth').getByRole('status');
  await expect(box).toContainText('8F3A-21C4');
  await expect(box.getByRole('link', { name: 'Open GitHub' })).toHaveAttribute('href', 'https://github.com/login/device');
  await box.getByRole('button', { name: 'Copy code' }).click();
  await expect(box.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await w.evaluate(() => (window as unknown as { copied: string }).copied)).toBe('8F3A-21C4');
  // A row waits on the user, so the screen checks again every 5 s.
  const n = (await calls(f, 'setupCheck')).length;
  await expect.poll(async () => (await calls(f!, 'setupCheck')).length, { timeout: 15_000 }).toBeGreaterThan(n);
});

test('the path row comes first when PATH has no command folder', async () => {
  const rows: Row[] = [
    { id: 'path', state: 'missing', action: 'install', note: 'Adds `export PATH="$HOME/.local/bin:$PATH" # added by Switchboard` to /Users/someone/.zshrc.' },
    ...ROWS.map((r): Row => (['tmux', 'herdr', 'gh'].includes(r.id) ? { id: r.id, state: 'blocked', note: 'Needs the command folder first' } : r))
  ];
  f = await launchFake(fixture(rows));
  const w = f.window;
  await expect(screen(w).locator('li').first()).toHaveAttribute('data-id', 'path');
  await expect(row(w, 'path')).toContainText('# added by Switchboard');
  await expect(row(w, 'path').getByRole('button', { name: /^Add ~\/\.local\/bin/ })).toBeVisible();
  await expect(row(w, 'gh')).toContainText('Needs the command folder first');
  await expect(screen(w).locator('.sum')).toContainText('of 8 ready'); // the path row isn't one of the eight
});

test('Not now sets setupOffered and goes on to the inbox; the Ollama card waits until then', async () => {
  f = await launchFake(fixture(ROWS, { settings: { classifier: { provider: 'ollama' } }, extra: { classifierStatus: 'rules-only', modelSetup: { state: 'not-installed', models: [] } } }));
  const w = f.window;
  await expect(screen(w)).toBeVisible();
  await expect(w.locator('aside.setup')).toHaveCount(0); // Setup's own Ollama rows say it
  await w.locator('.main .head').getByRole('button', { name: 'Not now' }).click();
  await expect.poll(() => calls(f!, 'updateSettings')).toContainEqual({ method: 'updateSettings', args: [{ setupOffered: true }] });
  await expect(screen(w)).toHaveCount(0);
  await expect(w.locator('.main .head .name')).not.toHaveText('Setup');
  await expect(w.locator('aside.setup')).toBeVisible();
});

test('Claude Code updated itself: the row says so, and a note in the sidebar until it is dismissed', async () => {
  const text = 'Updated Claude Code to 2.1.334.';
  const rows: Row[] = ROWS.map((r): Row => (r.id === 'claude' ? { id: 'claude', state: 'done', version: '2.1.334', path: '/Users/someone/.local/bin/claude', note: text } : r));
  const snap = JSON.parse(fs.readFileSync(fixture(rows), 'utf8'));
  snap.settings.setupOffered = true;
  snap.setup[0].notice = text;
  const file = path.join(temps.at(-1)!, 'snap.json');
  fs.writeFileSync(file, JSON.stringify(snap));
  f = await launchFake(file);
  const w = f.window;
  const note = w.locator('.side .setupnote');
  await openSettings(w, 'Setup'); // its check is what brings Snapshot.setup in FakeCore
  await expect(w.locator('.smodal .setupv li[data-id="claude"]')).toContainText(text);
  await w.keyboard.press('Escape');
  await expect(note).toContainText(text);
  await expect(note).toHaveAttribute('role', 'status');
  await note.getByRole('button', { name: 'Dismiss' }).click();
  await expect(note).toHaveCount(0);
});
