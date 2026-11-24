// All settings' JSON view (Open Settings (JSON)) and its Keyboard shortcuts category, on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for the real Core: it serves settings.json as the settings that differ from the
// defaults and keybindings.json as the bindings added; its call log shows each writeConfigFile and addKeybinding.
// SB_SHOTS=<dir> also saves light and dark screenshots.
import { test, expect, type Locator } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launchFake, openSettings, type FakeApp } from './app';

let f: FakeApp;
type Call = { method: string; args: unknown[] };
const calls = () => f.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls());
const writes = async () => (await calls()).filter((c) => c.method === 'writeConfigFile').map((c) => c.args);
const inbox = <T>(fn: string, ...args: unknown[]) =>
  f.window.evaluate(([fn, args]) => (window as unknown as { inbox: Record<string, (...a: unknown[]) => Promise<T>> }).inbox[fn as string]!(...(args as unknown[])), [fn, args] as const);

const ed = (): Locator => f.window.locator('.ajson .monaco-editor');
const lines = (): Locator => f.window.locator('.ajson .view-lines');
const suggestion = (text: string): Locator => f.window.locator('.suggest-widget .monaco-list-row', { hasText: text });
const status = (): Locator => f.window.locator('.ajson .ajstatus');
const saveBtn = (): Locator => f.window.locator('[data-jsave]');

test.afterEach(async () => f?.close());

async function openAll(): Promise<void> {
  await openSettings(f.window);
  await expect(f.window.locator('.aset')).toBeVisible();
}

async function openJson(): Promise<void> {
  await openAll();
  await f.window.getByRole('button', { name: 'Edit settings.json' }).click();
  await expect(ed()).toBeVisible();
}

/** Replaces the editor's text with exactly `text`, the caret at its end: what Monaco auto-closed after it goes. */
async function setText(text: string): Promise<void> {
  await ed().click();
  await f.window.keyboard.press('Meta+A');
  await f.window.keyboard.press('Backspace');
  await f.window.keyboard.insertText(text);
  await f.window.keyboard.press('Meta+Shift+ArrowDown');
  await f.window.keyboard.press('Delete');
}

test('Edit settings.json shows the file in the JSON editor, and Show form goes back', async () => {
  f = await launchFake();
  await openJson();
  await expect(f.window.locator('.ajson')).toHaveAttribute('data-file', 'settings');
  await expect(lines()).toContainText('"classifier.provider": "bedrock"'); // the fixture's one change from the defaults
  await f.window.getByRole('button', { name: 'Show form' }).click();
  await expect(f.window.locator('.aset')).toBeVisible();
  await expect(ed()).toHaveCount(0);
});

test('the schema completes keys and enum values, and hovers describe a key', async () => {
  f = await launchFake();
  await openJson();
  await setText('{\n  "notify.so');
  await f.window.keyboard.press('Control+Space');
  await expect(suggestion('notify.soundsOn')).toBeVisible({ timeout: 10_000 });
  await f.window.keyboard.press('Escape');

  await setText('{\n  "classifier.provider": ');
  await f.window.keyboard.press('Control+Space');
  for (const v of ['"ollama"', '"bedrock"', '"gateway"', '"off"']) await expect(suggestion(v)).toBeVisible({ timeout: 10_000 });
  await f.window.keyboard.press('Escape');

  await setText('{\n  "notify.soundsOn": true\n}');
  await lines().getByText('"notify.soundsOn"').hover();
  await expect(f.window.locator('.monaco-hover').filter({ hasText: 'Play sounds.' })).toBeVisible({ timeout: 10_000 });
});

test('invalid JSON is shown and never saved; a schema problem saves only after Save anyway', async () => {
  f = await launchFake();
  await openJson();
  await setText('{ "notify.soundsOn": }');
  await expect(f.window.locator('.ajson .squiggly-error').first()).toBeVisible({ timeout: 10_000 });
  await expect(saveBtn()).toHaveText('Save'); // not "Save anyway…": a syntax error can't be saved anyway
  await saveBtn().click();
  await expect(status()).toContainText('settings.json has an error on line 1');
  await expect(status()).toContainText('Nothing was saved.');
  expect(await writes()).toEqual([]);

  await setText('{ "notify.soundsOn": "loud" }');
  await expect(f.window.locator('.ajprobs .ajprob')).toHaveText([/Line 1: Incorrect type\. Expected "boolean"/], { timeout: 10_000 });
  await expect(saveBtn()).toHaveText('Save anyway…');
  await saveBtn().click();
  await expect(status()).toContainText("Switchboard's schema reports 1 problem.");
  expect(await writes()).toEqual([]);
  await status().getByRole('button', { name: 'Save anyway' }).click();
  await expect(status()).toHaveText('Saved.');
  expect(await writes()).toEqual([['settings', '{ "notify.soundsOn": "loud" }', null]]);
});

