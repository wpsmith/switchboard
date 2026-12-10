// The Café flag, the hidden 4th button, and the stub (plan Task T1.6).
// MOCK: FakeCore. No Testcontainers: nothing external.
import { test, expect } from '@playwright/test';
import { DEFAULT_SETTINGS } from '../../src/shared/defaults';
import { launchHome } from './home-fixture';
import { patchSnapshot, type FakeApp } from './app';

let f: FakeApp;
test.afterEach(async () => f?.close());

test('flag off: no 4th button', async () => {
  f = await launchHome();
  await expect(f.window.locator('.views [data-mode="cafe"]')).toBeHidden();
});

test('flag on: the button shows, opens the Café, and ⌘1 leaves it, including while .cafe-map has focus', async () => {
  f = await launchHome({ settings: { beta: { cafe: true } } });
  const b = f.window.getByRole('button', { name: 'The Café' });
  await expect(b).toHaveAttribute('title', 'The Café (⌘4)');
  await b.click();
  await expect(b).toHaveAttribute('aria-pressed', 'true');
  await f.window.locator('.cafe-map').focus();
  await f.window.keyboard.press('Meta+1');
  await expect(f.window.locator('.hpane .hhead .name')).toHaveText('Home');
  await expect(f.window.locator('.cafe-map')).toHaveCount(0);
});

test('Home to Cafe to Home repaints Home feed (R20)', async () => {
  f = await launchHome({ settings: { beta: { cafe: true } } });
  const w = f.window;
  // Go to Home
  await w.keyboard.press('Meta+1');
  await expect(w.locator('.hpane .hhead .name')).toHaveText('Home');
  // Go to Café
  await w.keyboard.press('Meta+4');
  await expect(w.locator('.cafe-map')).toBeVisible();
  // Go back to Home
  await w.keyboard.press('Meta+1');
  await expect(w.locator('.hpane .hhead .name')).toHaveText('Home');
  // The feed should have repainted: check that the feed element is present
  await expect(w.locator('.hpane .feed')).toBeVisible();
});

test('turning the flag off while the Café shows lands on the last feed view', async () => {
  f = await launchHome({ settings: { beta: { cafe: true }, home: { view: 'overview' } } });
  const w = f.window;
  // Go to Overview first to set lastFeedMode
  await w.keyboard.press('Meta+2');
  await expect(w.locator('.hpane .hhead .name')).toHaveText('Overview');
  // Open the Café
  await w.keyboard.press('Meta+4');
  await expect(w.locator('.cafe-map')).toBeVisible();
  // Turn the flag off by patching settings
  const newSettings = { ...DEFAULT_SETTINGS, hooksOffered: true, setupOffered: true, beta: { cafe: false }, home: { ...DEFAULT_SETTINGS.home, view: 'overview' as const } };
  await patchSnapshot(f.app, { settings: newSettings });
  await w.waitForTimeout(100);
  // Should land on Overview (the lastFeedMode)
  await expect(w.locator('.hpane .hhead .name')).toHaveText('Overview');
  await expect(w.locator('.cafe-map')).toHaveCount(0);
});

test('removing every agent while the Café shows paints No agents yet, and the Café is gone', async () => {
  f = await launchHome({ settings: { beta: { cafe: true } } });
  const w = f.window;
  // Open the Café
  await w.keyboard.press('Meta+4');
  await expect(w.locator('.cafe-map')).toBeVisible();
  // Remove all sessions
  await patchSnapshot(f.app, { sessions: [], asks: [] });
  await w.waitForTimeout(100);
  // Should show "No agents yet"
  await expect(w.locator('.hnone')).toContainText('No agents yet');
  await expect(w.locator('.cafe-map')).toHaveCount(0);
});

test('flag off: ⌘4 does nothing, the palette has no Show The Café, and no Café file is ever requested', async () => {
  f = await launchHome();
  const urls: string[] = [];
  f.window.on('request', (r) => urls.push(r.url()));
  await f.window.keyboard.press('Meta+4');
  await expect(f.window.locator('.hpane .hhead .name')).not.toHaveText('The Café');
  await f.window.keyboard.press('Meta+Shift+P');
  await f.window.keyboard.type('Café');
  await expect(f.window.getByRole('option', { name: /Show The Café/ })).toHaveCount(0);
  expect(urls.filter((u) => /\/(cafe|three|themes)-[^/]+\.js|\.glb$/.test(u))).toEqual([]);
});

test('switchboard --command view.cafe with the flag off does nothing', async () => {
  f = await launchHome();
  type Api = { executeCommand(id: string): Promise<{ ok: boolean }> };
  await f.window.evaluate(() => (window as unknown as { inbox: Api }).inbox.executeCommand('view.cafe'));
  await f.window.waitForTimeout(100);
  await expect(f.window.locator('.hpane .hhead .name')).toHaveText('Overview');
  await expect(f.window.locator('.cafe-map')).toHaveCount(0);
});
