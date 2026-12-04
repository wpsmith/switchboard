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
  await expect(p.getByRole('button')).toHaveText(['', '', '×', '1025 is right', 'Use 2525', 'Reply', 'Open', 'Show in terminal']); // snooze, minimize, dismiss
  await expect.poll(() => sounds(), { timeout: 5000 }).toEqual(['/System/Library/Sounds/Sosumi.aiff']);
});

test('badge-only and muted deliveries open no panel', async () => {
  await notify({ event: 'info', sessionId: SONG, askId: null, title: 'song-7e', body: 'Working on it', options: [] });
  await f.window.evaluate((id) => (window as unknown as { inbox: { setMuted(id: string, m: boolean): Promise<void> } }).inbox.setMuted(id, true), SONG);
  await notify({ ...WENT_AHEAD, sessionId: SONG, askId: null, title: 'song-7e' });
  await notify(BLOCKED);
  await panelWith('claymore-b8');
  expect(panels()).toHaveLength(1);
  await expect.poll(() => sounds(), { timeout: 5000 }).toHaveLength(1);
});

// 2026-12-03: four identical "finished" panels stacked, seconds apart. The same turn's Finished twice, then the
// same words again from a looping agent, show one panel.
test('the same Finished raised again, and again with the same words, shows one panel', async () => {
  const done: NotifyRequest = { event: 'turn-finished', sessionId: SONG, askId: null, title: 'song-7e', heading: 'song-7e finished', body: 'The mail watch is running again and nothing has changed.', options: [] };
  await notify(done);
  await panelWith('The mail watch is running again');
  await notify(done);
  await notify({ ...done, heading: 'song-7e: mail watch restarted' });
  await new Promise((r) => setTimeout(r, 1000));
  expect(panels()).toHaveLength(1);
  await notify({ ...done, body: 'The smoke test passed.' });
  await panelWith('The smoke test passed.');
  expect(panels()).toHaveLength(2);
});

