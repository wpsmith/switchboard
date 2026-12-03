// The Claude settings editor in the built app (plan Task 8), on a FakeCore (see ./app.ts) and real files under a temp
// folder (./claude-fixture.ts): the file list, opening from the palette, the Settings modal and the agent's gear,
// completion from the schema and the rule pattern, syntax errors, Save anyway, Create, read only, Claude Desktop, and
// unsaved changes. MOCK: FakeCore stands in for the real Core; tests/stubs stand in for afplay, claude and herdr.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launchFake, openAgent, openSettings, patchSnapshot, type FakeApp } from './app';
import type { Snapshot } from '../../src/shared/types';
import { claudeFixture, type ClaudeFixture } from './claude-fixture';

let f: FakeApp | undefined;
let fx: ClaudeFixture;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
  fs.rmSync(fx.root, { recursive: true, force: true });
});

async function launch(o: { managed?: boolean } = {}): Promise<Page> {
  fx = claudeFixture(o);
  f = await launchFake(fx.fixture, [], fx.env);
  await expect(f.window.locator('.main .head .name')).not.toBeEmpty();
  return f.window;
}

const run = (w: Page, id: string, args: Record<string, unknown> = {}) =>
  w.evaluate(([id, args]) => (window as unknown as { inbox: { executeCommand(id: string, a: unknown): Promise<{ ok: boolean }> } }).inbox.executeCommand(id, args), [id, args] as const);
const modal = (w: Page) => w.getByRole('dialog', { name: 'Settings', exact: true });
const cs = (w: Page) => modal(w).locator('.cs');
const fileBtn = (w: Page, p: string) => cs(w).locator(`.fbtn[data-path="${p}"]`);
const tpath = (w: Page) => cs(w).locator('.tb .tpath');
const saveBtn = (w: Page) => cs(w).locator('.tb [data-act="save"]');
const editor = (w: Page) => cs(w).locator('.cs-ed .monaco-editor');
const lines = (w: Page) => cs(w).locator('.cs-ed .view-lines');
const asked = (w: Page) => w.locator('dialog.dlg');
const frow = (w: Page, p: string) => cs(w).locator(`.frow:has(> .fbtn[data-path="${p}"])`);
const local = (a: string) => path.join(fx.paths.work(a), '.claude/settings.local.json');
const shared = (a: string) => path.join(fx.paths.work(a), '.claude/settings.json');
const modeOf = (p: string) => (fs.statSync(p).mode & 0o777).toString(8);

/**
 * Replaces the buffer's text with one line, typed as one input. Monaco still auto-closes its first bracket or quote,
 * so what that left after the cursor goes too.
 */
async function setText(w: Page, text: string): Promise<void> {
  await editor(w).click();
  await w.keyboard.press('Meta+A');
  await w.keyboard.insertText(text);
  await w.keyboard.press('Meta+Shift+ArrowDown');
  await w.keyboard.press('Backspace');
}

/**
 * Holds the JSON worker's requests, as a busy Mac's slow worker does: for `ms`, then answers them all, or (no `ms`)
 * until release(). Monaco's own messages to it queue up; nothing is lost.
 */
async function holdJson(w: Page, ms?: number): Promise<{ release(): Promise<void> }> {
  const isJson = (x: { url(): string }) => /json\.worker/.test(x.url());
  await expect.poll(() => w.workers().filter(isJson).length).toBe(1); // the open's worker; the one it stopped is gone
  const wk = w.workers().find(isJson)!;
  await wk.evaluate((ms) => {
    const g = self as unknown as { onmessage: (e: MessageEvent) => void; __release(): void };
    const real = g.onmessage, held: MessageEvent[] = [];
    g.onmessage = (e) => void held.push(e);
    g.__release = () => {
      g.onmessage = real;
      for (const e of held) real.call(self, e);
    };
    if (ms !== undefined) setTimeout(g.__release, ms);
  }, ms);
  return { release: () => wk.evaluate(() => (self as unknown as { __release(): void }).__release()) };
}

