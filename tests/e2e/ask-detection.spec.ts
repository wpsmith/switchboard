// The local model setup card and Settings → Model settings (spec 6.4.1, Task G1): the card's three steps, the
// Hugging Face picker's search → pull → model set, and "Not now". MOCK: FakeCore stands in for the real Core
// (see ./app.ts); its `setups` are what each checkModels call finds, and its pull reports half, then finishes.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, launchFake, type FakeApp, openSettings } from './app';
import { recommendedModel } from '../../src/shared/defaults';

type Call = { method: string; args: unknown[] };
let f: FakeApp | undefined;
const temps: string[] = [];

const calls = (a: FakeApp) => a.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls());
const card = (a: FakeApp) => a.window.locator('aside.setup');
const step = (a: FakeApp, n: number) => card(a).locator('.steps > li').nth(n);
const current = (a: FakeApp) => card(a).locator('.steps > li[aria-current="step"]');

/** The core fixture as a new install: local provider, no model, and Ollama in `state`. */
function fixture(state: string, extra: Record<string, unknown> = {}): string {
  const snap = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  Object.assign(snap, { classifierStatus: 'rules-only', modelSetup: { state, models: [] } }, extra);
  snap.settings.classifier = { provider: 'ollama' };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-models-')), 'snap.json');
  temps.push(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(snap));
  return file;
}

