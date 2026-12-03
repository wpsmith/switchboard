// Renderer core views (spec 6.11, prototype markers 2-5, 7, 11-16) on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for the real Core; the fixture holds the prototype's mock data.
// Fixture timestamps are absolute (2026-11-19), so no assertion depends on an exact age.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, launchFake, menuHookFile, type FakeApp } from './app';

const CLAYMORE = '5e550001-0000-4000-8000-000000000001';
const BASE = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const temps: string[] = [];
let f: FakeApp;

/** The core fixture with top-level fields replaced, written to a temp file. */
function fixtureWith(patch: Record<string, unknown>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-fixture-'));
  temps.push(dir);
  const file = path.join(dir, 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify({ ...BASE, ...patch }));
  return file;
}

type Call = { method: string; args: unknown[] };
const calls = () => f.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls());
const sessionRow = (name: string) => f.window.locator('.side .item.compact[data-go]', { hasText: name });

test.afterEach(async () => {
  await f?.close();
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

test('the sidebar lists what is waiting on you, oldest first', async () => {
  f = await launchFake();
  await expect(f.window.locator('.side .grp', { hasText: 'Waiting on you' })).toHaveText('Waiting on you (4)');
  await expect(f.window.locator('.side [data-ask] .snip')).toHaveText([
    'Which SMTP port should Mailpit use locally, 1025 or 2525?',
    'Should the permit export include cancelled works?',
    'Review the filters panel layouts in Lavish',
    'Which Jira project key should the epic links use, CUT or PCD?'
  ]);
  await expect(f.window.locator('.side')).not.toContainText('Model settings: rules only');
});

test('the title bar shows the version next to the app name', async () => {
  f = await launchFake(fixtureWith({ version: '9.8.7-dev' }));
  await expect(f.window.locator('.bar .title')).toHaveText('Switchboard');
  await expect(f.window.locator('.bar .ver')).toHaveText('9.8.7-dev');
  await expect(f.window.locator('.bar .ver')).toHaveAttribute('title', 'Switchboard version 9.8.7-dev');
});

test('clicking an ask opens its session with the ask pinned', async () => {
  f = await launchFake();
  await sessionRow('stretch-81').click();
  await expect(f.window.locator('.head .name')).toHaveText('stretch-81');
  await f.window.locator('.side [data-ask="a1"]').click();
  await expect(f.window.locator('.head .name')).toHaveText('claymore-b8');
  await expect(f.window.locator('#pin-a1')).toBeVisible();
  await expect(f.window.locator('#pin-a1')).toContainText('Which SMTP port should Mailpit use locally, 1025 or 2525?');
});

test('a quick answer sends the option for that ask', async () => {
  f = await launchFake();
  await f.window.locator('.side [data-ask="a1"]').click();
  await f.window.locator('#pin-a1').getByRole('button', { name: '1025 is right' }).click();
  await expect.poll(calls).toContainEqual({ method: 'send', args: [CLAYMORE, '1025 is right', 'a1'] });
});

test('a held send keeps the text in the composer and shows why', async () => {
  f = await launchFake(fixtureWith({ sendResult: { ok: false, held: 'menu-showing', detail: 'Claude is showing a menu' } }));
  await sessionRow('claymore-b8').click();
  const box = f.window.getByRole('textbox', { name: 'Message claymore-b8' });
  await box.fill('hello there');
  await box.press('Enter');
  await expect(f.window.locator('.compose')).toContainText('Claude is showing a menu');
  await expect(box).toHaveValue('hello there');
  await expect.poll(calls, { timeout: 5000 }).toContainEqual({ method: 'send', args: [CLAYMORE, 'hello there'] });
});

// Task 22b: composer is a textarea (ruling 28)
test('composer is a textarea that sends multi-line text, Shift+Enter adds a newline', async () => {
  f = await launchFake();
  await sessionRow('claymore-b8').click();
  const box = f.window.getByRole('textbox', { name: 'Message claymore-b8' });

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
  await expect.poll(calls).toContainEqual({ method: 'send', args: [CLAYMORE, 'line one\nline two'] });
});

// Task 31 (spec 6.5 "The composer" and "Images").
const STRETCH_81 = '5e550007-0000-4000-8000-000000000007';
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
type Inbox = { inbox: Record<string, unknown> };

/** Pastes or drops a PNG file on `selector`, the way Chromium delivers one from the clipboard or Finder (no system clipboard). */
const giveImage = (selector: string, how: 'paste' | 'drop', name = 'shot.png') =>
  f.window.evaluate(([sel, how, b64, name]) => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name, { type: 'image/png' }));
    const init = { bubbles: true, cancelable: true };
    document.querySelector(sel)!.dispatchEvent(how === 'paste' ? new ClipboardEvent('paste', { ...init, clipboardData: dt }) : new DragEvent('drop', { ...init, dataTransfer: dt }));
  }, [selector, how, PNG_B64, name] as const);

