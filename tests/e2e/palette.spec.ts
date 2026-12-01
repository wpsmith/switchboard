// The command palette, quick open and keybindings (plan Task 5, spec 5.2-5.4), on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for the real Core; it serves the default keybindings and keeps added ones in memory.
// keybindings.json itself is covered by tests/unit/config/keybindings.test.ts and the Core unit test.
import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import os from 'node:os';
import { FIXTURE, launchFake, type FakeApp } from './app';
import type { Session, Snapshot, ThreadItem } from '../../src/shared/types';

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

// A test tagged @messages runs on messagesFixture().
test.beforeEach(async ({}, info) => {
  f = await (info.tags.includes('@messages') ? launchFake(messagesFixture()) : launchFake());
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
  await expect(field()).toBeFocused();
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
  await f.window.keyboard.type('strtch');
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
  await expect(field()).toBeFocused();
  await f.window.keyboard.type('security');
  await expect(rows()).toHaveCount(1);
  await expect(rows().first()).toContainText('claymore-b8');
  await field().fill('>');
  await expect(field()).toHaveAttribute('aria-label', 'Type a command');
  await expect(rows().filter({ hasText: 'App: Show All Commands' })).toHaveCount(1);
  await f.window.keyboard.type('keyboard');
  await expect(rows().first()).toContainText('Settings: Open Keyboard Shortcuts');
});

/**
 * Holds main's answers to executeCommand and listCommands until the returned release(), as a busy Mac's main
 * process does. executeCommand then does what the registry does with a renderer command: sends it back.
 */
async function holdMain(): Promise<() => Promise<void>> {
  const cmds = await f.window.evaluate(() => (window as unknown as { inbox: { listCommands(): Promise<unknown[]> } }).inbox.listCommands());
  await f.app.evaluate(({ ipcMain, BrowserWindow }, cmds) => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    (globalThis as unknown as { __release(): void }).__release = open;
    for (const ch of ['inbox:listCommands', 'inbox:executeCommand']) ipcMain.removeHandler(ch);
    ipcMain.handle('inbox:listCommands', () => gate.then(() => cmds));
    ipcMain.handle('inbox:executeCommand', (_e, id: string, args: unknown) => gate.then(() => {
      BrowserWindow.getAllWindows()[0]!.webContents.send('inbox:runCommand', { id, args });
      return { ok: true };
    }));
  }, cmds);
  return () => f.app.evaluate(() => (globalThis as unknown as { __release(): void }).__release());
}

test('keys typed straight after ⌘P or ⌘⇧P land in the field while main is slow to answer', async () => {
  let release = await holdMain();
  await f.window.keyboard.press('Meta+P');
  await f.window.keyboard.type('security');
  await release();
  await expect(field()).toHaveValue('security');
  await expect(rows()).toHaveCount(1);
  await expect(rows().first()).toContainText('claymore-b8');
  await f.window.keyboard.press('Escape');

  release = await holdMain();
  await f.window.keyboard.press('Meta+Shift+P');
  await f.window.keyboard.type('open keyboard shortcuts');
  await expect(field()).toHaveValue('>open keyboard shortcuts');
  await expect(rows()).toHaveCount(0); // no commands yet, and no "No matching commands" either
  await expect(palette().locator('.none')).toHaveCount(0);
  await f.window.keyboard.press('Enter'); // before they arrive: it runs the top row once they do
  await release();
  await expect(f.window.locator('dialog.smodal .head .name')).toHaveText('Keyboard Shortcuts');
});

