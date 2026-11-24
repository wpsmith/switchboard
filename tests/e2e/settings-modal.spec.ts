// The Settings modal: the gear, ⌘, (keybindings.json's settings.open), File > Settings… and the sidebar's links all
// open it; it lists every settings screen with All settings first; Esc and × close it and focus goes back. Then
// Model settings: the providers, the ones coming soon disabled, Bedrock's key or profile, and the OpenAI-compatible
// gateway's URL, model and key. MOCK: FakeCore stands in for the real Core (see ./app.ts); its setSecret only notes
// that a key is saved, as Core's Snapshot does, and the key never comes back to the window.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, fakeCalls, launchFake, type FakeApp } from './app';

let f: FakeApp | undefined;
const temps: string[] = [];
test.afterEach(async () => {
  await f?.close();
  f = undefined;
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** The core fixture with `classifier` and extra Snapshot fields. */
function fixture(classifier: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  const snap = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  Object.assign(snap, extra);
  snap.settings.classifier = classifier;
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-settings-')), 'snap.json');
  temps.push(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(snap));
  return file;
}

const modal = (w: Page) => w.getByRole('dialog', { name: 'Settings' });
const screens = (w: Page) => modal(w).getByRole('navigation', { name: 'Settings screens' }).getByRole('button');
const title = (w: Page) => modal(w).locator('.spane .head .name');
const gear = (w: Page) => w.locator('.bar').getByRole('button', { name: 'Settings' });
const executed = async (w: Page, id: string) => (await fakeCalls(w)).filter((c) => c.method === 'executeCommand' && c.args[0] === id).length;

test('the gear opens Settings on All settings, lists every screen, and Esc closes it with focus back on the gear', async () => {
  f = await launchFake();
  const w = f.window;
  await expect(w.locator('.main .head .name')).not.toBeEmpty(); // the home pane
  const home = await w.locator('.main .head .name').textContent();
  await expect(gear(w)).toHaveAttribute('title', 'Settings (⌘,)');
  await expect(gear(w)).toHaveAttribute('aria-expanded', 'false');
  await gear(w).click();
  await expect(modal(w)).toBeVisible();
  await expect(gear(w)).toHaveAttribute('aria-expanded', 'true');
  await expect(screens(w)).toHaveText(['All settings', 'Model settings', 'Notifications', 'Keyboard shortcuts', 'Claude settings', 'Claude Code hook']);
  await expect(screens(w).first()).toHaveAttribute('aria-current', 'page');
  await expect(screens(w).first()).toBeFocused();
  await expect(title(w)).toHaveText('All settings');
  await expect(w.locator('.main .head .name')).toHaveText(home!); // the main pane stays under it

  await screens(w).nth(2).click();
  await expect(title(w)).toHaveText('Notification settings');
  await expect(screens(w).nth(2)).toHaveAttribute('aria-current', 'page');

  await w.keyboard.press('Escape');
  await expect(modal(w)).toBeHidden();
  await expect(gear(w)).toBeFocused();
  await expect(gear(w)).toHaveAttribute('aria-expanded', 'false');
});

test('Tab stays inside the modal, and the close button closes it', async () => {
  f = await launchFake();
  const w = f.window;
  await gear(w).click();
  await expect(modal(w)).toBeVisible();
  for (let i = 0; i < 40; i++) {
    await w.keyboard.press('Tab');
    expect(await w.evaluate(() => !!document.activeElement?.closest('dialog.smodal'))).toBe(true);
  }
  await modal(w).getByRole('button', { name: 'Close settings' }).click();
  await expect(modal(w)).toBeHidden();
});

test('⌘, runs settings.open once and opens All settings; the File and app menus have Settings…', async () => {
  f = await launchFake();
  const w = f.window;
  await expect(w.locator('.main .head .name')).not.toBeEmpty();
  await w.locator('.main').click({ position: { x: 5, y: 5 } });
  await w.keyboard.press('Meta+Comma');
  await expect(title(w)).toHaveText('All settings');
  await w.waitForTimeout(500); // a second run (the menu as well as the keybinding) would show by now
  expect(await executed(w, 'settings.open')).toBe(1);
  await w.keyboard.press('Escape');

  const menus = await f.app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()!.items.map((m) => ({ label: m.label, items: m.submenu?.items.filter((i) => i.label === 'Settings…').map((i) => i.accelerator ?? '') ?? [] }))
  );
  expect(menus.find((m) => m.label === 'File')?.items).toEqual(['CmdOrCtrl+,']);
  expect(menus[0]!.items).toEqual(['']);
  await f.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.find((m) => m.label === 'File')!.submenu!.items[0]!.click());
  await expect(title(w)).toHaveText('All settings');
});

