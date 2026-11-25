// Previous versions (View, Compare with current, Restore) and the changed-on-disk bar (plan Task 9, Review Focus 1),
// in the built app on a FakeCore and real files under a temp folder (./claude-fixture.ts).
// MOCK: FakeCore stands in for the real Core; tests/stubs stand in for afplay, claude and herdr.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launchFake, type FakeApp } from './app';
import { claudeFixture, type ClaudeFixture } from './claude-fixture';
import { stableId } from '../../src/main/claude-settings/write';

let f: FakeApp | undefined;
let fx: ClaudeFixture;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
  fs.rmSync(fx.root, { recursive: true, force: true });
});

async function launch(before?: (fx: ClaudeFixture) => void): Promise<Page> {
  fx = claudeFixture();
  before?.(fx);
  f = await launchFake(fx.fixture, [], fx.env);
  await expect(f.window.locator('.main .head .name')).not.toBeEmpty();
  return f.window;
}

const run = (w: Page, id: string, args: Record<string, unknown> = {}) =>
  w.evaluate(([id, args]) => (window as unknown as { inbox: { executeCommand(id: string, a: unknown): Promise<{ ok: boolean }> } }).inbox.executeCommand(id, args), [id, args] as const);
const cs = (w: Page) => w.getByRole('dialog', { name: 'Settings', exact: true }).locator('.cs');
const tpath = (w: Page) => cs(w).locator('.tb .tpath');
const saveBtn = (w: Page) => cs(w).locator('.tb [data-act="save"]');
const editor = (w: Page) => cs(w).locator('.cs-ed .monaco-editor');
const lines = (w: Page) => cs(w).locator('.cs-ed .view-lines');
const versionsBtn = (w: Page) => cs(w).locator('.tb').getByRole('button', { name: 'Previous versions' });
const right = (w: Page) => cs(w).locator('.right');
const rows = (w: Page) => right(w).locator('.vrow');
const bar = (w: Page) => cs(w).locator('.bnr', { hasText: 'changed on disk' });
const local = (a: string) => path.join(fx.paths.work(a), '.claude/settings.local.json');
const ORIGINAL = JSON.stringify({ permissions: { allow: ['Bash(npm test:*)'] } }, null, 2) + '\n';

async function setText(w: Page, text: string): Promise<void> {
  await editor(w).click();
  await w.keyboard.press('Meta+A');
  await w.keyboard.insertText(text);
  await w.keyboard.press('Meta+Shift+ArrowDown');
  await w.keyboard.press('Backspace');
}

async function openUser(w: Page): Promise<void> {
  expect(await run(w, 'claude.editUserSettings')).toEqual({ ok: true });
  await expect(tpath(w)).toHaveAttribute('title', fx.paths.user);
  await expect(lines(w)).toContainText('npm test');
}

async function save(w: Page, text: string): Promise<void> {
  await setText(w, text);
  await expect(cs(w).locator('.tb .tgrp')).toContainText('Unsaved changes');
  await saveBtn(w).click();
  await expect(cs(w).locator('.tb .tgrp')).not.toContainText('Unsaved changes');
}

const backups = (kind: string): string[] => {
  const dir = path.join(f!.dataDir, 'backups', kind);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap((id) => fs.readdirSync(path.join(dir, id)).filter((n) => n.endsWith('.bak')).sort().map((n) => path.join(dir, id, n)));
};

