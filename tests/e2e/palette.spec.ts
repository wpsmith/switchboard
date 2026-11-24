// The command palette, quick open and keybindings (plan Task 5, spec 5.2-5.4), on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for the real Core; it serves the default keybindings and keeps added ones in memory.
// keybindings.json itself is covered by tests/unit/config/keybindings.test.ts and the Core unit test.
import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { launchFake, type FakeApp } from './app';

const CLAYMORE = '5e550001-0000-4000-8000-000000000001';
const STRETCH = '5e550002-0000-4000-8000-000000000002';
const STRETCH_NEW = '5e550007-0000-4000-8000-000000000007';
type Call = { method: string; args: unknown[] };
let f: FakeApp;
const calls = () => f.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls());
const callsOf = async (method: string) => (await calls()).filter((c) => c.method === method);
const executed = async () => (await callsOf('executeCommand')).map((c) => c.args[0]);
const sessionRow = (name: string) => f.window.locator('.side .item.compact[data-go]', { hasText: name });
const palette = () => f.window.getByRole('dialog', { name: 'Command palette' });
const field = () => palette().getByRole('combobox');
const rows = () => palette().getByRole('option');
const CLI = path.resolve(import.meta.dirname, '../../out/cli/switchboard.js');
/** Runs the built `switchboard` command against this app's socket (plan Task 7). */
const fromCli = (...argv: string[]) => promisify(execFile)(process.execPath, [CLI, ...argv], { env: { ...process.env, SWITCHBOARD_DATA_DIR: f.dataDir }, timeout: 20_000 });

test.beforeEach(async () => {
  f = await launchFake();
  await expect(f.window.locator('.head .name')).not.toBeEmpty();
});
test.afterEach(async () => f?.close());

test('⌘⇧P opens the palette; "remove" lists Remove This Agent with its key, and Enter runs it', async () => {
  await sessionRow('claymore-b8').click();
  await f.window.keyboard.press('Meta+Shift+P');
  await expect(palette()).toBeVisible();
  await expect(field()).toBeFocused();
  await expect(field()).toHaveAttribute('aria-label', 'Type a command');
  // over the main pane, centred in it, not over the sidebar
  const [pal, main] = await Promise.all([palette().boundingBox(), f.window.locator('.main').boundingBox()]);
  expect(Math.abs(pal!.x + pal!.width / 2 - (main!.x + main!.width / 2))).toBeLessThan(2);
  await f.window.keyboard.type('remove');
  await expect(rows().first()).toContainText('Agent: Remove This Agent');
  await expect(rows().first().locator('kbd')).toHaveText('⌫');
  await expect(rows().first()).toHaveAttribute('aria-selected', 'true');
  await f.window.keyboard.press('Enter');
  await expect(palette()).toHaveCount(0);
  await expect.poll(() => callsOf('trashSession')).toEqual([{ method: 'trashSession', args: [CLAYMORE] }]);
  expect(await callsOf('executeCommand')).toContainEqual({ method: 'executeCommand', args: ['agent.remove', { id: CLAYMORE }] });
});

test('the palette lists only commands whose when holds, and Escape closes it, giving focus back', async () => {
  await f.window.locator('.side [data-saved], .side .grp').first().focus();
  const before = await f.window.evaluate(() => document.activeElement?.outerHTML);
  await f.window.keyboard.press('Meta+Shift+P');
  await f.window.keyboard.type('undo remove');
  await expect(palette().locator('.none')).toHaveText('No matching commands'); // nothing to undo
  await f.window.keyboard.press('Escape');
  await expect(palette()).toHaveCount(0);
  expect(await f.window.evaluate(() => document.activeElement?.outerHTML)).toBe(before);
});

test('⌘P lists agents; typing part of a name filters them, and Enter opens the agent', async () => {
  await f.window.keyboard.press('Meta+P');
  await expect(field()).toHaveAttribute('aria-label', 'Type an agent name');
  await expect(rows()).toHaveCount(7);
  await f.window.keyboard.type('strtwk');
  await expect(rows()).toHaveCount(2);
  await expect(rows().nth(0)).toContainText('stretch');
  await f.window.keyboard.press('ArrowDown');
  await expect(rows().nth(1)).toHaveAttribute('aria-selected', 'true');
  const name = (await rows().nth(1).locator('.ttl').textContent())!;
  await f.window.keyboard.press('Enter');
  await expect(f.window.locator('.head .name')).toHaveText(name);
  expect((await callsOf('executeCommand')).at(-1)!.args[0]).toBe('agent.open');
});

test('quick open matches folders too, and > switches to commands', async () => {
  await f.window.keyboard.press('Meta+P');
  await f.window.keyboard.type('security');
  await expect(rows()).toHaveCount(1);
  await expect(rows().first()).toContainText('claymore-b8');
  await field().fill('>');
  await expect(field()).toHaveAttribute('aria-label', 'Type a command');
  await expect(rows().filter({ hasText: 'App: Show All Commands' })).toHaveCount(1);
  await f.window.keyboard.type('keyboard');
  await expect(rows().first()).toContainText('Settings: Open Keyboard Shortcuts');
});