test("the sidebar's links open the modal on their screen, and opening a session closes it", async () => {
  f = await launchFake();
  const w = f.window;
  await w.locator('.side').getByRole('button', { name: 'Model settings', exact: true }).click();
  await expect(title(w)).toHaveText('Model settings');
  await expect(screens(w).nth(1)).toHaveAttribute('aria-current', 'page');
  await w.keyboard.press('Escape');
  await w.locator('.side').getByRole('button', { name: 'Notification settings' }).click();
  await expect(title(w)).toHaveText('Notification settings');
  // The palette opens over the modal, and its commands still run.
  await w.keyboard.press('Meta+Shift+P');
  await expect(modal(w).getByRole('dialog', { name: 'Command palette' })).toBeVisible();
  await w.keyboard.type('Open Model Settings');
  await w.keyboard.press('Enter');
  await expect(title(w)).toHaveText('Model settings');
  // Going to an agent (quick open, here) closes the modal and shows it in the main pane.
  await w.keyboard.press('Meta+P');
  await w.keyboard.type('claymore-b8');
  await w.keyboard.press('Enter');
  await expect(modal(w)).toBeHidden();
  await expect(w.locator('.main .head .name')).toHaveText('claymore-b8');
});

test('Model settings: one Model dropdown, four providers to pick, five coming soon that cannot be picked', async () => {
  f = await launchFake(fixture({ provider: 'off' }));
  const w = f.window;
  await w.locator('.side').getByRole('button', { name: 'Model settings', exact: true }).click();
  const ui = modal(w).locator('.asks-ui');
  const model = ui.getByRole('combobox', { name: 'Model', exact: true });
  await expect(model).toHaveValue('off');
  await expect(ui.locator('.provs .hint')).toHaveText('Rules only.'); // the chosen one's description
  await expect(model.locator('> option')).toHaveText(['Local model (Ollama)', 'Amazon Bedrock', 'OpenAI-compatible gateway', 'Off']);
  for (const o of await model.locator('> option').all()) await expect(o).toBeEnabled();
  const soon = model.locator('optgroup[label="Coming soon"] option');
  await expect(soon).toHaveText(['Anthropic subscription', 'Anthropic API', 'OpenAI', 'xAI Grok', 'Google Gemini']);
  for (const o of await soon.all()) await expect(o).toBeDisabled();
  await expect(ui).not.toContainText('Anthropic-compatible');
  // A native select, so the keyboard works as anywhere; the choice is saved, its description and fields show, and the
  // redraw keeps focus on it.
  await model.focus();
  await model.selectOption('gateway');
  await expect.poll(() => fakeCalls(w)).toContainEqual({ method: 'updateSettings', args: [{ classifier: { provider: 'gateway' } }] });
  await expect(ui.locator('.provs .hint')).toHaveText('Any server with a /chat/completions endpoint, such as LiteLLM, vLLM or LM Studio.');
  await expect(ui.getByRole('textbox', { name: 'Base URL' })).toBeVisible();
  await expect(model).toBeFocused();
});