/** Opens the user's settings.json from the palette's command, with Monaco ready. */
async function openUser(w: Page): Promise<void> {
  expect(await run(w, 'claude.editUserSettings')).toEqual({ ok: true });
  await expect(tpath(w)).toHaveAttribute('title', fx.paths.user);
  await expect(lines(w)).toContainText('npm test');
}

test('from the palette: Edit User Settings opens the user file, at full height; Open Settings Files shows the list', async () => {
  const w = await launch();
  await openUser(w);
  await expect(cs(w).locator('.tb .tgrp')).toHaveText('User');
  await expect(cs(w).locator('.schemaln')).toHaveText(/^Schema from \d+ \w{3} \d{4}$/);
  await expect.poll(async () => (await editor(w).boundingBox())?.height ?? 0).toBeGreaterThan(200);
  await w.keyboard.press('Escape');
  await expect(modal(w)).toBeHidden();
  expect(await run(w, 'claude.openSettingsFiles')).toEqual({ ok: true });
  await expect(cs(w).locator('.cs-empty h3')).toHaveText('Pick a file on the left');
  await expect(editor(w)).toBeHidden();
});

test("the Settings modal's Claude settings entry opens the list", async () => {
  const w = await launch();
  await openSettings(w, 'Claude settings');
  await expect(modal(w).locator('.spane .head .name')).toHaveText('Claude settings');
  await expect(cs(w).locator('.fgh').first()).toHaveText('User');
  await expect(fileBtn(w, fx.paths.user)).toBeVisible();
  await expect(cs(w).locator('.cs-empty h3')).toHaveText('Pick a file on the left');
  // Picking a file doesn't move the view: the entry, clicked again, still goes back to the list.
  await fileBtn(w, fx.paths.user).click();
  await expect(lines(w)).toContainText('npm test');
  await openSettings(w, 'Claude settings');
  await expect(cs(w).locator('.cs-empty h3')).toHaveText('Pick a file on the left');
});

test('Create the user settings.json on a Mac with no ~/.claude/: the folder is made, mode 0700', async () => {
  const w = await launch({ noUser: true });
  expect(await run(w, 'claude.editUserSettings')).toEqual({ ok: true });
  await expect(tpath(w)).toHaveAttribute('title', fx.paths.user);
  await expect(cs(w).locator('.bnr.info', { hasText: 'New file.' })).toBeVisible();
  await saveBtn(w).click();
  await expect(cs(w).locator('.bnr.ok')).toContainText('Created it with mode 0600, and the .claude folder. There was nothing there to back up.');
  expect(modeOf(path.dirname(fx.paths.user))).toBe('700');
  expect(modeOf(fx.paths.user)).toBe('600');
  expect(fs.readFileSync(fx.paths.user, 'utf8')).toBe('{}\n');
});

test("the agent's gear opens its project's file, or its Create buttons; a remote agent has no gear", async () => {
  const w = await launch();
  const gear = w.locator('.main .head').getByRole('button', { name: 'Claude settings for this project' });
  await openAgent(w, 'api-7a');
  await expect(gear).toHaveAttribute('title', 'Claude settings for this project');
  await gear.click();
  await expect(tpath(w)).toHaveAttribute('title', local('api-7a'));
  await expect(cs(w).locator('.tb .tgrp')).toHaveText('Project · api-7a · Only you');
  await w.keyboard.press('Escape');
  await expect(modal(w)).toBeHidden();

  await openAgent(w, 'docs-91');
  await gear.click();
  await expect(cs(w).locator('.cs-empty h3')).toHaveText('docs-91 has no Claude settings files yet');
  await expect(cs(w).locator('.cs-empty')).toContainText('Create one; nothing is written until you save.');
  await expect(cs(w).locator('.cs-empty').getByRole('button')).toHaveText(['Create settings.local.json', 'Create settings.json']);
  await w.keyboard.press('Escape');

  await openAgent(w, 'infra-5e');
  await expect(w.locator('.main .head [data-bell]')).toBeVisible();
  await expect(gear).toHaveCount(0);
});

