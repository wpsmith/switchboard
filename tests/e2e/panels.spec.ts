// Floating panels, the session bell and notification settings (spec 6.9, prototype markers 26-28) on a
// FakeCore (see ./app.ts). Notify requests are pushed into main the way Core emits them.
// MOCK: FakeCore stands in for the real Core; tests/stubs/afplay stands in for afplay, so no test plays a
// real sound (it logs the sound file to the data folder instead).
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launchFake, type FakeApp, openSettings } from './app';
import type { NotifyRequest } from '../../src/main/core';

const CLAYMORE = '5e550001-0000-4000-8000-000000000001';
const STRETCH = '5e550002-0000-4000-8000-000000000002';
const SONG = '5e550005-0000-4000-8000-000000000005';
let f: FakeApp;

const BLOCKED: NotifyRequest = {
  event: 'blocked', sessionId: CLAYMORE, askId: 'a1', title: 'claymore-b8',
  body: 'Which SMTP port should Mailpit use locally, 1025 or 2525?', options: ['1025 is right', 'Use 2525', 'A third']
};
const WENT_AHEAD: NotifyRequest = {
  event: 'went-ahead', sessionId: STRETCH, askId: 'a2', title: 'stretch-3f',
  body: 'Should the permit export include cancelled works?', options: ['Exclude them', 'Include them']
};

type Call = { method: string; args: unknown[] };
const calls = () => f.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls());
const notify = (n: NotifyRequest) => f.app.evaluate(({ ipcMain }, n) => void ipcMain.emit('inbox:__notify', {}, n), n);
const panels = () => f.app.windows().filter((w) => w !== f.window && !w.isClosed());
const sounds = () => {
  const log = path.join(f.dataDir, 'afplay.log');
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
};

/** The open panel showing `text`, once it's there. */
async function panelWith(text: string): Promise<Page> {
  let found: Page | undefined;
  await expect.poll(async () => {
    for (const p of panels()) if ((await p.locator('body').innerText().catch(() => '')).includes(text)) return !!(found = p);
    return false;
  }, { message: `a panel showing ${text}` }).toBe(true);
  return found!;
}

test.beforeEach(async () => {
  f = await launchFake();
  await expect(f.window.locator('.head .name')).not.toBeEmpty();
});
test.afterEach(async () => f?.close());

test('a blocked ask opens a panel with the session, two quick answers, Reply, Open and Show in terminal, and a sound', async () => {
  await notify(BLOCKED);
  const p = await panelWith('claymore-b8');
  await expect(p.getByText('Which SMTP port should Mailpit use locally, 1025 or 2525?')).toBeVisible();
  await expect(p.getByRole('button')).toHaveText(['', '×', '1025 is right', 'Use 2525', 'Reply', 'Open', 'Show in terminal']);
  await expect.poll(() => sounds(), { timeout: 5000 }).toEqual(['/System/Library/Sounds/Sosumi.aiff']);
});

test('badge-only and muted deliveries open no panel', async () => {
  await notify({ event: 'turn-finished', sessionId: SONG, askId: null, title: 'song-7e', body: 'Finished its turn', options: [] });
  await f.window.evaluate((id) => (window as unknown as { inbox: { setMuted(id: string, m: boolean): Promise<void> } }).inbox.setMuted(id, true), SONG);
  await notify({ ...WENT_AHEAD, sessionId: SONG, askId: null, title: 'song-7e' });
  await notify(BLOCKED);
  await panelWith('claymore-b8');
  expect(panels()).toHaveLength(1);
  await expect.poll(() => sounds(), { timeout: 5000 }).toHaveLength(1);
});

// "Badge only" is the Dock icon's count; Off adds nothing (spec 6.9). The menu bar count holds open asks either way.
test('badge only counts on the Dock icon while the window is away, off adds nothing, and coming back clears it', async () => {
  const badge = () => f.app.evaluate(({ app }) => app.dock?.getBadge() ?? '');
  const finished: NotifyRequest = { event: 'turn-finished', sessionId: SONG, askId: null, title: 'song-7e', body: 'Finished its turn', options: [] };
  expect(await (await f.app.browserWindow(f.window)).evaluate((w) => w.isFocused())).toBe(false); // a test window never takes focus
  await notify(finished); // badge only, by default
  await expect.poll(badge).toBe('1');
  await notify(finished);
  await expect.poll(badge).toBe('2');
  await f.window.evaluate(() => (window as unknown as { inbox: { updateSettings(p: object): Promise<void> } }).inbox.updateSettings({ notify: { delivery: { 'turn-finished': 'off' } } }));
  await notify(finished);
  await new Promise((r) => setTimeout(r, 500));
  expect(await badge()).toBe('2');
  await (await f.app.browserWindow(f.window)).evaluate((w) => w.emit('focus'));
  await expect.poll(badge).toBe('');
  expect(panels()).toHaveLength(0);
});