test('Previous versions: two saves give two rows, newest first, with sizes; the older backup beside the file is tagged', async () => {
  const older = '{"permissions": {"allow": ["Bash(make)"]}}\n';
  const w = await launch((fx) => {
    const p = `${fx.paths.user}.switchboard-backup-20261121T151716`;
    fs.writeFileSync(p, older);
    const t = new Date(Date.now() - 10 * 86_400_000);
    fs.utimesSync(p, t, t);
  });
  await openUser(w);
  const first = '{"permissions": {"allow": ["Bash(ls)"]}}';
  await save(w, first);
  await save(w, '{"permissions": {"allow": ["Bash(pwd)"]}}');
  await versionsBtn(w).click();
  await expect(versionsBtn(w)).toHaveAttribute('aria-pressed', 'true');
  await expect(right(w).locator('.vh b')).toHaveText('Previous versions');
  await expect(rows(w)).toHaveCount(3);
  await expect(rows(w).locator('.sz')).toHaveText([`${first.length} B`, `${ORIGINAL.length} B`, `${older.length} B`]);
  await expect(rows(w).nth(2).locator('.tag')).toHaveText('Older backup, next to the file');
  await expect(rows(w).nth(0).locator('.tag')).toHaveCount(0);
  await expect(right(w).locator('.vfoot')).toContainText('Newest first. Backups are kept in Switchboard\'s data folder, never next to the file or inside a project:');
  await expect(right(w).locator('.vfoot')).toContainText(path.join(f!.dataDir, 'backups/claude-user').replace(/^\/Users\/[^/]+/, '~'));
  await expect(right(w).locator('.vfoot')).toContainText('Folder 0700, files 0600, with path.txt naming the original. Switchboard keeps the last 50, plus everything from the last 30 days.');

  // View: the older text, read only, in its own editor.
  await rows(w).nth(2).getByRole('button', { name: 'View' }).click();
  await expect(cs(w).locator('.bnr', { hasText: 'Viewing the backup from' })).toContainText('· read only');
  await expect(cs(w).locator('.cs-alt .view-lines')).toContainText('Bash(make)');
  await expect(cs(w).locator('.cs-ed')).toBeHidden();
  await expect(rows(w).nth(2)).toHaveClass(/\bon\b/);

  // Typing into the viewed backup changes nothing.
  await cs(w).locator('.cs-alt .view-lines').click();
  await w.keyboard.insertText('typed');
  await expect(cs(w).locator('.cs-alt .view-lines')).not.toContainText('typed');

  // Compare with current: Monaco's diff view, the backup against the file on disk.
  await rows(w).nth(1).getByRole('button', { name: 'Compare with current' }).click();
  await expect(cs(w).locator('.monaco-diff-editor')).toBeVisible();
  await expect(cs(w).locator('.bnr', { hasText: 'Comparing the backup from' })).toContainText('with the current file');
  await cs(w).locator('.bnr').getByRole('button', { name: 'Close' }).click();
  await expect(cs(w).locator('.monaco-diff-editor')).toHaveCount(0);
  await expect(editor(w)).toBeVisible();

  // Closing the panel closes a view too.
  await rows(w).nth(0).getByRole('button', { name: 'View' }).click();
  await expect(cs(w).locator('.cs-alt')).toBeVisible();
  await versionsBtn(w).click();
  await expect(rows(w)).toHaveCount(0);
  await expect(cs(w).locator('.cs-alt')).toHaveCount(0);
  await expect(editor(w)).toBeVisible();
});

test('Restore puts the backup in the buffer without writing; Undo restore; Save writes it and backs up what it replaced', async () => {
  const w = await launch();
  await openUser(w);
  const saved = '{"permissions": {"allow": ["Bash(ls)"]}}';
  await save(w, saved);
  await versionsBtn(w).click();
  await expect(rows(w)).toHaveCount(1);

  await rows(w).first().getByRole('button', { name: 'Restore' }).click();
  const restored = cs(w).locator('.bnr', { hasText: 'Restored from' });
  await expect(restored.locator('b')).toHaveText(/^Restored from .+\. Save to apply\.$/);
  await expect(restored).toContainText('Saving backs up the current file first, then writes this version.');
  await expect(lines(w)).toContainText('npm test');
  expect(fs.readFileSync(fx.paths.user, 'utf8')).toBe(saved);

  await restored.getByRole('button', { name: 'Undo restore' }).click();
  await expect(restored).toHaveCount(0);
  await expect(lines(w)).toContainText('Bash(ls)');

  await rows(w).first().getByRole('button', { name: 'Restore' }).click();
  await expect(restored).toBeVisible();
  await saveBtn(w).click();
  await expect(cs(w).locator('.bnr.ok b')).toHaveText(/^Saved settings\.json at /);
  await expect(restored).toHaveCount(0);
  expect(fs.readFileSync(fx.paths.user, 'utf8')).toBe(ORIGINAL);
  const baks = backups('claude-user');
  expect(baks).toHaveLength(2);
  expect(fs.readFileSync(baks[1], 'utf8')).toBe(saved);
  await expect(rows(w)).toHaveCount(2);
});