test('the list: its groups, ended, Applied, Missing with Create, and the filter', async () => {
  const w = await launch({ managed: true });
  expect(await run(w, 'claude.openSettingsFiles')).toEqual({ ok: true });
  await expect(cs(w).locator('.fgh')).toHaveText(['Organisation', 'User', 'Projects', 'Claude Desktop', 'MCP servers (Claude Desktop)']);
  await expect(cs(w).locator('.phd b')).toHaveText(['api-7a', 'docs-91', 'old-3dended', 'web-b8']);
  await expect(cs(w).locator('.phd', { hasText: 'old-3d' }).locator('.tag')).toHaveText('ended');
  await expect(cs(w).locator('.frow', { hasText: 'Default' }).locator('.tag')).toHaveText('Applied');
  await expect(cs(w).locator('.frow', { hasText: 'Work' }).locator('.fs')).toHaveText('Missing · cfg-work.json');
  const docsLocal = frow(w, local('docs-91'));
  await expect(docsLocal.locator('.fs')).toHaveText('Missing · Only you');
  await expect(docsLocal.getByRole('button', { name: `Create ${local('docs-91')}` })).toBeVisible();
  await expect(frow(w, local('api-7a')).locator('.fs')).toHaveText('Only you');

  const q = cs(w).getByRole('searchbox', { name: 'Filter files by name, project or path' });
  await expect(q).toHaveAttribute('placeholder', 'Filter by file, project or path');
  await q.fill('local');
  await expect(cs(w).locator('.fbtn .fn')).toHaveText(['settings.local.json', 'settings.local.json', 'settings.local.json', 'settings.local.json']);
  await q.fill('web-b8');
  await expect(cs(w).locator('.fbtn')).toHaveCount(3);
  await q.fill('nothing-here');
  await expect(cs(w).locator('.flist .none')).toHaveText('No files match “nothing-here”.');
  await q.fill('');

  // A new agent's folder joins the list with the next Snapshot.
  const snap = JSON.parse(fs.readFileSync(fx.fixture, 'utf8')) as Snapshot;
  fs.mkdirSync(fx.paths.work('eval-12'));
  const added = { ...snap.sessions[0], id: 'eval-12', name: 'eval-12', cwd: fx.paths.work('eval-12') };
  await patchSnapshot(f!.app, { sessions: [...snap.sessions, added] });
  await expect(cs(w).locator('.phd b')).toHaveText(['api-7a', 'docs-91', 'eval-12', 'old-3dended', 'web-b8']);
});