test('a blocked panel stays open after 10 s; a went-ahead panel closes by itself within 10 s', async () => {
  test.setTimeout(30_000);
  await notify(BLOCKED);
  await notify(WENT_AHEAD);
  const blocked = await panelWith('claymore-b8');
  const ahead = await panelWith('stretch-3f');
  await expect(ahead.locator('.countdown')).toBeVisible();
  await expect(blocked.locator('.countdown')).toHaveCount(0);
  await f.window.waitForTimeout(10_000);
  expect(ahead.isClosed()).toBe(true);
  expect(blocked.isClosed()).toBe(false);
  expect(panels()).toEqual([blocked]);
});

test('panels sit bottom-right, newest on top', async () => {
  await notify(BLOCKED);
  await panelWith('claymore-b8');
  await notify(WENT_AHEAD);
  await panelWith('stretch-3f');
  const bounds = async (title: string) =>
    f.app.evaluate(({ BrowserWindow, screen }, title) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('panel.html') && x.webContents.getURL().includes(encodeURIComponent(title)))!;
      return { b: w.getBounds(), area: screen.getPrimaryDisplay().workArea, top: w.isAlwaysOnTop(), focusable: w.isFocusable() };
    }, title);
  const older = await bounds('claymore-b8'), newer = await bounds('stretch-3f');
  expect(older.b.x + older.b.width).toBe(older.area.x + older.area.width - 16);
  expect(older.b.y + older.b.height).toBe(older.area.y + older.area.height - 16);
  // The windows overlap by their transparent shadow room, so the cards themselves are 8 px apart.
  expect(newer.b.y + newer.b.height).toBe(older.b.y + 8);
  const card = async (title: string, y: number) => {
    const box = (await (await panelWith(title)).locator('.ntf').boundingBox())!;
    return { top: y + box.y, bottom: y + box.y + box.height };
  };
  const lower = await card('claymore-b8', older.b.y), upper = await card('stretch-3f', newer.b.y);
  expect(lower.top - upper.bottom).toBeCloseTo(8, 0);
  expect(older.top).toBe(true);
  expect(older.focusable).toBe(false);
});

test('a quick answer answers the ask and says what was sent', async () => {
  await notify(BLOCKED);
  const p = await panelWith('claymore-b8');
  await p.getByRole('button', { name: 'Use 2525' }).click();
  await expect.poll(calls).toContainEqual({ method: 'answerOption', args: ['a1', 1] });
  await expect(p.getByText('Sent "Use 2525" to claymore-b8')).toBeVisible();
});

test('Reply focuses the reply input, and Enter sends it for the ask', async () => {
  await notify(BLOCKED);
  const p = await panelWith('claymore-b8');
  await p.getByRole('button', { name: 'Reply' }).click();
  const box = p.getByRole('textbox', { name: 'Reply to claymore-b8' });
  await expect(box).toBeFocused();
  await box.fill('use 1025, and say why');
  await box.press('Enter');
  await expect.poll(calls).toContainEqual({ method: 'send', args: [CLAYMORE, 'use 1025, and say why', 'a1'] });
});

// Task 22b: panel reply is a textarea (ruling 28)
test('panel reply is a textarea that sends multi-line text, Shift+Enter adds a newline', async () => {
  await notify(BLOCKED);
  const p = await panelWith('claymore-b8');
  await p.getByRole('button', { name: 'Reply' }).click();
  const box = p.getByRole('textbox', { name: 'Reply to claymore-b8' });

  // Verify it's a textarea by checking the tag name
  const tagName = await box.evaluate((el) => el.tagName);
  expect(tagName).toBe('TEXTAREA');

  // Type multi-line text with Shift+Enter
  await box.fill('line one');
  await box.press('Shift+Enter');
  await box.type('line two');
  await expect(box).toHaveValue('line one\nline two');

  // Enter sends the multi-line text
  await box.press('Enter');
  await expect.poll(calls).toContainEqual({ method: 'send', args: [CLAYMORE, 'line one\nline two', 'a1'] });
});