test('the composer is a full-width box in the app font, with no resize handle and a hint', async () => {
  f = await launchFake();
  await sessionRow('claymore-b8').click();
  const box = f.window.getByRole('textbox', { name: 'Message claymore-b8' });
  const style = await box.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { font: cs.fontFamily, body: getComputedStyle(document.body).fontFamily, resize: cs.resize };
  });
  expect(style.font).toBe(style.body);
  expect(style.font).not.toMatch(/mono/i);
  expect(style.resize).toBe('none');
  const [bw, cw] = [(await box.boundingBox())!.width, (await f.window.locator('.compose').boundingBox())!.width];
  expect(bw).toBeGreaterThan(cw * 0.7);
  await expect(f.window.locator('.compose')).toContainText('Enter to send, Shift+Enter for a new line');
});

test('the composer grows with wrapped text up to 8 lines, then scrolls', async () => {
  f = await launchFake();
  await sessionRow('claymore-b8').click();
  const box = f.window.getByRole('textbox', { name: 'Message claymore-b8' });
  const measure = () =>
    box.evaluate((el: HTMLTextAreaElement) => {
      const cs = getComputedStyle(el);
      const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
      return { lines: Math.round((el.clientHeight - pad) / parseFloat(cs.lineHeight)), scrolls: el.scrollHeight > el.clientHeight + 1 };
    });
  await box.fill('x');
  expect(await measure()).toEqual({ lines: 1, scrolls: false });
  await box.fill('a long line that wraps '.repeat(12)); // no newline in it
  const wrapped = await measure();
  expect(wrapped.lines).toBeGreaterThan(1);
  expect(wrapped.scrolls).toBe(false);
  await box.fill(Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n'));
  expect(await measure()).toEqual({ lines: 8, scrolls: true });
});

test('a pasted image shows as a thumbnail and is sent with the text, then the thumbnails clear', async () => {
  f = await launchFake();
  await sessionRow('claymore-b8').click();
  const box = f.window.getByRole('textbox', { name: 'Message claymore-b8' });
  await giveImage('#cin', 'paste');
  await expect(f.window.locator('.compose .thumbs img')).toHaveCount(1);
  await expect(f.window.locator('.compose .thumbs')).toBeVisible();
  await box.fill('what is this?');
  await box.press('Enter');
  await expect
    .poll(async () => (await calls()).find((c) => c.method === 'send')?.args)
    .toEqual([CLAYMORE, 'what is this?', undefined, [{ name: 'shot.png', mime: 'image/png', dataBase64: PNG_B64 }]]);
  await expect(f.window.locator('.compose .thumbs img')).toHaveCount(0);
  await expect(box).toHaveValue('');
});

test('a dropped image can be removed again before sending', async () => {
  f = await launchFake();
  await sessionRow('claymore-b8').click();
  await giveImage('.compose', 'drop', 'drop.png');
  await expect(f.window.locator('.compose .thumbs img')).toHaveCount(1);
  await f.window.getByRole('button', { name: 'Remove drop.png' }).click();
  await expect(f.window.locator('.compose .thumbs img')).toHaveCount(0);
});

test('the attach button picks images from a file picker', async () => {
  f = await launchFake();
  await sessionRow('claymore-b8').click();
  await expect(f.window.locator('.compose input[type=file]')).toHaveAttribute('accept', 'image/*');
  const [chooser] = await Promise.all([f.window.waitForEvent('filechooser'), f.window.getByRole('button', { name: 'Attach image' }).click()]);
  await chooser.setFiles({ name: 'picked.png', mimeType: 'image/png', buffer: Buffer.from(PNG_B64, 'base64') });
  await expect(f.window.getByRole('button', { name: 'Remove picked.png' })).toBeVisible();
});

test('a session outside tmux and herdr has no composer, only a notice with what to do', async () => {
  f = await launchFake();
  await sessionRow('stretch-81').click();
  await expect(f.window.locator('.compose .readonly')).toContainText(
    "Read-only. This session isn't running in tmux or herdr, so the app can't type into it. Restart it with your claude function to reply from here."
  );
  await expect(f.window.locator('.compose textarea')).toHaveCount(0);
  await expect(f.window.locator('.compose').getByRole('button', { name: 'Send' })).toHaveCount(0);
  await expect(f.window.locator('.head .via')).toHaveText('Not in tmux or herdr');

  await f.window.locator('.compose').getByRole('button', { name: 'Show in terminal' }).click();
  await expect.poll(calls).toContainEqual({ method: 'focusTerminal', args: [STRETCH_81] });

  // Stands in for the system clipboard, so the test never overwrites the user's.
  await f.window.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => void ((window as unknown as { copied: string }).copied = t) } }));
  const copy = f.window.locator('.compose').getByRole('button', { name: 'Copy resume command' });
  await copy.click();
  await expect.poll(() => f.window.evaluate(() => (window as unknown as { copied?: string }).copied)).toBe(
    `cd /Users/me/Projects/work/stretch-new && claude --resume ${STRETCH_81}`
  );
  await expect(f.window.locator('.compose')).toContainText('Copied');
});

