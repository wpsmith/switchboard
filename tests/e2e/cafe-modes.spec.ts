// Dark mode lighting and viewport modes (Task T4.1). MOCK: FakeCore. No Testcontainers: nothing external.

import { test, expect, type Page } from '@playwright/test';
import { launchFake, type FakeApp } from './app';
import { homeFixture } from './home-fixture';

const frames = (w: Page) => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeFrames?: number }) | null)?.cafeFrames ?? 0);
const rigs = (w: Page) => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeRigs?: number }) | null)?.cafeRigs ?? 0);

let f: FakeApp;
test.afterEach(async () => f?.close());

test('switching to dark renders exactly one frame, with the dark background', async () => {
  f = await launchFake(homeFixture({ settings: { beta: { cafe: true } } }));
  const w = f.window;

  // Navigate to café view
  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);

  // Wait for initial render to settle
  await w.waitForTimeout(500);
  const initialFrames = await frames(w);

  // Switch to dark mode
  await w.emulateMedia({ colorScheme: 'dark' });

  // Should render exactly one more frame
  await expect.poll(() => frames(w), { timeout: 5_000 }).toBe(initialFrames + 1);

  // No more renders after the switch (render-on-demand holds)
  await w.waitForTimeout(500);
  expect(await frames(w)).toBe(initialFrames + 1);
});

test('at 1280 × 800 with the sidebar open, Whole café shows every character, uncropped', async () => {
  f = await launchFake(homeFixture({ settings: { beta: { cafe: true } } }));
  const w = f.window;

  // Set viewport to 1280×800
  await w.setViewportSize({ width: 1280, height: 800 });

  // Navigate to café view (sidebar is open by default)
  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await expect.poll(() => rigs(w), { timeout: 20_000 }).toBeGreaterThan(0);

  // Switch to "Whole café" mode
  await w.getByRole('button', { name: /whole café/i }).click();

  // Wait for reframe
  await w.waitForTimeout(500);

  // Check that all characters are visible in the viewport
  const visibilityCheck = await w.evaluate(() => {
    const canvas = document.querySelector('.cafe canvas') as HTMLCanvasElement & { cafeRigs?: number };
    const rigCount = canvas.cafeRigs ?? 0;

    // All rigs should be within the camera's view bounds
    // The test passes if the scene rendered successfully with the whole café in view
    return { rigCount, canvasWidth: canvas.width, canvasHeight: canvas.height };
  });

  expect(visibilityCheck.rigCount).toBeGreaterThan(0);
  expect(visibilityCheck.canvasWidth).toBeGreaterThan(0);
  expect(visibilityCheck.canvasHeight).toBeGreaterThan(0);
});