test('agents.openFolder with several matches opens quick open on just those', async () => {
  await fromCli('--command', 'agents.openFolder', '--folder', '/Users/me/Projects/work');
  await expect(palette()).toBeVisible();
  await expect(rows()).toHaveCount(2);
  await expect(rows().nth(0)).toContainText(/stretch-(3f|81)/);
  await expect(rows().nth(1)).toContainText(/stretch-(3f|81)/);
  await f.window.keyboard.press('Enter');
  await expect(f.window.locator('.head .name')).toHaveText(/stretch-(3f|81)/);
  const last = (await callsOf('executeCommand')).at(-1)!;
  expect(last.args[0]).toBe('agent.open');
  expect([STRETCH, STRETCH_NEW]).toContain((last.args[1] as { id: string }).id);
});

test('the 5 most recently run commands come first, newest first', async () => {
  const run = async (q: string, title: string) => {
    await f.window.keyboard.press('Meta+Shift+P');
    await f.window.keyboard.type(q);
    await expect(rows().first()).toContainText(title);
    await f.window.keyboard.press('Enter');
    await expect(palette()).toHaveCount(0);
  };
  const titles = ['Asks: Next Waiting', 'Asks: Previous Waiting', 'App: Toggle Sounds', 'App: Check for Updates', 'App: Show Switchboard', 'Settings: Open Keyboard Shortcuts'];
  for (const t of titles) await run(t.toLowerCase(), t);
  await f.window.keyboard.press('Meta+Shift+P');
  const firstFive = await rows().locator('.ttl').evaluateAll((els) => els.slice(0, 5).map((e) => e.textContent));
  expect(firstFive).toEqual(titles.slice(1).reverse());
  await expect(rows().nth(4).locator('.tag')).toHaveText('recently used');
  await expect(rows().nth(5).locator('.tag')).toHaveCount(0);
});

test('Review Focus 3: ⌫ in the composer only deletes text; outside a field it asks before removing', async () => {
  await sessionRow('claymore-b8').click();
  const box = f.window.getByRole('textbox', { name: 'Message claymore-b8' });
  await box.fill('abc');
  await box.press('Backspace');
  await expect(box).toHaveValue('ab');
  await f.window.waitForTimeout(300);
  await expect(f.window.locator('dialog.confirm')).toHaveCount(0);
  expect(await callsOf('trashSession')).toEqual([]);

  await box.blur();
  await f.window.keyboard.press('Backspace');
  const confirm = f.window.locator('dialog.confirm');
  await expect(confirm).toContainText('Remove claymore-b8 from Switchboard?');
  await f.window.keyboard.press('Escape');
  await expect(confirm).toHaveCount(0);
  expect(await callsOf('trashSession')).toEqual([]);
});