// "Badge only" is the Dock icon's count; Off adds nothing (spec 6.9). The menu bar count holds open asks either way.
test('badge only counts on the Dock icon while the window is away, off adds nothing, and coming back clears it', async () => {
  const badge = () => f.app.evaluate(({ app }) => app.dock?.getBadge() ?? '');
  const finished: NotifyRequest = { event: 'info', sessionId: SONG, askId: null, title: 'song-7e', body: 'Working on it', options: [] };
  expect(await (await f.app.browserWindow(f.window)).evaluate((w) => w.isFocused())).toBe(false); // a test window never takes focus
  await notify(finished); // badge only, by default
  await expect.poll(badge).toBe('1');
  await notify(finished);
  await expect.poll(badge).toBe('2');
  await f.window.evaluate(() => (window as unknown as { inbox: { updateSettings(p: object): Promise<void> } }).inbox.updateSettings({ notify: { delivery: { info: 'off' } } }));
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

// notify.stackAfterSec (spec 6.9, the deck, 2026-12-02): set to 1 s here, so the test needn't wait a minute.
test('after notify.stackAfterSec, panels that stay go into one deck at the bottom-right that opens into a column and shuts again', async () => {
  const settings = (p: object) => f.window.evaluate((p) => (window as unknown as { inbox: { updateSettings(p: object): Promise<void> } }).inbox.updateSettings(p), p);
  const bounds = (i: number) =>
    f.app.evaluate(({ BrowserWindow, screen }, key) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('panel.html') && x.webContents.getURL().includes(key));
      const a = screen.getPrimaryDisplay().workArea;
      return w && { ...w.getBounds(), bottom: a.y + a.height - 16, right: a.x + a.width - 16 };
    }, encodeURIComponent(`agent-${i}`));
  const hidden = (p: Page) => p.evaluate(() => document.documentElement.hasAttribute('data-hidden'));
  const rect = (p: Page, sel: string) => p.locator(sel).evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom }; }));
  await settings({ notify: { stackAfterSec: 1, delivery: { reminder: 'panel+sound' } } });
  const pages: Page[] = [];
  for (let i = 0; i < 4; i++) {
    await notify({ ...BLOCKED, askId: `s${i}`, title: `agent-${i}` });
    pages.push(await panelWith(`agent-${i}`));
  }
  const [, , two, top] = pages;

  // Shut: agent-3 on top, in full, its card at the bottom-right; the others behind it.
  await expect(top.getByRole('button', { name: 'Show 3 more notifications' })).toHaveText('+3', { timeout: 10_000 });
  await expect(top.getByRole('button', { name: 'Reply' })).toBeVisible();
  await expect(top.getByRole('button', { name: 'Show in terminal' })).toBeVisible();
  for (const p of pages.slice(0, 3)) await expect.poll(() => hidden(p)).toBe(true);
  expect(await hidden(top)).toBe(false);
  // Two edges peek out under its card, 9 px each, inset 10 and 20 px on both sides, and dimmer.
  const [card] = await rect(top, '.ntf');
  const edges = await rect(top, '.edge');
  expect(edges).toHaveLength(2);
  expect(edges.map((e) => [e.x - card.x, card.right - e.right, Math.round(e.bottom - card.bottom)])).toEqual([[10, 10, 9], [20, 20, 18]]);
  expect(await top.locator('.edge').evaluateAll((els) => els.map((e) => getComputedStyle(e).filter))).toEqual(['brightness(0.95)', 'brightness(0.9)']);
  await expect.poll(async () => { const b = (await bounds(3))!; return b.y + b.height === b.bottom && b.x + b.width === b.right; }).toBe(true);
  expect((await bounds(3))!.height).toBe(Math.round(edges[1].bottom) + 8); // the window ends 8 px under the last edge, room for its shadow

  // Open (a click on the edges): every card in a column, newest on top with Show less above it, the cards 8 px apart.
  await top.locator('.edge').first().click({ position: { x: 200, y: 19 } }); // its 9 px strip below the card; the rest is tucked under it
  await expect(top.getByRole('button', { name: 'Show less' })).toBeVisible();
  for (const p of pages) await expect.poll(() => hidden(p)).toBe(false);
  await expect(top.locator('.edge')).toHaveCount(0);
  await expect(top.locator('.count')).toHaveCount(0);
  await expect.poll(async () => { const b = (await bounds(0))!; return b.y + b.height === b.bottom; }).toBe(true);
  for (const i of [1, 2, 3]) {
    const below = (await bounds(i - 1))!, b = (await bounds(i))!;
    expect(b.y + b.height).toBe(below.y + 8);
    expect(b.x).toBe(below.x);
  }

  // Show less shuts it again.
  await top.getByRole('button', { name: 'Show less' }).click();
  for (const p of pages.slice(0, 3)) await expect.poll(() => hidden(p)).toBe(true);
  await expect(top.locator('.edge')).toHaveCount(2);
  await expect.poll(async () => { const b = (await bounds(3))!; return b.y + b.height === b.bottom; }).toBe(true);

  // Dismissing the top card brings the next one forward.
  await top.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect.poll(() => hidden(two)).toBe(false);
  await expect(two.getByRole('button', { name: 'Show 2 more notifications' })).toHaveText('+2');
  await expect(two.locator('.edge')).toHaveCount(2);
  await expect.poll(async () => { const b = (await bounds(2))!; return b.y + b.height === b.bottom; }).toBe(true);

  // A reminder for a stacked ask brings its card to the top, with its sound.
  await notify({ ...BLOCKED, event: 'reminder', askId: 's0', title: 'agent-0' });
  await expect.poll(() => hidden(pages[0])).toBe(false);
  await expect.poll(() => hidden(two)).toBe(true);
  await expect(pages[0].getByRole('button', { name: 'Show 2 more notifications' })).toBeVisible();
  await expect.poll(() => sounds()).toContain('/System/Library/Sounds/Glass.aiff');
});