test('with no backups: the empty line', async () => {
  const w = await launch();
  expect(await run(w, 'claude.openSettingsFiles')).toEqual({ ok: true });
  await cs(w).locator(`.fbtn[data-path="${local('api-7a')}"]`).click();
  await expect(lines(w)).toContainText('git status');
  await versionsBtn(w).click();
  await expect(right(w)).toContainText('No backups yet. Switchboard makes one each time it saves over this file.');
  // The footer names the folder the first backup will go to, not a fragment.
  await expect(right(w).locator('.vfoot .mono').first()).toHaveText(folderOf('claude-local', local('api-7a')).replace(/^\/Users\/[^/]+/, '~'));
});

/** The data folder's backup folder for a file, as main names it. */
const folderOf = (kind: string, file: string) => path.join(f!.dataDir, 'backups', kind, stableId(file));
/** A backup in the data folder, made here rather than by a save. */
function seedBackup(text: string, stamp = '2026-11-20T10-00-00.000Z'): void {
  const dir = folderOf('claude-user', fx.paths.user);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `settings.json.${stamp}.bak`), text);
}

test("a backup list that can't be read says so, not that there are none", async () => {
  const w = await launch();
  const dir = folderOf('claude-user', fx.paths.user);
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(path.join(fx.root, 'gone'), path.join(dir, 'settings.json.2026-11-20T10-00-00.000Z.bak')); // stat fails
  await openUser(w);
  await versionsBtn(w).click();
  await expect(right(w).locator('.vnone')).toHaveText("Couldn't list the backups.");
  await expect(right(w)).not.toContainText('No backups yet');
});

test('Compare with current counts the lines only in each; a backup the same as the file says so', async () => {
  const w = await launch();
  seedBackup(JSON.stringify({ permissions: { allow: ['Bash(ls)', 'Bash(pwd)'] } }, null, 2) + '\n', '2026-11-20T10-00-00.000Z');
  seedBackup(ORIGINAL, '2026-11-19T10-00-00.000Z');
  await openUser(w);
  await versionsBtn(w).click();
  await expect(rows(w)).toHaveCount(2);
  const cmp = cs(w).locator('.bnr', { hasText: 'Comparing the backup from' });
  await rows(w).nth(0).getByRole('button', { name: 'Compare with current' }).click();
  await expect(cmp.locator('.bt span')).toHaveText('2 lines only in the backup, 1 line only in the current file.');
  await rows(w).nth(1).getByRole('button', { name: 'Compare with current' }).click();
  await expect(cmp.locator('.bt span')).toHaveText('No differences: the backup is the same as the current file.');
});

test("restoring a backup the same as the editor's text says so, and offers no Save", async () => {
  const w = await launch();
  seedBackup(ORIGINAL);
  await openUser(w);
  await versionsBtn(w).click();
  await rows(w).first().getByRole('button', { name: 'Restore' }).click();
  await expect(cs(w).locator('.bnr[role="status"]', { hasText: "This backup is the same as the editor's text." })).toBeVisible();
  await expect(cs(w).locator('.bnr', { hasText: 'Restored from' })).toHaveCount(0);
  await expect(saveBtn(w)).toBeDisabled();
});