test('Open shows the ask in the app and closes the panel', async () => {
  await notify(WENT_AHEAD);
  const p = await panelWith('stretch-3f');
  await p.getByRole('button', { name: 'Open' }).click();
  await expect(f.window.locator('.head .name')).toHaveText('stretch-3f');
  await expect(f.window.locator('#pin-a2')).toBeVisible();
  await expect.poll(() => p.isClosed()).toBe(true);
});

test('Show in terminal focuses the session terminal', async () => {
  await notify(BLOCKED);
  const p = await panelWith('claymore-b8');
  await p.getByRole('button', { name: 'Show in terminal' }).click();
  await expect.poll(calls).toContainEqual({ method: 'focusTerminal', args: [CLAYMORE] });
});

/** The panel window's height, as main set it. */
const panelHeight = (title: string) =>
  f.app.evaluate(({ BrowserWindow }, title) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('panel.html') && x.webContents.getURL().includes(encodeURIComponent(title)))!;
    return w.getBounds().height;
  }, title);

test('a blocked panel minimizes to one line and stays up; the line and Expand restore it', async () => {
  await notify(BLOCKED);
  const p = await panelWith('claymore-b8');
  const full = await panelHeight('claymore-b8');
  await p.getByRole('button', { name: 'Minimize notification' }).click();
  const line = p.locator('.ntf.min');
  await expect(line).toBeVisible();
  await expect(line).toContainText('claymore-b8 is blocked on you');
  await expect(line.locator('.clock')).toHaveText('now');
  await expect(p.getByText('Which SMTP port should Mailpit use locally, 1025 or 2525?')).toHaveCount(0);
  expect(Math.round((await line.boundingBox())!.height)).toBe(36);
  await expect.poll(() => panelHeight('claymore-b8')).toBe(52); // the line plus the body's 8 px padding
  await expect(p.getByRole('button', { name: 'Dismiss notification' })).toBeVisible();
  await p.getByRole('button', { name: 'Expand notification' }).click();
  await expect(p.getByText('Which SMTP port should Mailpit use locally, 1025 or 2525?')).toBeVisible();
  await expect.poll(() => panelHeight('claymore-b8')).toBe(full);
  await p.getByRole('button', { name: 'Minimize notification' }).click();
  await line.locator('.tt').click();
  await expect(p.getByRole('button', { name: 'Reply' })).toBeVisible();
  expect(p.isClosed()).toBe(false);
  expect(await calls()).not.toContainEqual(expect.objectContaining({ method: 'markHandled' }));
});

// notify.stackAfterSec (spec 6.9, 2026-12-02): set to 1 s here, so the test needn't wait a minute.
test('after notify.stackAfterSec, panels that stay move into the stack as rows; past four, the oldest fold into +N more', async () => {
  const settings = (p: object) => f.window.evaluate((p) => (window as unknown as { inbox: { updateSettings(p: object): Promise<void> } }).inbox.updateSettings(p), p);
  const bounds = (key: string) =>
    f.app.evaluate(({ BrowserWindow, screen }, key) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('panel.html') && x.webContents.getURL().includes(key));
      return w && { ...w.getBounds(), bottom: screen.getPrimaryDisplay().workArea.y + screen.getPrimaryDisplay().workArea.height - 16 };
    }, key);
  const title = (i: number) => encodeURIComponent(`agent-${i}`);
  await settings({ notify: { stackAfterSec: 1 } });
  for (let i = 0; i < 5; i++) {
    await notify({ ...BLOCKED, askId: `s${i}`, title: `agent-${i}` });
    await panelWith(`agent-${i}`);
  }
  await expect.poll(async () => (await bounds(title(4)))?.height, { timeout: 10_000 }).toBe(52);
  const more = await panelWith('+2 more');
  await expect(more.getByRole('button', { name: 'Open Switchboard' })).toBeVisible();
  // From the bottom: "+2 more", then agent-2, agent-3 and agent-4, the cards 8 px apart (the windows overlap by their insets).
  await expect.poll(async () => (await bounds('more='))?.height).toBe(52);
  const m = (await bounds('more='))!;
  expect(m.y + m.height).toBe(m.bottom);
  let below = m;
  for (const i of [2, 3, 4]) {
    const b = (await bounds(title(i)))!;
    expect(b.y + b.height).toBe(below.y + 8);
    expect(b.x).toBe(m.x);
    below = b;
  }
  // Closing a row: four rows fit, so "+N more" goes and agent-0 and agent-1 come back, oldest at the bottom.
  await (await panelWith('agent-4')).getByRole('button', { name: 'Dismiss notification' }).click();
  await expect.poll(() => more.isClosed()).toBe(true);
  await expect.poll(async () => { const b = await bounds(title(0)); return b && b.y + b.height === b.bottom; }).toBe(true);
  const top = (await bounds(title(3)))!;
  expect(top.y).toBe(top.bottom - 4 * 52 + 3 * 8);
});