test('the form and the JSON stay in sync both ways, and ⌘S saves', async () => {
  f = await launchFake();
  await openAll();
  await f.window.locator('.aset [data-id="notify.soundsOn"]').getByRole('checkbox').uncheck();
  await f.window.getByRole('button', { name: 'Edit settings.json' }).click();
  await expect(lines()).toContainText('"notify.soundsOn": false');

  // A change made elsewhere while the editor is open and clean shows up in it.
  await inbox('updateSettings', { retentionDays: 30 });
  await expect(lines()).toContainText('"retentionDays": 30');

  await setText('{ /* mine */ "home.sortOrder": "newest" }'); // one line: Monaco indents after a typed newline
  await f.window.keyboard.press('Meta+S');
  await expect(status()).toHaveText('Saved.');
  expect(await writes()).toEqual([['settings', '{ /* mine */ "home.sortOrder": "newest" }', null]]);
  await f.window.getByRole('button', { name: 'Show form' }).click();
  await expect(f.window.locator('.aset [data-id="home.sortOrder"] select')).toHaveValue('newest');
  await expect(f.window.locator('.aset [data-id="notify.soundsOn"]').getByRole('checkbox')).toBeChecked();
});

test('keybindings.json opens beside it, completes command ids, and saves', async () => {
  f = await launchFake();
  await openJson();
  await f.window.getByRole('button', { name: 'keybindings.json' }).click();
  await expect(f.window.locator('.ajson')).toHaveAttribute('data-file', 'keybindings');
  await expect(lines()).toHaveText(/\[\s*\]/);
  await setText('[\n  { "key": "cmd+j", "command": "app.showC');
  await f.window.keyboard.press('Control+Space');
  await expect(suggestion('"app.showCommands"')).toBeVisible({ timeout: 10_000 });
  await expect(suggestion('"-app.showCommands"')).toBeVisible(); // removes its default binding
  await f.window.keyboard.press('Escape');
  await setText('[\n  { "key": "cmd+j", "command": "app.showCommands" }\n]');
  await saveBtn().click();
  await expect(status()).toHaveText('Saved.');
  expect(await inbox<{ key: string; command: string }[]>('getKeybindings').then((b) => b.at(-1))).toEqual({ key: 'cmd+j', command: 'app.showCommands' });
});

test('Open Settings (JSON) and Open Keybindings (JSON) open the JSON view', async () => {
  f = await launchFake();
  expect(await inbox('executeCommand', 'settings.openJson')).toEqual({ ok: true });
  await expect(f.window.locator('.ajson[data-file="settings"] .monaco-editor')).toBeVisible();
  expect(await inbox('executeCommand', 'keybindings.openJson')).toEqual({ ok: true });
  await expect(f.window.locator('.ajson[data-file="keybindings"] .monaco-editor')).toBeVisible();
});

test('All settings lists every command under Keyboard shortcuts, searchable, and records a new key', async () => {
  f = await launchFake();
  await openAll();
  const keys = f.window.locator('.aset .akeys');
  await expect(keys.locator('h4')).toHaveText('Keyboard shortcuts');
  const ids = (await inbox<{ id: string }[]>('listCommands')).map((c) => c.id);
  await expect(keys.locator('.kb-row')).toHaveCount(ids.length);
  await expect(keys.locator('.kb-row[data-cmd="app.showCommands"] kbd')).toHaveText('⇧⌘P');

  await f.window.getByRole('searchbox', { name: 'Search settings' }).fill('show all commands');
  await expect(f.window.locator('.aset h4')).toHaveText(['Keyboard shortcuts']);
  await expect(keys.locator('.kb-row')).toHaveText([/App: Show All Commands/]);

  await keys.locator('.kb-row[data-cmd="app.showCommands"]').click();
  await expect(keys.locator('.kb-row.rec')).toContainText('Press the new keys');
  await f.window.keyboard.press('Meta+Shift+K');
  await expect.poll(calls).toContainEqual({ method: 'addKeybinding', args: [{ key: 'cmd+shift+k', command: 'app.showCommands' }] });
  await expect(keys.locator('.kb-row[data-cmd="app.showCommands"] kbd')).toHaveText('⇧⌘K');
});

test('screenshots, light and dark', async () => {
  const dir = process.env.SB_SHOTS;
  test.skip(!dir, 'set SB_SHOTS=<dir> to save them');
  fs.mkdirSync(dir!, { recursive: true });
  f = await launchFake();
  await f.window.setViewportSize({ width: 1280, height: 820 });
  for (const mode of ['light', 'dark'] as const) {
    await f.window.emulateMedia({ colorScheme: mode });
    await openJson();
    await setText('{\n// Quiet nights\n"notify.quiet.on": true,\n"classifier.provider": '); // Monaco indents each new line
    await f.window.keyboard.press('Control+Space');
    await expect(suggestion('"bedrock"')).toBeVisible({ timeout: 10_000 });
    await f.window.screenshot({ path: path.join(dir!, `json-${mode}.png`) });
    await f.window.keyboard.press('Escape');
    await f.window.getByRole('button', { name: 'Show form' }).click();
    await f.window.locator('.aset .akeys h4').evaluate((h) => h.scrollIntoView({ block: 'start' }));
    await f.window.screenshot({ path: path.join(dir!, `keyboard-shortcuts-${mode}.png`) });
    await f.window.locator('.sm-x').click();
  }
});