test("someone on the Anthropic API sees it's coming soon, and rules only", async () => {
  f = await launchFake(fixture({ provider: 'anthropic' }, { classifierStatus: 'rules-only' }));
  const w = f.window;
  await w.locator('.side').getByRole('button', { name: 'Model settings: rules only' }).click();
  await expect(modal(w).locator('.asks-ui')).toContainText('The Anthropic API is coming soon, so ask detection is rules only for now.');
  await expect(modal(w).getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('anthropic');
});

test('the gateway takes an http(s) URL, a model and a key; the key is saved once and never shown again', async () => {
  f = await launchFake(fixture({ provider: 'gateway', baseUrl: 'http://localhost:4000/v1' }, { secrets: { bedrock: false, gateway: false } }));
  const w = f.window;
  await w.locator('.side').getByRole('button', { name: 'Model settings', exact: true }).click();
  const ui = modal(w).locator('.asks-ui');
  await expect(ui).toContainText('Add the model name.');
  const url = ui.getByRole('textbox', { name: 'Base URL' });
  await expect(url).toHaveValue('http://localhost:4000/v1');
  await url.fill('ftp://gateway.example.com');
  await url.press('Tab');
  await expect(ui.getByRole('alert')).toHaveText('The gateway URL has to start with http:// or https://.');
  await url.fill('https://gateway.example.com/v1');
  await url.press('Tab');
  await expect.poll(() => fakeCalls(w)).toContainEqual({ method: 'updateSettings', args: [{ classifier: { baseUrl: 'https://gateway.example.com/v1' } }] });
  expect((await fakeCalls(w)).some((c) => c.method === 'updateSettings' && JSON.stringify(c.args).includes('ftp://'))).toBe(false);
  await ui.getByRole('textbox', { name: 'Model' }).fill('my-model');
  await ui.getByRole('textbox', { name: 'Model' }).press('Tab');
  await expect.poll(() => fakeCalls(w)).toContainEqual({ method: 'updateSettings', args: [{ classifier: { gatewayModel: 'my-model' } }] });

  const key = ui.locator('input[name="key-gateway"]');
  await expect(key).toHaveAttribute('type', 'password');
  await key.fill('sk-test-gw');
  await ui.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => fakeCalls(w)).toContainEqual({ method: 'setSecret', args: ['gateway', 'sk-test-gw'] });
  await expect(ui.locator('.keyrow .saved')).toHaveText('Saved');
  await expect(ui.locator('input[name="key-gateway"]')).toHaveCount(0);
  expect(await w.evaluate(() => document.body.innerHTML.includes('sk-test-gw'))).toBe(false);

  await ui.getByRole('button', { name: 'Replace the API key' }).click();
  await expect(ui.locator('input[name="key-gateway"]')).toBeFocused();
  await ui.getByRole('button', { name: 'Cancel' }).click();
  await ui.getByRole('button', { name: 'Clear the API key' }).click();
  await expect.poll(() => fakeCalls(w)).toContainEqual({ method: 'clearSecret', args: ['gateway'] });
  await expect(ui.locator('input[name="key-gateway"]')).toBeVisible();
});

test('Bedrock says what it signs in with: a profile from Claude Code, then a saved key; with neither, what to add', async () => {
  f = await launchFake(
    fixture({ provider: 'bedrock', region: 'us-west-2' }, { secrets: { bedrock: false, gateway: false }, bedrockAuth: { using: 'profile', profile: 'work', fromClaude: true } })
  );
  const w = f.window;
  await w.locator('.side').getByRole('button', { name: 'Model settings', exact: true }).click();
  const ui = modal(w).locator('.asks-ui');
  await expect(ui.locator('.line.using')).toHaveText("Signing in with the AWS profile work, from Claude Code's settings.json.");
  await expect(ui.getByRole('textbox', { name: 'Region' })).toHaveValue('us-west-2');
  await ui.locator('input[name="key-bedrock"]').fill('bedrock-key');
  await ui.locator('input[name="key-bedrock"]').press('Enter');
  await expect.poll(() => fakeCalls(w)).toContainEqual({ method: 'setSecret', args: ['bedrock', 'bedrock-key'] });
  await expect(ui.locator('.line.using')).toHaveText('Signing in with the saved Bedrock API key.');
  await ui.getByRole('textbox', { name: 'AWS profile' }).fill('other');
  await ui.getByRole('textbox', { name: 'AWS profile' }).press('Tab');
  await expect.poll(() => fakeCalls(w)).toContainEqual({ method: 'updateSettings', args: [{ classifier: { profile: 'other' } }] });

  await f.close();
  f = await launchFake(fixture({ provider: 'bedrock' }, { bedrockAuth: { using: 'none' } }));
  await f.window.locator('.side').getByRole('button', { name: 'Model settings', exact: true }).click();
  await expect(modal(f.window).locator('.asks-ui .line.need')).toHaveText('Add a Bedrock API key or an AWS profile. Until then, ask detection is rules only.');
});

test('Esc while recording a shortcut cancels the recording, not the modal', async () => {
  f = await launchFake();
  const w = f.window;
  await gear(w).click();
  await screens(w).nth(3).click();
  await expect(title(w)).toHaveText('Keyboard Shortcuts');
  const row = modal(w).locator('.kb-row').first();
  await row.click();
  await expect(modal(w).locator('.kb-row.rec')).toHaveCount(1);
  await w.keyboard.press('Escape');
  await expect(modal(w).locator('.kb-row.rec')).toHaveCount(0);
  await expect(modal(w)).toBeVisible();
});
