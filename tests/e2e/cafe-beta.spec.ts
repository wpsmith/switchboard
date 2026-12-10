// Settings → Beta: The Café switch, its group (scene, sounds, archived count, your character slot, and About the
// art), and "Beta features may change or go away." The group shows only when the switch is on. MOCK: FakeCore (the e2e
// Core; see ./app.ts). No Testcontainers: nothing external.
import { test, expect } from '@playwright/test';
import { launchHome, type FakeApp } from './home-fixture';
import { openSettings, fakeCalls } from './app';

let f: FakeApp | undefined;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
});

test('Settings → Beta: The Café switch writes beta.cafe, and the group shows only while it is on', async () => {
  f = await launchHome();
  const w = f.window;
  await openSettings(w, 'Beta');
  const sw = w.getByRole('switch', { name: 'The Café' });
  await expect(sw).not.toBeChecked();
  await expect(w.getByText('Beta features may change or go away.')).toBeVisible();
  await expect(w.locator('.beta-cafe')).toBeHidden();

  // Beta tag is styled: narrow width and teal background
  const tag = w.locator('.beta-tag');
  const box = await tag.boundingBox();
  expect(box!.width).toBeLessThan(80);
  const bgColor = await tag.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bgColor).not.toBe('rgba(0, 0, 0, 0)');
  expect(bgColor).not.toBe('transparent');

  await sw.check();
  expect((await fakeCalls(w)).filter((c) => c.method === 'updateSettings').at(-1)!.args[0]).toEqual({ beta: { cafe: true } });
  await expect(w.getByText('Scene: Corner Café')).toBeVisible();
  await w.getByRole('spinbutton', { name: 'Archived agents outside' }).fill('0');
  // last updateSettings is { beta: { cafeArchivedShown: 0 } }
  const calls = await fakeCalls(w);
  const lastUpdate = calls.filter((c) => c.method === 'updateSettings').at(-1)!.args[0] as { beta?: { cafeArchivedShown?: number } };
  expect(lastUpdate.beta?.cafeArchivedShown).toBe(0);

  // Sounds switch writes { beta: { cafeSounds: false } }
  await w.getByRole('switch', { name: 'Sounds' }).click();
  const soundCalls = await fakeCalls(w);
  const soundUpdate = soundCalls.filter((c) => c.method === 'updateSettings').at(-1)!.args[0] as { beta?: { cafeSounds?: boolean } };
  expect(soundUpdate.beta?.cafeSounds).toBe(false);

  await w.getByRole('button', { name: 'About the art' }).click();
  await expect(w.getByRole('region', { name: 'About the art' }).getByRole('link', { name: /Furniture Kit/ })).toBeVisible();
});

test('settings.open { screen: "beta" } opens it, between Appearance and Keyboard shortcuts', async () => {
  f = await launchHome();
  const w = f.window;
  await w.evaluate(() => window.inbox.executeCommand('settings.open', { screen: 'beta' }));
  const modal = w.getByRole('dialog', { name: 'Settings' });
  await expect(modal).toBeVisible();
  await expect(modal.locator('.spane .head .name')).toHaveText('Beta');

  // Check order: Beta is between Appearance and Keyboard shortcuts
  const nav = modal.getByRole('navigation', { name: 'Settings screens' });
  const buttons = await nav.getByRole('button').allTextContents();
  const appearanceIdx = buttons.indexOf('Appearance');
  const betaIdx = buttons.indexOf('Beta');
  const keysIdx = buttons.indexOf('Keyboard shortcuts');
  expect(appearanceIdx).toBeGreaterThan(-1);
  expect(betaIdx).toBeGreaterThan(appearanceIdx);
  expect(keysIdx).toBeGreaterThan(betaIdx);
});

test('All settings lists the nine beta.* settings under Beta', async () => {
  f = await launchHome();
  const w = f.window;
  await openSettings(w, 'All settings');
  const beta = w.locator('section').filter({ has: w.locator('h4', { hasText: 'Beta' }) });
  await expect(beta).toBeVisible();

  // Nine beta.* settings
  const rows = beta.locator('.arow');
  await expect(rows).toHaveCount(9);

  // Check for key settings
  await expect(beta.getByText(/Show The Café/)).toBeVisible();
  await expect(beta.getByText(/The Café's scene/)).toBeVisible();
  await expect(beta.getByText(/How many archived agents/)).toBeVisible();
  await expect(beta.getByText(/The Café's sounds/)).toBeVisible();
});