/** The core fixture plus a remote machine `devbox` in `state`, with one tmux session on it. */
function offlineFixture(state: 'signed-out' | 'unreachable' | 'connected'): string {
  const s7 = BASE.sessions.find((s: { id: string }) => s.id === STRETCH_81);
  return fixtureWith({
    machines: [...BASE.machines, { id: 'devbox', label: 'devbox', state, since: BASE.machines[0].since, enabled: true }],
    sessions: [...BASE.sessions, { ...s7, id: '5e550008-0000-4000-8000-000000000008', machine: 'devbox', name: 'remote-api', target: { kind: 'tmux', machine: 'devbox', pane: '%1', label: 'api:0' } }]
  });
}
const hasCheckMachine = () => f.window.evaluate(() => typeof (window as unknown as Inbox).inbox.checkMachine === 'function');

test('a session on a signed-out machine has no composer; Sign in to AWS opens the sign-in confirmation', async () => {
  f = await launchFake(offlineFixture('signed-out'));
  await sessionRow('remote-api').click();
  await expect(f.window.locator('.compose .readonly')).toContainText('devbox is signed out');
  await expect(f.window.locator('.compose textarea')).toHaveCount(0);
  // "Check again" needs CoreApi.checkMachine (Task 29a); without it the button is hidden.
  await expect(f.window.locator('.compose').getByRole('button', { name: 'Check again' })).toHaveCount((await hasCheckMachine()) ? 1 : 0);
  await f.window.locator('.compose').getByRole('button', { name: 'Sign in to AWS' }).click();
  await expect(f.window.locator('#main').getByRole('button', { name: 'Sign in to AWS', exact: true })).toBeVisible();
});

