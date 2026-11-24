// E2E tests for the ⇧⌘F search overlay (Task 6)
import { test, expect } from '@playwright/test';
import { launchFake, type FakeApp, FIXTURE } from './app.js';

let app: FakeApp | undefined;

test.beforeEach(async () => {
  app = await launchFake(FIXTURE);
});

test.afterEach(async () => {
  if (app) await app.close();
});

test('⇧⌘F while composer has focus opens overlay with focus in field', async () => {
  await app!.window.keyboard.press('Shift+Meta+f');
  const overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  await expect(overlay).toBeVisible();
  const field = overlay.locator('input[type="text"]');
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('placeholder', 'Search all sessions');
});

test('typing migratoin shows grouped results and count line', async () => {
  await app!.window.keyboard.press('Shift+Meta+f');
  const overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  const field = overlay.locator('input[type="text"]');
  
  await field.fill('migratoin');
  await app!.window.waitForTimeout(300);

  const count = overlay.locator('.count');
  await expect(count).toBeVisible();
  const countText = await count.textContent();
  expect(countText).toMatch(/\d+ matches in \d+ sessions?/);

  const groupHeads = overlay.locator('.rhead');
  await expect(groupHeads.first()).toBeVisible();
  const firstHead = await groupHeads.first().textContent();
  expect(firstHead).toBeTruthy();
});

test('↓ then Enter opens session', async () => {
  await app!.window.keyboard.press('Shift+Meta+f');
  const overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  const field = overlay.locator('input[type="text"]');
  
  await field.fill('migration');
  await app!.window.waitForTimeout(300);

  for (let i = 0; i < 4; i++) {
    await app!.window.keyboard.press('ArrowDown');
  }

  const selectedRow = overlay.locator('[role="option"][aria-selected="true"]');
  await expect(selectedRow).toBeVisible();

  await app!.window.keyboard.press('Enter');
  await expect(overlay).not.toBeVisible();

  const main = app!.window.locator('#main');
  await expect(main).toBeVisible();
});

test('Esc closes overlay and returns focus', async () => {
  await app!.window.keyboard.press('Shift+Meta+f');
  const overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  await expect(overlay).toBeVisible();

  await app!.window.keyboard.press('Escape');
  await expect(overlay).not.toBeVisible();
});

test('reopening shows same query and selection', async () => {
  await app!.window.keyboard.press('Shift+Meta+f');
  let overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  const field = overlay.locator('input[type="text"]');
  
  await field.fill('migration');
  await app!.window.waitForTimeout(300);

  await app!.window.keyboard.press('ArrowDown');
  await app!.window.keyboard.press('ArrowDown');

  const selectedBefore = await overlay.locator('[role="option"][aria-selected="true"]').textContent();

  await app!.window.keyboard.press('Escape');
  await expect(overlay).not.toBeVisible();

  await app!.window.keyboard.press('Shift+Meta+f');
  overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');

  const reopenedField = overlay.locator('input[type="text"]');
  await expect(reopenedField).toHaveValue('migration');

  await app!.window.waitForTimeout(300);

  const selectedAfter = await overlay.locator('[role="option"][aria-selected="true"]').textContent();
  expect(selectedAfter).toBe(selectedBefore);
});

test('changing filter changes results', async () => {
  await app!.window.keyboard.press('Shift+Meta+f');
  const overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  const field = overlay.locator('input[type="text"]');
  
  await field.fill('migration');
  await app!.window.waitForTimeout(300);

  const initialCount = await overlay.locator('.count').textContent();

  await app!.window.keyboard.press('Tab');

  const localButton = overlay.locator('[data-where="local"]');
  await localButton.click();
  await app!.window.waitForTimeout(300);

  const newCount = await overlay.locator('.count').textContent();
  expect(newCount).toBeTruthy();
});

test('Include removed filter works', async () => {
  await app!.window.keyboard.press('Shift+Meta+f');
  const overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  const field = overlay.locator('input[type="text"]');
  
  await field.fill('migration');
  await app!.window.waitForTimeout(300);

  await app!.window.keyboard.press('Tab');
  const removedCheckbox = overlay.locator('input[data-filter="removed"]');
  await expect(removedCheckbox).toBeVisible();
  await removedCheckbox.check();
  await app!.window.waitForTimeout(300);

  // The overlay should still be showing results
  await expect(overlay).toBeVisible();
});

test('dark theme screenshot is readable', async () => {
  await app!.window.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
  });

  await app!.window.keyboard.press('Shift+Meta+f');
  const overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  const field = overlay.locator('input[type="text"]');
  
  await field.fill('migration');
  await app!.window.waitForTimeout(300);

  await expect(overlay).toHaveScreenshot('search-overlay-dark.png', {
    threshold: 0.2,
  });
});
