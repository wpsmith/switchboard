// Monaco in the built app (plan Review Focus 4), on a FakeCore (see ./app.ts): it loads from the bundle,
// its JSON worker runs under the CSP from file://, and nothing comes from the network.
// MOCK: FakeCore stands in for the real Core; tests/stubs stand in for afplay, claude and herdr.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import { launchFake, type FakeApp } from './app';
import { claudeFixture, type ClaudeFixture } from './claude-fixture';

let f: FakeApp;
let fx: ClaudeFixture;
let requests: string[];
let consoleCsp: string[];

const run = (p: Page, id: string) =>
  p.evaluate((id) => (window as unknown as { inbox: { executeCommand(id: string): Promise<{ ok: boolean }> } }).inbox.executeCommand(id), id);
const violations = (p: Page) => p.evaluate(() => (window as unknown as { __csp: string[] }).__csp);

// Claude Desktop's MCP servers file: no schema, so completion is the JSON worker's own.
test.beforeEach(async () => {
  fx = claudeFixture();
  f = await launchFake(fx.fixture, [], fx.env);
  requests = [];
  consoleCsp = [];
  f.window.on('request', (r) => requests.push(r.url()));
  f.window.on('console', (m) => { if (m.text().includes('Content Security Policy')) consoleCsp.push(m.text()); });
  await f.window.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await f.window.reload(); // so the listeners see the whole page load, Monaco's chunk and its workers
  await expect(f.window.locator('.head .name')).not.toBeEmpty();
  expect(await run(f.window, 'claude.openSettingsFiles')).toEqual({ ok: true });
  await f.window.locator(`.cs .fbtn[data-path="${fx.paths.desktopMcp}"]`).click();
  await expect(f.window.locator('.cs .monaco-editor')).toBeVisible();
  await expect(f.window.locator('.cs .view-lines')).toContainText('mcpServers');
});
test.afterEach(async () => {
  await f?.close();
  fs.rmSync(fx.root, { recursive: true, force: true });
});

test('Monaco loads from the bundle, and its JSON worker shows errors and completions without breaking the CSP', async () => {
  const ed = f.window.locator('.cs .monaco-editor');
  await ed.click();
  await f.window.keyboard.press('Meta+A');
  await f.window.keyboard.type('{"a": }');
  await expect(ed.locator('.squiggly-error').first()).toBeVisible({ timeout: 5000 }); // diagnostics come from json.worker

  // No schema here, so completion offers the keys of the array's other objects: that also runs in the worker.
  await f.window.keyboard.press('Meta+A');
  await f.window.keyboard.press('Backspace');
  await f.window.keyboard.type('[{"alpha": 1}, {"');
  await f.window.keyboard.press('Control+Space');
  await expect(f.window.locator('.suggest-widget .monaco-list-row', { hasText: 'alpha' })).toBeVisible({ timeout: 5000 });

  expect(f.window.workers().map((w) => w.url())).toEqual(expect.arrayContaining([expect.stringMatching(/json\.worker-.*\.js$/)]));
  expect(requests.some((u) => /json\.worker-.*\.js$/.test(u))).toBe(true); // the listener does see worker loads
  expect(requests.filter((u) => !/^(file|data|blob):/.test(u))).toEqual([]);
  expect(await violations(f.window)).toEqual([]);
  expect(consoleCsp).toEqual([]);
});

test('the editor follows the system appearance', async () => {
  const bg = () => f.window.locator('.cs .monaco-editor .monaco-editor-background').evaluate((el) => getComputedStyle(el).backgroundColor);
  await f.window.emulateMedia({ colorScheme: 'light' });
  await expect.poll(bg).toBe('rgb(255, 255, 255)');
  await f.window.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(bg).toBe('rgb(24, 27, 32)');
});

test('⌘S inside the editor saves', async () => {
  await f.window.locator('.cs .monaco-editor').click();
  await f.window.keyboard.press('Meta+A');
  await f.window.keyboard.insertText('{"mcpServers": {"a": {}}}');
  await f.window.keyboard.press('Meta+Shift+ArrowDown'); // what Monaco auto-closed after the first {
  await f.window.keyboard.press('Backspace');
  await f.window.keyboard.press('Meta+S');
  await expect.poll(() => fs.readFileSync(fx.paths.desktopMcp, 'utf8')).toBe('{"mcpServers": {"a": {}}}');
  await expect(f.window.locator('.cs .bnr.ok b')).toHaveText(/^Saved claude_desktop_config\.json at /);
});

// One subscriber (main.ts, through runRendererCommand) runs the Claude commands: one screen, one editor.
test('a Claude command opens the screen once', async () => {
  expect(await run(f.window, 'claude.editUserSettings')).toEqual({ ok: true });
  await expect(f.window.locator('.cs .tb .tpath')).toHaveAttribute('title', fx.paths.user);
  await f.window.waitForTimeout(300); // room for a second subscriber's run
  await expect(f.window.locator('.cs')).toHaveCount(1);
  await expect(f.window.locator('.cs .monaco-editor')).toHaveCount(1);
  await expect(f.window.locator('dialog.dlg')).toHaveCount(0);
});