test("the receipt's Previous versions link opens the panel", async () => {
  const w = await launch();
  await openUser(w);
  await save(w, '{"permissions": {"allow": ["Bash(ls)"]}}');
  await cs(w).locator('.bnr.ok').getByRole('button', { name: 'Previous versions' }).click();
  await expect(versionsBtn(w)).toHaveAttribute('aria-pressed', 'true');
  await expect(rows(w)).toHaveCount(1);
});

// Review Focus 1: Claude Code writes settings.local.json itself while it's open.
async function openLocal(w: Page): Promise<void> {
  expect(await run(w, 'claude.openSettingsFiles')).toEqual({ ok: true });
  await cs(w).locator(`.fbtn[data-path="${local('api-7a')}"]`).click();
  await expect(tpath(w)).toHaveAttribute('title', local('api-7a'));
  await expect(lines(w)).toContainText('git status');
  await w.waitForTimeout(1200); // the watcher's armed check has run
}
const EXTERNAL = '{"permissions": {"allow": ["Bash(git status)", "Bash(git diff:*)"]}}\n';

test('changed on disk with an unchanged buffer: it reloads quietly, with no bar', async () => {
  const w = await launch();
  await openLocal(w);
  fs.writeFileSync(local('api-7a'), EXTERNAL);
  await expect(lines(w)).toContainText('git diff', { timeout: 10_000 });
  await expect(bar(w)).toHaveCount(0);
  await expect(cs(w).locator('.tb .tgrp')).not.toContainText('Unsaved changes');
});

test('changed on disk with a changed buffer: the bar; Compare shows a diff; Keep mine backs up the disk version first', async () => {
  const w = await launch();
  await openLocal(w);
  const mine = '{"permissions": {"allow": ["Bash(git log)"]}}';
  await setText(w, mine);
  fs.writeFileSync(local('api-7a'), EXTERNAL);
  await expect(bar(w).locator('b')).toHaveText('settings.local.json changed on disk', { timeout: 10_000 });
  await bar(w).getByRole('button', { name: 'Compare' }).click();
  await expect(cs(w).locator('.monaco-diff-editor')).toBeVisible();
  await bar(w).getByRole('button', { name: 'Compare' }).click();
  await expect(cs(w).locator('.monaco-diff-editor')).toHaveCount(0);
  await bar(w).getByRole('button', { name: 'Keep mine' }).click();
  await expect(cs(w).locator('.bnr.ok b')).toHaveText(/^Saved settings\.local\.json at /);
  await expect(bar(w)).toHaveCount(0);
  expect(fs.readFileSync(local('api-7a'), 'utf8')).toBe(mine);
  expect(backups('claude-local').map((p) => fs.readFileSync(p, 'utf8'))).toContain(EXTERNAL);
});

test('changed on disk with a changed buffer: Reload loads the disk text', async () => {
  const w = await launch();
  await openLocal(w);
  await setText(w, '{"permissions": {"allow": ["Bash(git log)"]}}');
  fs.writeFileSync(local('api-7a'), EXTERNAL);
  await bar(w).getByRole('button', { name: 'Reload' }).click({ timeout: 10_000 });
  await expect(bar(w)).toHaveCount(0);
  await expect(lines(w)).toContainText('git diff');
  await expect(cs(w).locator('.tb .tgrp')).not.toContainText('Unsaved changes');
  expect(fs.readFileSync(local('api-7a'), 'utf8')).toBe(EXTERNAL);
});

test("the app's own save never shows the bar", async () => {
  const w = await launch();
  await openLocal(w);
  for (const rule of ['Bash(git log)', 'Bash(git show)']) {
    await save(w, `{"permissions": {"allow": ["${rule}"]}}`);
    await w.waitForTimeout(1500);
    await expect(bar(w)).toHaveCount(0);
    await expect(cs(w).locator('.pmsg')).toHaveCount(0);
  }
});