test('an auto-closing panel has no minimize button', async () => {
  await notify(WENT_AHEAD);
  const p = await panelWith('stretch-3f');
  await expect(p.getByRole('button', { name: 'Dismiss notification' })).toBeVisible();
  await expect(p.getByRole('button', { name: 'Minimize notification' })).toHaveCount(0);
});

test("the countdown bar pauses on main's 'paused' message and runs again on 'resumed'", async () => {
  await notify(WENT_AHEAD);
  const p = await panelWith('stretch-3f');
  const bar = p.locator('.countdown');
  const state = () => bar.evaluate((el) => getComputedStyle(el).animationPlayState);
  const send = (msg: string) =>
    f.app.evaluate(({ BrowserWindow }, msg) => {
      for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes('panel.html')) w.webContents.send('panel:state', msg);
    }, msg);
  await expect.poll(state).toBe('running');
  await send('paused');
  await expect.poll(state).toBe('paused');
  await send('resumed');
  await expect.poll(state).toBe('running');
});

test('the dismiss button closes the panel', async () => {
  await notify(BLOCKED);
  const p = await panelWith('claymore-b8');
  await p.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect.poll(() => p.isClosed()).toBe(true);
});

test('the session header bell mutes the session', async () => {
  await f.window.locator('.side .item.compact[data-go]', { hasText: 'claymore-b8' }).click();
  const bell = f.window.locator('.head .bell');
  await expect(bell).toHaveAttribute('aria-pressed', 'false');
  await expect(bell).toHaveAccessibleName('Mute notifications for this session');
  await bell.click();
  await expect.poll(calls).toContainEqual({ method: 'setMuted', args: [CLAYMORE, true] });
});

test('the renderer tells Core which session is on screen, and null when the window loses focus', async () => {
  await f.window.locator('.side .item.compact[data-go]', { hasText: 'stretch-3f' }).click();
  await f.window.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(calls).toContainEqual({ method: 'setViewing', args: [STRETCH] });
  await f.window.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect.poll(async () => (await calls()).filter((c) => c.method === 'setViewing').at(-1)).toEqual({ method: 'setViewing', args: [null] });
});

test('notification settings list the 8 event types with the spec defaults, and a change is saved', async () => {
  await openSettings(f.window, 'Notifications');
  const v = f.window.locator('.nset');
  const expected: [string, string][] = [
    ['An agent is blocked on you', 'panel+sound'],
    ['An agent asked and went ahead', 'panel'],
    ['An update you asked for arrived', 'panel'],
    ['Reminders for unanswered asks', 'panel'],
    ['A workflow or agent failed', 'panel+sound'],
    ['A machine went offline or needs sign-in', 'panel'],
    ['A session finished its turn', 'badge'],
    ["A message you sent wasn't typed in", 'panel+sound']
  ];
  await expect(v.locator('select[data-event]')).toHaveCount(8);
  for (const [label, value] of expected) await expect(v.getByRole('combobox', { name: label })).toHaveValue(value);
  await expect(v.getByRole('combobox', { name: 'Reminder interval' })).toHaveValue('30');
  await expect(v.getByRole('combobox', { name: 'Most reminders per ask' })).toHaveValue('3');
  await expect(v).not.toContainText('Follow macOS Focus');
  await v.getByRole('combobox', { name: 'A session finished its turn' }).selectOption('panel');
  await expect.poll(calls).toContainEqual({ method: 'updateSettings', args: [{ notify: { delivery: { 'turn-finished': 'panel' } } }] });
  await v.getByRole('checkbox', { name: /Badge only between/ }).check();
  await expect.poll(calls).toContainEqual({ method: 'updateSettings', args: [{ notify: { quiet: { on: true } } }] });
});