test('completion: schema keys and enum values, and tool names in permissions lists; nothing leaves file: or breaks the CSP', async () => {
  fx = claudeFixture();
  f = await launchFake(fx.fixture, [], fx.env);
  const w = f.window;
  const requests: string[] = [];
  w.on('request', (r) => requests.push(r.url()));
  await w.addInitScript(() => {
    const g = window as unknown as { __csp: string[] };
    g.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => g.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await w.reload();
  await expect(w.locator('.main .head .name')).not.toBeEmpty();
  await openUser(w);
  const suggest = w.locator('.suggest-widget .monaco-list-row');

  await setText(w, '{"attr');
  await w.keyboard.press('Control+Space');
  await expect(suggest.filter({ hasText: 'attribution' }).first()).toBeVisible({ timeout: 10_000 });
  await w.keyboard.press('Escape');

  await setText(w, '{"permissions": {"allow": ["Ba');
  await w.keyboard.press('Control+Space');
  await expect(suggest.filter({ hasText: /^Bash$/ }).first()).toBeVisible({ timeout: 10_000 });
  await expect(suggest.filter({ hasText: 'Bash(' }).first()).toBeVisible();
  await w.keyboard.press('Escape');

  await setText(w, '{"permissions": {"defaultMode": "');
  await w.keyboard.press('Control+Space');
  await expect(suggest.filter({ hasText: 'acceptEdits' }).first()).toBeVisible({ timeout: 10_000 });
  await w.keyboard.press('Escape');

  expect(requests.filter((u) => !/^(file|data|blob):/.test(u))).toEqual([]);
  expect(await w.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
});

test('a syntax error turns Save off', async () => {
  const w = await launch();
  await openUser(w);
  await setText(w, '{"permissions": {"allow": []},}');
  await expect(cs(w).locator('.pcount')).toHaveText(/^1 syntax error\. Save is off until it's fixed\./);
  await expect(saveBtn(w)).toBeDisabled();
  await cs(w).locator('.pcount').click();
  await expect(cs(w).locator('.prow').first()).toHaveText("Line 1, col 30Syntax: Trailing commas aren't allowed in this file");
});

test('a schema problem: Save anyway… lists it by line, then writes the file with a 0600 backup in the data folder', async () => {
  const w = await launch();
  await openUser(w);
  const text = '{"permissions": {"allow": ["Bash(npm test:*)", "Bash(echo $(date))"]}}';
  await setText(w, text);
  await expect(saveBtn(w)).toHaveText('Save anyway…');
  await expect(cs(w).locator('.pcount')).toHaveText(/^1 schema problem\. You can save anyway\./);
  await saveBtn(w).click();
  const d = w.getByRole('dialog', { name: 'Save with schema problems?' });
  await expect(d).toBeVisible();
  await expect(d).toContainText("Claude Code's schema reports 1 problem. Claude Code may ignore or reject these settings.");
  await expect(d.locator('.dl li .pl')).toHaveText(['Line 1']);
  // Refresh schema (no URL in tests, so the fetch fails): the dialog stays, still listing the problem.
  await d.getByRole('button', { name: 'Refresh schema' }).click();
  await expect(d.locator('.stat')).toContainText('It still reports 1 problem.');
  await expect(d.locator('.dl li .pl')).toHaveText(['Line 1']);
  await d.getByRole('button', { name: 'Cancel' }).click();
  await expect(d).toBeHidden();
  await expect(saveBtn(w)).toHaveText('Save anyway…');
  await saveBtn(w).click();
  await expect(d).toBeVisible();
  await d.getByRole('button', { name: 'Save anyway' }).click();
  await expect(cs(w).locator('.bnr.ok b')).toHaveText(/^Saved settings\.json at \d\d:\d\d, with 1 schema problem, as you chose\.$/);
  await expect(cs(w).locator('.bnr.ok')).toContainText('The version that was there was backed up first (mode 0600):');
  expect(fs.readFileSync(fx.paths.user, 'utf8')).toBe(text);
  const dir = path.join(f!.dataDir, 'backups/claude-user');
  const [id] = fs.readdirSync(dir);
  const baks = fs.readdirSync(path.join(dir, id)).filter((n) => n.endsWith('.bak'));
  expect(baks).toHaveLength(1);
  expect(modeOf(path.join(dir, id, baks[0]))).toBe('600');
  expect(fs.readFileSync(path.join(dir, id, baks[0]), 'utf8')).toContain('Bash(npm test:*)');
  expect(fs.readdirSync(path.dirname(fx.paths.user))).toEqual(['settings.json']);
  await expect(cs(w).locator('.tb .tgrp')).toHaveText('User'); // saved: no "Unsaved changes"
});

test('a valid edit to a valid file saves at once on ⌘S, and two saves at once write once', async () => {
  const w = await launch();
  await openUser(w);
  // Valid to valid: Monaco reports no new markers, and Save mustn't wait for any.
  await setText(w, '{"permissions": {"allow": ["Bash(ls)"]}}');
  await expect(cs(w).locator('.tb .tgrp')).toHaveText('User · Unsaved changes');
  await w.keyboard.press('Meta+S');
  await expect(cs(w).locator('.bnr.ok b')).toHaveText(/^Saved settings\.json at /, { timeout: 1500 });
  expect(fs.readFileSync(fx.paths.user, 'utf8')).toBe('{"permissions": {"allow": ["Bash(ls)"]}}');

  await setText(w, '{"permissions": {"allow": ["Bash(pwd)"]}}');
  await expect(cs(w).locator('.tb .tgrp')).toHaveText('User · Unsaved changes');
  await Promise.all([run(w, 'jsonEditor.save'), run(w, 'jsonEditor.save')]);
  await expect(cs(w).locator('.tb .tgrp')).toHaveText('User');
  await w.waitForTimeout(500);
  await expect(cs(w).locator('.pmsg')).toHaveCount(0);
  const dir = path.join(f!.dataDir, 'backups/claude-user');
  const [id] = fs.readdirSync(dir);
  expect(fs.readdirSync(path.join(dir, id)).filter((n) => n.endsWith('.bak'))).toHaveLength(2); // one per save, not three
  expect(fs.readFileSync(fx.paths.user, 'utf8')).toBe('{"permissions": {"allow": ["Bash(pwd)"]}}');
});

test('a check the JSON worker never answers (it was stopped mid-save) gives up, and Save works again', async () => {
  const w = await launch();
  await openUser(w);
  await setText(w, '{"permissions": {"allow": ["Bash(ls)"]}}');
  // The worker never answers Save's check: opening another file stops it with the check still waiting.
  await holdJson(w);
  await w.keyboard.press('Meta+S');
  await expect(saveBtn(w)).toBeDisabled(); // the check is waiting
  await fileBtn(w, local('api-7a')).click();
  await w.getByRole('dialog', { name: 'Save changes to settings.json?' }).getByRole('button', { name: "Don't save" }).click();
  await expect(tpath(w)).toHaveAttribute('title', local('api-7a'));
  await setText(w, '{"permissions": {"allow": ["Bash(git log)"]}}');
  await expect(saveBtn(w)).toBeEnabled();
  await saveBtn(w).click();
  await expect(cs(w).locator('.bnr.ok b')).toHaveText(/^Saved settings\.local\.json at /);
  expect(fs.readFileSync(local('api-7a'), 'utf8')).toBe('{"permissions": {"allow": ["Bash(git log)"]}}');
  expect(fs.readFileSync(fx.paths.user, 'utf8')).toContain('npm test'); // Don't save: untouched
});

test("Save's check answering while Save changes? asks: the question decides, and Don't save writes nothing", async () => {
  const w = await launch();
  await openUser(w);
  await setText(w, '{"permissions": {"allow": ["Bash(ls)"]}}');
  const json = await holdJson(w);
  await w.keyboard.press('Meta+S');
  await expect(saveBtn(w)).toBeDisabled(); // the check is waiting
  await fileBtn(w, local('api-7a')).click();
  const q = w.getByRole('dialog', { name: 'Save changes to settings.json?' });
  await expect(q).toBeVisible();
  await json.release();
  await expect(saveBtn(w)).toBeEnabled(); // the check came back and saved nothing: still unsaved
  await q.getByRole('button', { name: "Don't save" }).click();
  await expect(tpath(w)).toHaveAttribute('title', local('api-7a'));
  expect(fs.readFileSync(fx.paths.user, 'utf8')).toContain('npm test');
});

test("a JSON worker slower than a few seconds (a busy Mac) still saves: Save waits for its check", async () => {
  const w = await launch();
  await openUser(w);
  await setText(w, '{"permissions": {"allow": ["Bash(ls)"]}}');
  await holdJson(w, 4000);
  await w.keyboard.press('Meta+S');
  // The 4 s hold is the point: no step waits on time, but the receipt can only come after it.
  await expect(cs(w).locator('.bnr.ok b')).toHaveText(/^Saved settings\.json at /, { timeout: 15_000 });
  await expect(cs(w).locator('.pmsg')).toHaveCount(0);
  expect(fs.readFileSync(fx.paths.user, 'utf8')).toBe('{"permissions": {"allow": ["Bash(ls)"]}}');
});

test('Create: settings.local.json for a project with none, with mode 0600 and its .claude folder', async () => {
  const w = await launch();
  expect(await run(w, 'claude.openSettingsFiles')).toEqual({ ok: true });
  await cs(w).locator('.phd', { hasText: 'docs-91' }).click();
  await cs(w).getByRole('button', { name: 'Create settings.local.json' }).click();
  await expect(tpath(w)).toHaveAttribute('title', local('docs-91'));
  await expect(cs(w).locator('.bnr.info', { hasText: 'New file.' })).toHaveText('New file. Nothing is written until you save, which also creates .claude/.');
  await expect(cs(w).locator('.tb .tgrp')).toHaveText('Project · docs-91 · Only you · New file, not saved');
  await setText(w, '{"permissions": {"allow": ["Bash(ls)"]}}');
  await saveBtn(w).click();
  await expect(cs(w).locator('.bnr.ok')).toContainText('Created it with mode 0600, and the .claude folder. There was nothing there to back up.');
  expect(fs.readFileSync(local('docs-91'), 'utf8')).toBe('{"permissions": {"allow": ["Bash(ls)"]}}');
  expect(modeOf(local('docs-91'))).toBe('600');
  await expect(frow(w, local('docs-91')).locator('.fs')).toHaveText('Only you');
  await expect(cs(w).locator('.bnr', { hasText: 'New file.' })).toHaveCount(0);
});

test('Create .mcp.json: mode 0644, the MCP banner, and no insights panel', async () => {
  const w = await launch();
  expect(await run(w, 'claude.openSettingsFiles')).toEqual({ ok: true });
  const mcp = path.join(fx.paths.work('docs-91'), '.mcp.json');
  await cs(w).getByRole('button', { name: `Create ${mcp}` }).click();
  await expect(tpath(w)).toHaveAttribute('title', mcp);
  await expect(cs(w).locator('.bnr.info b', { hasText: 'MCP servers file.' })).toBeVisible();
  await expect(cs(w).locator('.schemaln')).toHaveText('No schema for this file: JSON syntax checks only');
  await expect(lines(w)).toContainText('{}');
  await saveBtn(w).click();
  await expect(cs(w).locator('.bnr.ok')).toContainText('Created it with mode 0644. There was nothing there to back up.');
  expect(modeOf(mcp)).toBe('644');
  await expect(cs(w)).not.toHaveClass(/\bwide\b/);
  await expect(cs(w).locator('.right')).toBeHidden();
});

test('managed settings are read only: the banner, no Save, and typing changes nothing', async () => {
  const w = await launch({ managed: true });
  expect(await run(w, 'claude.openSettingsFiles')).toEqual({ ok: true });
  await fileBtn(w, fx.paths.managed).click();
  await expect(tpath(w)).toHaveAttribute('title', fx.paths.managed);
  await expect(cs(w).locator('.bnr.info b', { hasText: 'Set by your organisation — read only.' })).toBeVisible();
  await expect(cs(w).locator('.tb .ro')).toHaveText('Read only');
  await expect(saveBtn(w)).toHaveCount(0);
  await expect(lines(w)).toContainText('curl');
  const before = await lines(w).textContent();
  await editor(w).click();
  await w.keyboard.type('xyz');
  await w.waitForTimeout(300);
  expect(await lines(w).textContent()).toBe(before);
  await expect(cs(w).locator('.tb .tgrp')).toHaveText('Organisation');
});

test('Claude Desktop: saving a configuration or its MCP servers file says to restart Claude Desktop', async () => {
  const w = await launch();
  expect(await run(w, 'claude.openSettingsFiles')).toEqual({ ok: true });
  for (const [p, text] of [[path.join(fx.paths.desktopDir, 'cfg-default.json'), '{"preferences": {"a": 1}}'], [fx.paths.desktopMcp, '{"mcpServers": {"x": {}}}']]) {
    await fileBtn(w, p).click();
    await expect(tpath(w)).toHaveAttribute('title', p);
    await expect(lines(w)).toContainText('{');
    await setText(w, text);
    await saveBtn(w).click();
    await expect(cs(w).locator('.bnr.warn')).toHaveText('Restart Claude Desktop for changes to apply.');
    expect(fs.readFileSync(p, 'utf8')).toBe(text);
  }
});

test("unsaved changes ask before another file, ⌘1, Esc or ×: Cancel stays, Don't save moves on", async () => {
  const w = await launch();
  await openUser(w);
  await editor(w).click();
  await w.keyboard.type(' ');
  await expect(cs(w).locator('.tb .tgrp')).toHaveText('User · Unsaved changes');
  const q = w.getByRole('dialog', { name: 'Save changes to settings.json?' });

  await fileBtn(w, local('api-7a')).click();
  await expect(q).toBeVisible();
  await expect(q).toContainText("Your changes are lost if you don't save them.");
  await q.getByRole('button', { name: 'Cancel' }).click();
  await expect(asked(w)).toHaveCount(0);
  await expect(tpath(w)).toHaveAttribute('title', fx.paths.user);

  await editor(w).click();
  await w.keyboard.press('Meta+1');
  await expect(q).toBeVisible();
  await q.getByRole('button', { name: 'Cancel' }).click();
  await expect(modal(w)).toBeVisible();

  await editor(w).click();
  await w.keyboard.press('Escape');
  await expect(q).toBeVisible();
  await w.keyboard.press('Escape'); // closes the question, not the modal
  await expect(asked(w)).toHaveCount(0);
  await expect(modal(w)).toBeVisible();
  // More Esc with no click between: Chromium soon won't let the page cancel one, so the modal closes, comes back and asks.
  for (let i = 0; i < 6; i++) {
    await w.keyboard.press('Escape');
    await w.waitForTimeout(150);
    await expect(modal(w)).toBeVisible();
  }
  if (await q.isVisible()) await q.getByRole('button', { name: 'Cancel' }).click();
  await expect(modal(w)).toBeVisible();
  await expect(cs(w).locator('.tb .tgrp')).toHaveText('User · Unsaved changes');
  await expect(asked(w)).toHaveCount(0);

  await modal(w).getByRole('button', { name: 'Close settings' }).click();
  await expect(q).toBeVisible();
  await q.getByRole('button', { name: 'Cancel' }).click();
  await expect(modal(w)).toBeVisible();

  await fileBtn(w, local('api-7a')).click();
  await q.getByRole('button', { name: "Don't save" }).click();
  await expect(tpath(w)).toHaveAttribute('title', local('api-7a'));
  expect(fs.readFileSync(fx.paths.user, 'utf8')).toBe(JSON.stringify({ permissions: { allow: ['Bash(npm test:*)'] } }, null, 2) + '\n');

  await editor(w).click();
  await w.keyboard.type(' ');
  await w.keyboard.press('Meta+1');
  const q2 = w.getByRole('dialog', { name: 'Save changes to settings.local.json?' });
  await q2.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(modal(w)).toBeHidden();
  expect(fs.readFileSync(local('api-7a'), 'utf8')).not.toBe(JSON.stringify({ permissions: { allow: ['Bash(git status)'] } }, null, 2) + '\n');

  // A new file counts as unsaved until it's written.
  expect(await run(w, 'claude.openSettingsFiles')).toEqual({ ok: true });
  await cs(w).getByRole('button', { name: `Create ${shared('docs-91')}` }).click();
  await expect(tpath(w)).toHaveAttribute('title', shared('docs-91'));
  await modal(w).getByRole('button', { name: 'Close settings' }).click();
  await expect(w.getByRole('dialog', { name: 'Save changes to settings.json?' })).toContainText('This new file has not been written yet.');
  await w.getByRole('dialog', { name: 'Save changes to settings.json?' }).getByRole('button', { name: "Don't save" }).click();
  await expect(modal(w)).toBeHidden();
  expect(fs.existsSync(shared('docs-91'))).toBe(false);
});