test('a change on disk just before Refresh schema re-opens the file still shows the bar', async () => {
  const w = await launch();
  await openLocal(w);
  await setText(w, '{"permissions": {"allow": ["Bash(echo $(date))"]}}');
  await expect(saveBtn(w)).toHaveText('Save anyway…');
  await saveBtn(w).click();
  const d = w.getByRole('dialog', { name: 'Save with schema problems?' });
  await expect(d).toBeVisible();
  fs.writeFileSync(local('api-7a'), EXTERNAL); // still inside the watcher's debounce when the re-open re-arms it
  await d.getByRole('button', { name: 'Refresh schema' }).click();
  await expect(d.locator('.stat')).toContainText('It still reports 1 problem.');
  await d.getByRole('button', { name: 'Cancel' }).click();
  await expect(bar(w).locator('b')).toHaveText('settings.local.json changed on disk', { timeout: 10_000 });
});

test('a save refused with conflict shows the bar: a new file someone else created before Save', async () => {
  const w = await launch();
  expect(await run(w, 'claude.editProjectSettings', { id: 'docs-91' })).toEqual({ ok: true });
  const p = path.join(fx.paths.work('docs-91'), '.claude/settings.local.json');
  await cs(w).getByRole('button', { name: 'Create settings.local.json' }).click();
  await expect(tpath(w)).toHaveAttribute('title', p);
  fs.mkdirSync(path.dirname(p)); // no folder, so nothing watched it
  fs.writeFileSync(p, EXTERNAL);
  await setText(w, '{"permissions": {"allow": ["Bash(git log)"]}}');
  await saveBtn(w).click();
  await expect(bar(w).locator('b')).toHaveText('settings.local.json changed on disk');
  expect(fs.readFileSync(p, 'utf8')).toBe(EXTERNAL);
});

test('the disk changing back to the loaded version takes the bar away, and Save works', async () => {
  const w = await launch();
  await openLocal(w);
  const loaded = fs.readFileSync(local('api-7a'), 'utf8');
  const mine = '{"permissions": {"allow": ["Bash(git log)"]}}';
  await setText(w, mine);
  fs.writeFileSync(local('api-7a'), EXTERNAL);
  await expect(bar(w)).toBeVisible({ timeout: 10_000 });
  fs.writeFileSync(local('api-7a'), loaded);
  await expect(bar(w)).toHaveCount(0, { timeout: 10_000 });
  await saveBtn(w).click();
  await expect(cs(w).locator('.bnr.ok b')).toHaveText(/^Saved settings\.local\.json at /);
  expect(fs.readFileSync(local('api-7a'), 'utf8')).toBe(mine);
});

test('Keep mine with a syntax error keeps the bar and says why; nothing is written', async () => {
  const w = await launch();
  await openLocal(w);
  await setText(w, '{"permissions": {"allow": ["Bash(git log)",]}}');
  fs.writeFileSync(local('api-7a'), EXTERNAL);
  await bar(w).getByRole('button', { name: 'Keep mine' }).click({ timeout: 10_000 });
  await expect(bar(w)).toContainText("1 syntax error. Save is off until it's fixed.");
  await w.waitForTimeout(500);
  await expect(bar(w)).toBeVisible();
  expect(fs.readFileSync(local('api-7a'), 'utf8')).toBe(EXTERNAL);
});

test("a quiet reload closes a backup's Compare with current, which was against the old text", async () => {
  const w = await launch();
  await openLocal(w);
  await save(w, '{"permissions": {"allow": ["Bash(git log)"]}}');
  await versionsBtn(w).click();
  await rows(w).first().getByRole('button', { name: 'Compare with current' }).click();
  await expect(cs(w).locator('.monaco-diff-editor')).toBeVisible();
  fs.writeFileSync(local('api-7a'), EXTERNAL);
  await expect(cs(w).locator('.monaco-diff-editor')).toHaveCount(0, { timeout: 10_000 });
  await expect(lines(w)).toContainText('git diff');
});