test("the panel's app icon sits inside the card, inset, on the app-name line, clear of the header text", async () => {
  await notify(BLOCKED);
  const p = await panelWith('claymore-b8');
  await expect.poll(() => p.locator('.nic').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  // The card slides in (nin); measured mid-slide under load, the icon reads 31.99999 px wide, so wait for it to end.
  await p.evaluate(() => Promise.all(document.getAnimations().filter((a) => (a as CSSAnimation).animationName === 'nin').map((a) => a.finished)));
  const r = await p.evaluate(() => {
    const box = (sel: string) => { const b = document.querySelector(sel)!.getBoundingClientRect(); return { x: b.x, y: b.y, right: b.right, bottom: b.bottom, w: b.width, h: b.height }; };
    const textBox = (sel: string) => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(sel)!);
      const b = range.getBoundingClientRect();
      return { x: b.x, y: b.y, right: b.right, bottom: b.bottom };
    };
    return { card: box('.ntf'), icon: box('.ntf .nic'), app: textBox('.ntf .top .app'), when: textBox('.ntf .top .when'), title: textBox('.ntf .tt'), src: (document.querySelector('.ntf .nic') as HTMLImageElement).src };
  });
  expect(r.src).not.toContain('<path d="M3 11'); // the real app icon, not the old tray glyph
  expect([r.icon.w, r.icon.h]).toEqual([32, 32]);
  // Inside the card, inset by its padding.
  expect(r.icon.x - r.card.x).toBeGreaterThanOrEqual(10);
  expect(r.icon.y - r.card.y).toBeGreaterThanOrEqual(8);
  expect(r.icon.right).toBeLessThan(r.card.right);
  expect(r.icon.bottom).toBeLessThan(r.card.bottom);
  // The header text in its own column, with a gap; the icon's top on the app-name line.
  for (const t of [r.app, r.when, r.title]) expect(t.x - r.icon.right).toBeGreaterThanOrEqual(8);
  expect(r.app.y).toBeGreaterThanOrEqual(r.icon.y - 4);
  expect(r.app.y).toBeLessThan(r.icon.y + 8);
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

// The pause button: a panel that closes by itself stays while paused, and closes after what was left once resumed.
// The pointer is the real one (main polls the screen's), so this assumes it isn't over the bottom-right corner.
test('Pause closing keeps a Finished panel up past its countdown; Resume closing closes it after the time left', async () => {
  test.setTimeout(80_000);
  await notify({
    event: 'turn-finished', sessionId: STRETCH, askId: null, title: 'stretch-3f', heading: 'stretch-3f finished',
    body: 'The export now skips cancelled works. Waiting on the nightly import and on your OK to drop the old table.', options: []
  });
  const p = await panelWith('stretch-3f finished');
  const bar = p.locator('.countdown');
  const state = () => bar.evaluate((el) => getComputedStyle(el).animationPlayState);
  await expect.poll(state).toBe('running');
  await p.waitForTimeout(3000);
  await p.getByRole('button', { name: 'Pause closing' }).click();
  const resume = p.getByRole('button', { name: 'Resume closing' });
  await expect(resume).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(state).toBe('paused');
  fs.mkdirSync('/tmp/panel-pause-shots', { recursive: true });
  await p.locator('.ntf').screenshot({ path: '/tmp/panel-pause-shots/paused-finished.png' });
  await p.waitForTimeout(15_000); // past its 15 s countdown
  expect(p.isClosed()).toBe(false);
  await resume.click();
  await expect(p.getByRole('button', { name: 'Pause closing' })).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(state).toBe('running');
  const t0 = Date.now();
  await expect.poll(() => p.isClosed(), { timeout: 15_000 }).toBe(true);
  const took = Date.now() - t0;
  expect(took).toBeGreaterThan(8000); // about 12 s were left
  expect(took).toBeLessThan(14_000);
});

// Notification noise (2026-12-03): a turn that ends on an ask shows its Needs you panel, not a Finished one too.
test("a session's ask closes its Finished panel; another session's Finished stays", async () => {
  const done = (sessionId: string, title: string): NotifyRequest => ({
    event: 'turn-finished', sessionId, askId: null, title, heading: `${title} finished`, body: 'Waiting on your OK to drop the old table.', options: []
  });
  await notify(done(CLAYMORE, 'claymore-b8'));
  await notify(done(STRETCH, 'stretch-3f'));
  const mine = await panelWith('claymore-b8 finished');
  const other = await panelWith('stretch-3f finished');
  await notify(BLOCKED);
  await panelWith('Which SMTP port');
  await expect.poll(() => mine.isClosed()).toBe(true);
  expect(other.isClosed()).toBe(false);
  expect(panels()).toHaveLength(2);
});

test('a panel that stays has no pause button', async () => {
  await notify(BLOCKED);
  const p = await panelWith('claymore-b8');
  await expect(p.getByRole('button', { name: 'Dismiss notification' })).toBeVisible();
  await expect(p.getByRole('button', { name: 'Pause closing' })).toHaveCount(0);
});

test('the dismiss button closes the panel', async () => {
  await notify(BLOCKED);
  const p = await panelWith('claymore-b8');
  await p.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect.poll(() => p.isClosed()).toBe(true);
});

test('the session header bell opens its notifications menu, and shows a snooze with until when', async () => {
  await f.window.locator('.side .item.compact[data-go]', { hasText: 'claymore-b8' }).click();
  const bell = f.window.locator('.head .bell');
  await expect(bell).toHaveAccessibleName('Notifications for this session');
  await bell.click();
  await expect.poll(calls).toContainEqual({ method: 'showAgentMenu', args: [CLAYMORE, 'notify'] });
  const until = new Date(Date.now() + 3_600_000);
  await f.window.evaluate((u) => (window as unknown as { inbox: { updateSettings(p: object): Promise<void> } }).inbox.updateSettings({ notify: { snoozes: [{ agent: 'claymore-b8', until: u }] } }), until.toISOString());
  const hm = `${String(until.getHours()).padStart(2, '0')}:${String(until.getMinutes()).padStart(2, '0')}`;
  await expect(bell).toHaveText(`until ${hm}`);
  await expect(bell).toHaveAccessibleName(`Notifications for this session. Snoozed until ${hm}`);
});

test('the renderer tells Core which session is on screen, and null when the window loses focus', async () => {
  await f.window.locator('.side .item.compact[data-go]', { hasText: 'stretch-3f' }).click();
  await f.window.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(calls).toContainEqual({ method: 'setViewing', args: [STRETCH] });
  await f.window.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect.poll(async () => (await calls()).filter((c) => c.method === 'setViewing').at(-1)).toEqual({ method: 'setViewing', args: [null] });
});

test('notification settings list the 9 types with the defaults, and a change is saved', async () => {
  await openSettings(f.window, 'Notifications');
  const v = f.window.locator('.nset');
  const expected: [string, string][] = [
    ['Needs you', 'panel+sound'], ['Asked, carrying on', 'panel'], ['Finished', 'panel'], ['Update', 'panel'], ['Failed', 'panel+sound'],
    ['Informational', 'badge'], ['Reminder', 'panel'], ['Machine', 'panel'], ['Not sent', 'panel+sound']
  ];
  await expect(v.locator('select[data-event]')).toHaveCount(9);
  for (const [label, value] of expected) await expect(v.getByRole('combobox', { name: label, exact: true })).toHaveValue(value);
  await expect(v.getByRole('combobox', { name: 'Reminder interval' })).toHaveValue('30');
  await expect(v.getByRole('combobox', { name: 'Most reminders per ask' })).toHaveValue('3');
  await expect(v).not.toContainText('Follow macOS Focus');
  await v.getByRole('combobox', { name: 'Finished', exact: true }).selectOption('badge');
  await expect.poll(calls).toContainEqual({ method: 'updateSettings', args: [{ notify: { delivery: { 'turn-finished': 'badge' } } }] });
  await v.getByRole('checkbox', { name: 'Quiet hours on' }).check();
  await expect.poll(calls).toContainEqual({ method: 'updateSettings', args: [{ notify: { quiet: { on: true } } }] });
});