test.afterEach(async () => {
  await f?.close();
  f = undefined;
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

test('the card ticks its three steps in order as it re-checks every 5 s', async () => {
  const rec = recommendedModel(64 * 2 ** 30); // main sends the pick for this Mac's memory
  f = await launchFake(fixture('not-installed', { setups: [{ state: 'not-running', models: [] }, { state: 'no-model', models: ['qwen3-coder:latest'], recommended: rec }] }));
  await expect(card(f)).toBeVisible();
  await expect(current(f)).toContainText('Install Ollama');
  await expect(current(f).getByRole('link', { name: 'Download Ollama' })).toHaveAttribute('href', 'https://ollama.com/download');
  await expect(f.window.locator('.side')).toContainText('Model settings: rules only');

  await expect(current(f)).toContainText('Start Ollama', { timeout: 8_000 });
  await expect(step(f, 0).getByRole('img', { name: 'Done' })).toBeVisible();
  await expect(current(f).getByRole('button', { name: 'Open Ollama' })).toBeVisible();

  await expect(current(f)).toContainText('Add a model', { timeout: 8_000 });
  await expect(step(f, 1).getByRole('img', { name: 'Done' })).toBeVisible();
  const rows = current(f).locator('.mrow');
  await expect(rows.first()).toContainText('qwen3.6:35b-a3b-q4_K_M'); // the recommended model first, with its reason
  await expect(rows.first()).toContainText(`Recommended. ${rec.reason}`);
  await expect(rows.first()).toContainText('Picked for 64 GB of memory');
  await expect(rows.nth(1)).toContainText('qwen3-coder:latest');
  await expect(rows.nth(1).getByRole('button', { name: 'Use' })).toBeVisible();
  expect((await calls(f)).filter((c) => c.method === 'checkModels').length).toBeGreaterThanOrEqual(2);
});

test('Download Ollama and Open Ollama run only on a click, then check again', async () => {
  f = await launchFake(fixture('not-installed', { setups: [{ state: 'not-running', models: [] }] }));
  await expect(current(f)).toContainText('Install Ollama');
  expect((await calls(f)).some((c) => c.method === 'openOllama')).toBe(false);
  await current(f).getByRole('link', { name: 'Download Ollama' }).click();
  await expect.poll(() => calls(f!)).toContainEqual({ method: 'openOllama', args: ['download'] });
  await expect(current(f)).toContainText('Start Ollama');
  await current(f).getByRole('button', { name: 'Open Ollama' }).click();
  await expect.poll(() => calls(f!)).toContainEqual({ method: 'openOllama', args: ['app'] });
});

test('the picker searches Hugging Face, pulls the chosen quantization with progress, and sets the model', async () => {
  f = await launchFake(
    fixture('no-model', {
      hfModels: [
        { id: 'unsloth/Qwen3.8-27B-GGUF', downloads: 7532043 },
        { id: 'Qwen/Qwen3-4B-GGUF', downloads: 751746 }
      ],
      quants: { 'Qwen/Qwen3-4B-GGUF': ['Q8_0', 'Q4_K_M', 'Q6_K'] }
    })
  );
  await expect(current(f)).toContainText('Add a model');
  await card(f).getByRole('searchbox', { name: 'Search Hugging Face for GGUF models' }).fill('qwen3');
  await card(f).getByRole('button', { name: 'Search' }).click();
  await expect.poll(() => calls(f!)).toContainEqual({ method: 'searchModels', args: ['qwen3'] });
  const row = card(f).locator('.mrow', { hasText: 'Qwen/Qwen3-4B-GGUF' });
  await expect(row).toContainText('751,746 downloads');
  await row.getByRole('button', { name: 'Choose' }).click();
  const quant = row.getByRole('combobox', { name: 'Quantization for Qwen/Qwen3-4B-GGUF' });
  await expect(quant).toHaveValue('Q4_K_M'); // preselected
  await row.getByRole('button', { name: 'Download' }).click();

  await expect(card(f).getByRole('status')).toContainText('Downloading hf.co/Qwen/Qwen3-4B-GGUF:Q4_K_M: 1.2 GB of 2.4 GB');
  await expect(card(f).getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(card(f)).toHaveCount(0); // ready: the card goes
  expect(await calls(f)).toContainEqual({ method: 'pullModel', args: ['hf.co/Qwen/Qwen3-4B-GGUF:Q4_K_M'] });
  await expect(f.window.locator('.side')).not.toContainText('Model settings: rules only');

  await openSettings(f.window, 'Model settings');
  await expect(f.window.locator('.asks-ui')).toContainText('Ready: hf.co/Qwen/Qwen3-4B-GGUF:Q4_K_M on this Mac.');
  await expect(f.window.locator('.asks-ui .mrow', { hasText: 'hf.co/Qwen/Qwen3-4B-GGUF:Q4_K_M' })).toContainText('In use');
});

test('Not now hides the card; Settings → Model settings, or the rules-only line, still has the steps', async () => {
  f = await launchFake(fixture('not-running'));
  await expect(card(f)).toBeVisible();
  await card(f).getByRole('button', { name: 'Not now' }).click();
  await expect(card(f)).toHaveCount(0);
  expect(await calls(f)).toContainEqual({ method: 'updateSettings', args: [{ classifier: { setupDismissed: true } }] });

  await f.window.locator('.side').getByRole('button', { name: 'Model settings: rules only' }).click();
  const view = f.window.locator('.asks-ui');
  await expect(f.window.locator('dialog.smodal .head .name')).toHaveText('Model settings');
  await expect(view.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('ollama');
  await expect(view.locator('.steps > li[aria-current="step"]')).toContainText('Start Ollama');
  await expect(card(f)).toHaveCount(0);

  await view.getByRole('combobox', { name: 'Model', exact: true }).selectOption('bedrock');
  await expect.poll(() => calls(f!)).toContainEqual({ method: 'updateSettings', args: [{ classifier: { provider: 'bedrock' } }] });
});

// The user's ask: don't assume Ollama is installed. A first launch with nothing available (the provider chosen
// automatically is off) still says to set up Ollama and add a model, until Not now.
test('a first launch with no model available shows the setup card, and Model settings says off was chosen automatically', async () => {
  const file = fixture('not-installed', { classifierAuto: 'no model is set up' });
  const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
  snap.settings.classifier = { provider: 'off' }; // what Core shows: the automatic choice
  fs.writeFileSync(file, JSON.stringify(snap));
  f = await launchFake(file);
  await expect(card(f)).toBeVisible();
  await expect(current(f)).toContainText('Install Ollama');
  await openSettings(f.window, 'Model settings');
  const ui = f.window.locator('dialog.smodal .asks-ui');
  await expect(ui.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue('off');
  await expect(ui.locator('.provs .auto')).toContainText('Chosen automatically: no model is set up.');
  await f.window.keyboard.press('Escape');
  await card(f).getByRole('button', { name: 'Not now' }).click();
  await expect(card(f)).toHaveCount(0);
});

test('an existing Bedrock setup shows no card', async () => {
  f = await launchFake();
  await expect(f.window.locator('.head .name')).not.toBeEmpty();
  await expect(card(f)).toHaveCount(0);
});

test('on Bedrock without Haiku 5.5, Model settings says it is using Haiku 4.5', async () => {
  const snap = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  Object.assign(snap, { classifierStatus: 'model', classifierModel: 'anthropic.claude-haiku-4-5' });
  snap.settings.classifier = { provider: 'bedrock' };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-models-')), 'snap.json');
  temps.push(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(snap));
  f = await launchFake(file);
  await openSettings(f.window, 'Model settings');
  await expect(f.window.locator('.asks-ui')).toContainText("Using Claude Haiku 4.5 (5.5 isn't available on this account).");
});