test('when main fails to list the commands, > says so, Enter runs nothing, and nothing is left unhandled', async () => {
  const errors: string[] = [];
  f.window.on('pageerror', (e) => errors.push(e.message));
  await f.app.evaluate(({ ipcMain }) => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    (globalThis as unknown as { __release(): void }).__release = open;
    ipcMain.removeHandler('inbox:listCommands');
    ipcMain.handle('inbox:listCommands', () => gate.then(() => Promise.reject(new Error('listCommands failed'))));
  });
  const release = () => f.app.evaluate(() => (globalThis as unknown as { __release(): void }).__release());
  await f.window.keyboard.press('Meta+P');
  await f.window.keyboard.type('>');
  await f.window.keyboard.press('Enter'); // before the answer: it stays pending, then is dropped
  await release();
  await expect(palette().locator('.none')).toHaveText('Couldn’t load the commands.');
  await expect(rows()).toHaveCount(0);
  await field().fill('security'); // agent mode never needed the commands
  await expect(rows()).toHaveCount(1);
  await field().fill('>');
  await expect(palette().locator('.none')).toHaveText('Couldn’t load the commands.');
  await f.window.keyboard.press('Enter');
  await f.window.waitForTimeout(300);
  await expect(palette()).toBeVisible(); // nothing ran: a command would have closed it
  expect(errors).toEqual([]);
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
    await expect(field()).toBeFocused();
    await f.window.keyboard.type(q);
    await expect(rows().first()).toContainText(title);
    await f.window.keyboard.press('Enter');
    await expect(palette()).toHaveCount(0);
  };
  const titles = ['Asks: Next Waiting', 'Asks: Previous Waiting', 'App: Toggle Sounds', 'App: Check for Updates', 'App: Show Switchboard', 'Settings: Open Keyboard Shortcuts'];
  for (const t of titles) await run(t.toLowerCase(), t);
  await f.window.keyboard.press('Meta+Shift+P');
  await expect.poll(() => rows().locator('.ttl').evaluateAll((els) => els.slice(0, 5).map((e) => e.textContent))).toEqual(titles.slice(1).reverse());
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
  // The user's settings.json: under <data>/test-home in tests, missing, so it opens as a new {} buffer.
  await f.window.evaluate(() => (window as unknown as { inbox: { executeCommand(id: string): Promise<unknown> } }).inbox.executeCommand('claude.editUserSettings'));
  const ed = f.window.locator('.cs .monaco-editor');
  await expect(ed).toBeVisible();
  await expect(f.window.locator('.cs .view-lines')).toContainText('{}');
  await ed.click();
  // Monaco types through an EditContext div, not a textarea: context() counts it as a field by its role.
  expect(await f.window.evaluate(() => [document.activeElement?.tagName, document.activeElement?.getAttribute('role')])).toEqual(['DIV', 'textbox']);
  await f.window.keyboard.type('x');
  await f.window.keyboard.press('Meta+z');
  await f.window.keyboard.press('Backspace');
  await f.window.waitForTimeout(300);
  expect(await callsOf('restoreSession')).toEqual([]);
  await expect(f.window.locator('dialog.confirm')).toHaveCount(0);
  await f.window.keyboard.press('Meta+A');
  await f.window.keyboard.insertText('{"saved": 1}');
  await f.window.keyboard.press('Meta+Shift+ArrowDown'); // what Monaco auto-closed after the first {
  await f.window.keyboard.press('Backspace');
  const user = path.join(f.dataDir, 'test-home/.claude/settings.json');
  fs.mkdirSync(path.dirname(user), { recursive: true }); // only a project's .claude/ is made on save
  await f.window.keyboard.press('Meta+S');
  await expect(f.window.locator('.cs .bnr.ok')).toContainText('There was nothing there to back up.');
  expect(fs.readFileSync(user, 'utf8')).toBe('{"saved": 1}');
  await f.window.keyboard.press('Meta+S'); // nothing changed: no second write, so no backup
  await f.window.waitForTimeout(300);
  expect(fs.existsSync(path.join(f.dataDir, 'backups/claude-user'))).toBe(false);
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
  await expect(field()).toBeFocused();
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

// --- `%` in quick open (search spec 5.1) ---

/**
 * The default fixture plus build-box and two agents with messages to find: api-7a (This Mac) mentions
 * "migration" twice and "rate" once, eval-12 (build-box) mentions "rate". ae-d2's one migration message is older.
 */
function messagesFixture(): string {
  const base = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as Snapshot & { threads: Record<string, ThreadItem[]> };
  const T = 1794668400000, MIN = 60_000; // ae-d2's newest item
  const agent = (name: string, machine: string, word: string, pid: number, pane: string): Session => ({
    id: name, machine, name, cwd: `/Users/me/Projects/demo/${word}`, transcriptPath: `/Users/me/.claude/projects/-Users-me-Projects-demo-${word}/${name}.jsonl`,
    pid, status: 'idle', target: { kind: 'tmux', machine, pane, label: `${word}:0` }, muted: false, lastActivity: T + 30 * MIN
  });
  const msg = (sessionId: string, n: number, kind: ThreadItem['kind'], mins: number, text: string): ThreadItem => ({ id: `${sessionId}-${n}`, sessionId, kind, ts: T + mins * MIN, text });
  const fixture = {
    ...base,
    machines: [...base.machines, { id: 'build-box', label: 'build-box', state: 'connected', since: T, enabled: true }],
    sessions: [...base.sessions, agent('api-7a', 'local', 'api', 52001, '%8'), agent('eval-12', 'build-box', 'eval', 52002, '%9')],
    threads: {
      ...base.threads,
      'api-7a': [
        msg('api-7a', 0, 'user', 10, 'Write the migration for the orders table.'),
        msg('api-7a', 1, 'agent', 20, 'The orders migration is written and passes on a copy of staging.'),
        msg('api-7a', 2, 'agent', 30, 'Added a rate limit of 50 requests a second to the export.')
      ],
      'eval-12': [msg('eval-12', 0, 'agent', 25, 'The failure rate fell to 2% after the retry fix.')]
    }
  };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-quick-search-')), 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify(fixture));
  return file;
}

const ttls = () => rows().locator('.ttl').allTextContents();