test('a session on an unreachable machine says so, with no sign-in button', async () => {
  f = await launchFake(offlineFixture('unreachable'));
  await sessionRow('remote-api').click();
  await expect(f.window.locator('.compose .readonly')).toContainText('devbox is unreachable');
  await expect(f.window.locator('.compose textarea')).toHaveCount(0);
  await expect(f.window.locator('.compose').getByRole('button', { name: 'Sign in to AWS' })).toHaveCount(0);
  const check = f.window.locator('.compose').getByRole('button', { name: 'Check again' });
  if (!(await hasCheckMachine())) return expect(check).toHaveCount(0);
  await check.click();
  await expect.poll(calls).toContainEqual({ method: 'checkMachine', args: ['devbox'] });
});

test('a half-typed reply survives its machine dropping off and coming back (the composer rebuilding)', async () => {
  f = await launchFake(offlineFixture('connected'));
  await sessionRow('remote-api').click();
  const box = f.window.locator('.compose textarea');
  await box.fill('half a reply, $not "sent" yet');
  // Core pushes a new snapshot each time the machine's state changes.
  const push = (state: string) => f.app.evaluate(async ({ BrowserWindow }, state) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    const s = await wc.executeJavaScript('window.inbox.getSnapshot()');
    wc.send('inbox:onSnapshot', { ...s, machines: s.machines.map((m: { id: string }) => (m.id === 'devbox' ? { ...m, state } : m)) });
  }, state);
  await push('unreachable');
  await expect(f.window.locator('.compose .readonly')).toContainText('devbox is unreachable');
  await push('connected');
  await expect(box).toHaveValue('half a reply, $not "sent" yet');
});

test('the session header shows the folder on a second line', async () => {
  f = await launchFake();
  await sessionRow('claymore-b8').click();
  const name = f.window.locator('.head .name'), folder = f.window.locator('.head .path');
  await expect(folder).toHaveText('~/Projects/security/Claymore');
  await expect(f.window.locator('.head .via')).toHaveText('Replies go to tmux pane claymore:1');
  const [n, p] = [await name.boundingBox(), await folder.boundingBox()];
  expect(p!.y).toBeGreaterThanOrEqual(n!.y + n!.height - 1);
});

test('the thread shows messages, tool runs and the ask marker', async () => {
  f = await launchFake();
  await sessionRow('claymore-b8').click();
  const msgs = f.window.locator('.msgs');
  await expect(msgs.locator('.tools').first()).toHaveText('Ran 6 tools: Edit ×3, Bash ×2, Read');
  await expect(msgs.locator('.m.asked .tag.open')).toHaveText('Waiting on you');
  await expect(msgs).toContainText('Mail tests pass on 1025. Next is the upload size limit.');
});

test('stage 5 is hidden: no Agents tab, workflow cards or agent rows (spec 6.11, markers 21-25)', async () => {
  f = await launchFake();
  await expect(f.window.locator('.head .name')).not.toBeEmpty();
  await expect(f.window.getByText(/^Agents\b/)).toHaveCount(0);
  await expect(f.window.getByText(/Workflow/)).toHaveCount(0);
});

test('the title bar carries the Switchboard mark', async () => {
  f = await launchFake();
  await expect(f.window.locator('.bar svg.mark')).toBeVisible();
  expect(await f.window.locator('.bar svg.mark').boundingBox()).toMatchObject({ width: 18, height: 18 });
  await expect(f.window.locator('.bar .title')).toHaveText('Switchboard');
});

test('rules-only ask detection is shown in the sidebar footer', async () => {
  f = await launchFake(fixtureWith({ classifierStatus: 'rules-only' }));
  await expect(f.window.locator('.side')).toContainText('Model settings: rules only');
});

test('picking an ask in the menu bar opens the app on it', async () => {
  const hook = menuHookFile();
  temps.push(path.dirname(hook));
  f = await launchFake(FIXTURE, ['-r', hook]);
  await expect(f.window.locator('.side .grp', { hasText: 'Waiting on you' })).toBeVisible();
  await expect.poll(() => f.app.evaluate(() => !!(globalThis as { __trayMenu?: unknown }).__trayMenu)).toBe(true);
  await f.app.evaluate(() => {
    type Item = { label: string; click(): void };
    const items = (globalThis as unknown as { __trayMenu: { items: Item[] } }).__trayMenu.items;
    items.find((i) => i.label.startsWith('product-cutlass-dashboard:'))!.click();
  });
  await expect(f.window.locator('.head .name')).toHaveText('product-cutlass-dashboard');
  await expect(f.window.locator('#pin-a3')).toBeVisible();
});

