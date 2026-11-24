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

test('⇧⌘F opens overlay with focus in field', async () => {
  await app!.window.keyboard.press('Shift+Meta+f');
  const overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  await expect(overlay).toBeVisible();
  const field = overlay.locator('input[type="text"]');
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('placeholder', 'Search all sessions');
});

test('typing query triggers search', async () => {
  await app!.window.keyboard.press('Shift+Meta+f');
  const overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  const field = overlay.locator('input[type="text"]');
  await field.fill('xyz');
  // Wait for debounce + search
  await app!.window.waitForTimeout(300);
  // List should have some content (either results or empty state)
  const list = overlay.locator('.pal-list');
  await expect(list).not.toBeEmpty();
});

test('Esc closes overlay', async () => {
  await app!.window.keyboard.press('Shift+Meta+f');
  const overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  await expect(overlay).toBeVisible();
  await app!.window.keyboard.press('Escape');
  await expect(overlay).not.toBeVisible();
});

test('reopening shows same query', async () => {
  await app!.window.keyboard.press('Shift+Meta+f');
  let overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  const field = overlay.locator('input[type="text"]');
  await field.fill('test query');
  await app!.window.keyboard.press('Escape');
  await expect(overlay).not.toBeVisible();
  await app!.window.keyboard.press('Shift+Meta+f');
  overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  const reopenedField = overlay.locator('input[type="text"]');
  await expect(reopenedField).toHaveValue('test query');
});

test('filter controls are present', async () => {
  await app!.window.keyboard.press('Shift+Meta+f');
  const overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  const field = overlay.locator('input[type="text"]');
  await field.fill('x');
  await app!.window.waitForTimeout(300);
  await app!.window.keyboard.press('Tab');
  const filters = overlay.locator('.filters');
  await expect(filters).toBeVisible();
  await expect(filters.locator('select[data-filter="machine"]')).toBeVisible();
  await expect(filters.locator('[data-where="local"]')).toBeVisible();
});

test('dark theme screenshot is readable', async () => {
  await app!.window.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
  });
  await app!.window.keyboard.press('Shift+Meta+f');
  const overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  const field = overlay.locator('input[type="text"]');
  await field.fill('search');
  await app!.window.waitForTimeout(300);
  await expect(overlay).toHaveScreenshot('search-overlay-dark.png', {
    threshold: 0.2,
  });
});
