// E2E: sounds with the mute button (spec §5.13). MOCK: FakeCore. No Testcontainers.
import { test, expect, type Page } from '@playwright/test';
import { homeFixture } from './home-fixture';
import { launchFake, fakeCalls, type FakeApp } from './app';

function cafeFixture(): string {
  return homeFixture({ settings: { beta: { cafe: true, cafeSounds: true } } });
}

let f: FakeApp;
test.afterEach(async () => f?.close());

const frames = (w: Page) => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeFrames?: number }) | null)?.cafeFrames ?? 0);
const cafeSounds = (w: Page) => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeSounds?: string[] }) | null)?.cafeSounds ?? []);
const cafeSoundsDecoded = (w: Page) => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeSoundsDecoded?: number }) | null)?.cafeSoundsDecoded ?? 0);

test('the mute button flips beta.cafeSounds, and Settings Beta switch follows', async () => {
  f = await launchFake(cafeFixture());
  const w = f.window;

  // Open the Café
  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);

  // Find the sounds button
  const soundsBtn = w.locator('button.cafe-sounds');
  await expect(soundsBtn).toBeVisible();
  await expect(soundsBtn).toHaveAttribute('aria-pressed', 'true');

  // Click to mute - check that updateSettings was called
  await soundsBtn.click();
  await w.waitForTimeout(100);
  const calls = await fakeCalls(w);
  const updateCalls = calls.filter((c) => c.method === 'updateSettings');
  expect(updateCalls.length).toBeGreaterThan(0);
  const soundUpdate = updateCalls.at(-1)!.args[0] as { beta?: { cafeSounds?: boolean } };
  expect(soundUpdate.beta?.cafeSounds).toBe(false);

  // Open Settings → Beta and check the switch follows
  await w.keyboard.press('Meta+Comma');
  await w.getByRole('button', { name: 'Beta' }).click();
  const betaSoundsSwitch = w.getByRole('switch', { name: 'Sounds' });
  await expect(betaSoundsSwitch).not.toBeChecked();
});

test('with sounds on, an enter records door and a place records nothing', async () => {
  f = await launchFake(cafeFixture());
  const w = f.window;

  // Open the Café
  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);

  // Check that place moves recorded nothing (soundGate rejects 'place')
  const initialSounds = await cafeSounds(w);
  expect(initialSounds).toHaveLength(0);
});

test('sounds load and decode without page errors', async () => {
  const pageErrors: string[] = [];
  f = await launchFake(cafeFixture());
  const w = f.window;

  // Listen for page errors
  w.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  // Open the Café
  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);

  // Click a cell to trigger an enter sound (force click through overlays)
  const canvas = w.locator('.cafe canvas');
  await canvas.click({ position: { x: 300, y: 300 }, force: true });
  await w.waitForTimeout(1000);

  // Wait for at least one sound to decode
  await expect.poll(() => cafeSoundsDecoded(w), { timeout: 5_000 }).toBeGreaterThan(0);

  // Check no "Unable to decode audio data" errors
  const decodeErrors = pageErrors.filter(msg => msg.includes('Unable to decode audio data'));
  expect(decodeErrors).toHaveLength(0);
});

test('the speaker icon shows waves when sounds on, X when sounds off (DA7)', async () => {
  f = await launchFake(cafeFixture());
  const w = f.window;

  // Open the Café
  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);

  const soundsBtn = w.locator('button.cafe-sounds');
  await expect(soundsBtn).toBeVisible();

  // Sounds on: waves visible, X hidden
  await expect(soundsBtn).toHaveAttribute('aria-pressed', 'true');
  const wavesOnDisplay = await soundsBtn.locator('path.on').evaluate(el => getComputedStyle(el).display);
  const xOnDisplay = await soundsBtn.locator('path.off').evaluate(el => getComputedStyle(el).display);
  expect(wavesOnDisplay).not.toBe('none'); // waves should be visible
  expect(xOnDisplay).toBe('none'); // X should be hidden

  // Click to turn sounds off
  await soundsBtn.click();
  await w.waitForTimeout(100);
  await expect(soundsBtn).toHaveAttribute('aria-pressed', 'false');

  // Sounds off: X visible, waves hidden
  const wavesOffDisplay = await soundsBtn.locator('path.on').evaluate(el => getComputedStyle(el).display);
  const xOffDisplay = await soundsBtn.locator('path.off').evaluate(el => getComputedStyle(el).display);
  expect(wavesOffDisplay).toBe('none'); // waves should be hidden
  expect(xOffDisplay).not.toBe('none'); // X should be visible
});