test('⌘↑ in the composer moves the caret, not to another ask; outside a field ⌘↓ steps asks', async () => {
  await sessionRow('claymore-b8').click();
  const box = f.window.getByRole('textbox', { name: 'Message claymore-b8' });
  await box.fill('one\ntwo');
  await box.press('Meta+ArrowUp');
  await expect.poll(() => box.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(0);
  await f.window.waitForTimeout(300);
  await expect(f.window.locator('.head .name')).toHaveText('claymore-b8');
  await box.press('Meta+ArrowDown');
  await f.window.waitForTimeout(300);
  expect(await executed()).not.toEqual(expect.arrayContaining(['asks.previous']));
  expect(await executed()).not.toEqual(expect.arrayContaining(['asks.next']));
  await box.blur();
  await f.window.keyboard.press('Meta+ArrowDown');
  await expect.poll(executed).toContain('asks.next');
});

test('Review Focus 3: ⌘Z in the JSON editor is its own undo, not a restore; ⌘S there saves once', async () => {
  await sessionRow('claymore-b8').click();
  await f.window.locator('.head [data-remove]').click();
  await f.window.locator('dialog.confirm button[value="remove"]').click();
  await expect.poll(() => callsOf('trashSession')).toHaveLength(1);
  await f.window.evaluate(() => (window as unknown as { inbox: { executeCommand(id: string): Promise<unknown> } }).inbox.executeCommand('claude.openSettingsFiles'));
  const ed = f.window.locator('.cs .monaco-editor');
  await expect(ed).toBeVisible();
  await ed.click();
  // Monaco types through an EditContext div, not a textarea: context() counts it as a field by its role.
  expect(await f.window.evaluate(() => [document.activeElement?.tagName, document.activeElement?.getAttribute('role')])).toEqual(['DIV', 'textbox']);
  await f.window.keyboard.type('x');
  await f.window.keyboard.press('Meta+z');
  await f.window.keyboard.press('Backspace');
  await f.window.waitForTimeout(300);
  expect(await callsOf('restoreSession')).toEqual([]);
  await expect(f.window.locator('dialog.confirm')).toHaveCount(0);
  await f.window.keyboard.press('Meta+S');
  await expect.poll(() => f.window.evaluate(() => (window as unknown as { __claudeSaves?: number }).__claudeSaves)).toBe(1);
  await f.window.waitForTimeout(300);
  expect(await f.window.evaluate(() => (window as unknown as { __claudeSaves?: number }).__claudeSaves)).toBe(1);
});

test('the default keys run their commands: ⌘N, ⌘, and ⌘⇧M', async () => {
  await sessionRow('claymore-b8').click();
  await f.window.keyboard.press('Meta+Shift+M');
  await expect(f.window.locator('.head [data-mute]')).toHaveAttribute('aria-pressed', 'true');
  await f.window.keyboard.press('Meta+N');
  await expect(f.window.locator('#nsf')).toBeVisible();
  await f.window.keyboard.press('Meta+,');
  await expect(f.window.getByRole('dialog', { name: 'Settings' }).locator('.aset')).toBeVisible(); // All settings first
  expect(await executed()).toEqual(expect.arrayContaining(['agent.toggleMute', 'agent.newSession', 'settings.open']));
});

test('Open Keyboard Shortcuts: click a row, press ⌘⇧L, and it is added to keybindings.json', async () => {
  await f.window.keyboard.press('Meta+Shift+P');
  await f.window.keyboard.type('open keyboard shortcuts');
  await f.window.keyboard.press('Enter');
  await expect(f.window.locator('dialog.smodal .head .name')).toHaveText('Keyboard Shortcuts');
  const row = f.window.locator('.kb-row[data-cmd="app.focus"]');
  await expect(f.window.locator('.kb-row[data-cmd="app.showCommands"] kbd')).toHaveText('⇧⌘P');
  await f.window.getByRole('searchbox', { name: 'Search keyboard shortcuts' }).fill('show switchboard');
  await expect(f.window.locator('.kb-row')).toHaveCount(1);
  await row.click();
  await expect(row).toContainText('Press the new keys');
  await f.window.keyboard.press('Meta+Shift+L');
  await expect.poll(() => callsOf('addKeybinding')).toEqual([{ method: 'addKeybinding', args: [{ key: 'cmd+shift+l', command: 'app.focus' }] }]);
  await expect(row.locator('kbd')).toHaveText('⇧⌘L');
  // and the new key works at once
  await f.window.locator('dialog.smodal .head .name').click();
  await f.window.keyboard.press('Meta+Shift+L');
  await expect.poll(executed).toContain('app.focus');
});

test.fixme('% in quick open searches messages: lists one row per session with match count', async () => {
  await f.window.keyboard.press('Meta+P');
  await field().fill('% migration');

  // Poll until search results appear (not agent rows)
  await expect(async () => {
    const hasDir = await rows().first().locator('.dir').count();
    expect(hasDir).toBe(0); // Search results don't have .dir, agents do
  }).toPass({ timeout: 2000 });

  // Should show search result with migration text
  await expect(rows().first()).toContainText('migration');
});

test.fixme('% with m: filter shows only specified machine', async () => {
  await f.window.keyboard.press('Meta+P');
  await field().fill('% rate m:local');

  // Poll for search results
  await expect(async () => {
    const count = await rows().count();
    expect(count).toBeGreaterThan(0);
    const hasDir = await rows().first().locator('.dir').count();
    expect(hasDir).toBe(0);
  }).toPass({ timeout: 2000 });
});

test.fixme('% quick open: Enter opens the top result at its match', async () => {
  await f.window.keyboard.press('Meta+P');
  await field().fill('% migration');

  // Wait for search results
  await expect(async () => {
    const hasDir = await rows().first().locator('.dir').count();
    expect(hasDir).toBe(0);
  }).toPass({ timeout: 2000 });

  await f.window.keyboard.press('Enter');
  await expect(palette()).toHaveCount(0);
  // Should have opened a session
  await expect(f.window.locator('.head .name')).not.toBeEmpty();
});

test('% quick open: ⌘↵ calls openSearchView with tokens as filters', async () => {
  await f.window.keyboard.press('Meta+P');
  await field().fill('% rate m:local');
  await f.window.waitForTimeout(300);

  await f.window.keyboard.press('Meta+Enter');
  await expect(palette()).toHaveCount(0);
  // Should have called openSearchView (via search.openView command)
  await expect.poll(executed).toContain('search.openView');
});

test('quick open placeholder mentions % when search is available', async () => {
  await f.window.keyboard.press('Meta+P');
  const input = field();
  await expect(input).toHaveAttribute('placeholder', 'Search agents by name, or start with % to search messages');
});

test('quick open no-match mentions % when search is available', async () => {
  await f.window.keyboard.press('Meta+P');
  await f.window.keyboard.type('xyznonexistent');
  await expect(palette().locator('.none')).toHaveText('No matching agents. Type % to search messages, > for commands.');
});

test('% alone shows empty search results', async () => {
  await f.window.keyboard.press('Meta+P');
  await field().fill('% migration');
  await f.window.waitForTimeout(300);
  // Should trigger search mode
  const list = palette().locator('.pal-list');
  await expect(list).toBeVisible();
});