test('a failing snapshot or thread fetch leaves no unhandled rejection', async () => {
  f = await launchFake();
  await expect(f.window.locator('.head .name')).not.toBeEmpty();
  const errors: string[] = [];
  f.window.on('pageerror', (e) => errors.push(e.message));
  await f.app.evaluate(({ ipcMain, BrowserWindow }, base) => {
    for (const ch of ['inbox:getThread', 'inbox:getSnapshot']) {
      ipcMain.removeHandler(ch);
      ipcMain.handle(ch, () => Promise.reject(new Error(`${ch} failed`)));
    }
    // Newer activity everywhere: the open thread refetches and every other session counts its unread.
    const sessions = base.sessions.map((s: { lastActivity: number }) => ({ ...s, lastActivity: s.lastActivity + 60_000 }));
    BrowserWindow.getAllWindows()[0].webContents.send('inbox:onSnapshot', { ...base, sessions });
  }, BASE);
  await f.window.reload(); // the startup getSnapshot fails too
  await f.window.waitForLoadState('load');
  await f.window.evaluate(() => new Promise((r) => setTimeout(r, 500)));
  expect(errors).toEqual([]);
});

test('the sidebar footer shows import progress while the first-launch import runs (Ruling 33)', async () => {
  f = await launchFake(fixtureWith({ importing: { done: 3, total: 12 } }));
  await expect(f.window.locator('.side .importing')).toHaveText('Importing history… 3 of 12 files');
});

test('no import progress line once the import is done', async () => {
  f = await launchFake();
  await expect(f.window.locator('.side .grp', { hasText: 'Waiting on you' })).toBeVisible();
  await expect(f.window.locator('.side')).not.toContainText('Importing history');
});

test('a sidebar section collapses and expands from its header, and sections are divided by a bar', async () => {
  f = await launchFake();
  const head = f.window.locator('.side .grp', { hasText: 'Waiting on you' });
  const asks = f.window.locator('.side .item[data-ask]');
  await expect(asks).toHaveCount(4);
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  await head.click();
  await expect(asks).toHaveCount(0);
  await expect(head).toHaveAttribute('aria-expanded', 'false');
  await expect(head, 'the count stays on a collapsed header').toHaveText('Waiting on you (4)');
  await expect(sessionRow('claymore'), 'other sections stay open').toBeVisible();
  await head.press('Enter');
  await expect(asks).toHaveCount(4);
  const bars = await f.window.locator('.side .grp').evaluateAll((els) => els.map((e) => getComputedStyle(e).borderTopStyle));
  expect(bars[0], 'no bar above the first section').toBe('none');
  expect(bars.slice(1).every((b) => b === 'solid'), 'a bar above every other section').toBe(true);
});

test('a collapsed section shows how many items it holds', async () => {
  f = await launchFake();
  const mac = f.window.locator('.side .grp', { hasText: 'This Mac' });
  const rows = await f.window.locator('.side .item.compact[data-go]').count();
  await expect(mac.locator('.cnt'), 'no count while open').toHaveCount(0);
  await mac.click();
  await expect(mac.locator('.cnt')).toHaveText(String(rows));
  await expect(mac.locator('.cnt')).toHaveAttribute('aria-label', `${rows} items`);
  const waiting = f.window.locator('.side .grp', { hasText: 'Waiting on you' });
  await waiting.click();
  await expect(waiting.locator('.cnt'), 'a header that already counts gets no second number').toHaveCount(0);
  await mac.click();
  await expect(mac.locator('.cnt')).toHaveCount(0);
});