test('% migratoin lists one row per session, its best match with "+N" for the rest and its time', { tag: '@messages' }, async () => {
  await f.window.keyboard.press('Meta+P');
  await field().fill('% migratoin');
  await expect(field()).toHaveAttribute('aria-label', 'Search messages');
  await expect.poll(ttls).toEqual(['api-7a', 'ae-d2']); // newest first, the typo and all
  const [top, next] = [rows().nth(0), rows().nth(1)];
  await expect(top.locator('.snip')).toHaveText('message · Claude · The orders migration is written and passes on a copy of staging.');
  await expect(top.locator('.snip mark')).toHaveText('migration');
  await expect(top.locator('.more')).toHaveText('+1');
  await expect(top.locator('.tag')).toHaveText(/^\d\d:\d\d$/);
  await expect(top).toHaveAttribute('aria-selected', 'true');
  await expect(next.locator('.more')).toHaveCount(0);
  await expect(next.locator('.snip')).toContainText('The asset table migration is written');
  // the list is the search styles' root (.srch) only in % mode, and keeps quick open's height cap
  const list = palette().locator('.pal-list');
  await expect(list).toHaveClass(/\bsrch\b/);
  expect(await list.evaluate((e) => getComputedStyle(e).maxHeight)).toBe('360px');
  await field().fill('ae');
  await expect(list).not.toHaveClass(/\bsrch\b/);
});

test('% rate m:build-box shows only build-box', { tag: '@messages' }, async () => {
  await f.window.keyboard.press('Meta+P');
  await field().fill('% rate');
  await expect.poll(ttls).toEqual(expect.arrayContaining(['api-7a', 'eval-12']));
  await field().fill('% rate m:build-box');
  await expect.poll(ttls).toEqual(['eval-12']);
  await expect(rows().first().locator('.mlabel')).toHaveText('build-box');
  await expect(rows().first().locator('.snip mark')).toHaveText('rate');
});

test('% quick open: Enter opens the top result at its match', { tag: '@messages' }, async () => {
  await f.window.keyboard.press('Meta+P');
  await field().fill('% migratoin');
  await expect.poll(ttls).toEqual(['api-7a', 'ae-d2']);
  await f.window.keyboard.press('Enter');
  await expect(palette()).toHaveCount(0);
  await expect(f.window.locator('.main .head .name')).toHaveText('api-7a');
  await expect(f.window.locator('#msg-api-7a-1')).toHaveClass(/\bflash\b/);
});

test('% quick open: ⌘↵ opens the Search view with the words, the tokens becoming its filters', async () => {
  await f.window.keyboard.press('Meta+P');
  await field().fill('% rate m:local');
  await f.window.keyboard.press('Meta+Enter');
  await expect(palette()).toHaveCount(0);
  await expect.poll(() => callsOf('executeCommand')).toContainEqual({ method: 'executeCommand', args: ['search.openView', { query: 'rate' }] });
});

test('% tokens go over the shared filters: they carry over, and deleting a token goes back to them', async () => {
  const lastFilters = async () => (await callsOf('search')).at(-1)?.args[2];
  await f.window.keyboard.press('Meta+P');
  await field().fill('% rate since:7d');
  await expect.poll(lastFilters).toMatchObject({ since: '7d', machine: 'all' });
  await f.window.keyboard.press('Escape');
  await f.window.keyboard.press('Meta+P'); // the shared state now has since 7d
  await field().fill('% migratoin');
  await expect.poll(async () => (await callsOf('search')).at(-1)?.args.slice(1)).toEqual(['migratoin', expect.objectContaining({ since: '7d', machine: 'all' })]);
  await field().fill('% migratoin m:build-box');
  await expect.poll(lastFilters).toMatchObject({ since: '7d', machine: 'build-box' });
  await field().fill('% migratoin');
  await expect.poll(lastFilters).toMatchObject({ since: '7d', machine: 'all' });
});

test('quick open placeholder mentions %', async () => {
  await f.window.keyboard.press('Meta+P');
  await expect(field()).toHaveAttribute('placeholder', 'Search agents by name, or start with % to search messages');
});

test('quick open no-match mentions %', async () => {
  await f.window.keyboard.press('Meta+P');
  await expect(field()).toBeFocused();
  await f.window.keyboard.type('xyznonexistent');
  await expect(palette().locator('.none')).toHaveText('No matching agents. Type % to search messages, > for commands.');
});

test('% alone shows the tips, and words that match nothing say so', async () => {
  await f.window.keyboard.press('Meta+P');
  await field().fill('%');
  await expect(palette().locator('.none')).toHaveText('Typos are fine: migratoin finds migration.Words can be in any order.');
  await field().fill('% xyzzyplugh');
  await expect(palette().locator('.none')).toHaveText('No matches for “xyzzyplugh”');
  await expect(rows()).toHaveCount(0);
});
