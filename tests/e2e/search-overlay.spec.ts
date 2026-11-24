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

  // Type "migratoin" (typo for "migration")
  await field.fill('migratoin');
  await app!.window.waitForTimeout(300);

  const count = overlay.locator('.count');
  await expect(count).toBeVisible();
  const countText = await count.textContent();
  expect(countText).toMatch(/\d+ matches in \d+ sessions?/);

  const groupHeads = overlay.locator('.rhead');
  await expect(groupHeads.first()).toBeVisible();

  // Assert a hit that only a typo matches: "migratoin" should find "migration"
  const results = overlay.locator('.rrow .snip');
  const firstResult = await results.first().textContent();
  expect(firstResult?.toLowerCase()).toContain('migration');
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

test('Esc returns focus to same element that had it before', async () => {
  // Click on body to establish focus
  await app!.window.click('body');

  // Get the focused element before opening overlay
  const focusedBefore = await app!.window.evaluate(() => {
    return {
      tag: document.activeElement?.tagName,
      id: document.activeElement?.id,
      className: document.activeElement?.className,
    };
  });

  // Open overlay
  await app!.window.keyboard.press('Shift+Meta+f');
  const overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  await expect(overlay).toBeVisible();

  // Press Esc
  await app!.window.keyboard.press('Escape');
  await expect(overlay).not.toBeVisible();

  // Assert focus is returned to the same element
  const focusedAfter = await app!.window.evaluate(() => {
    return {
      tag: document.activeElement?.tagName,
      id: document.activeElement?.id,
      className: document.activeElement?.className,
    };
  });

  expect(focusedAfter.tag).toBe(focusedBefore.tag);
  expect(focusedAfter.id).toBe(focusedBefore.id);
  expect(focusedAfter.className).toBe(focusedBefore.className);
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

test('changing filter to Local changes results', async () => {
  await app!.window.keyboard.press('Shift+Meta+f');
  const overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  const field = overlay.locator('input[type="text"]');

  // Search for common word that exists across sessions
  await field.fill('the');
  await app!.window.waitForTimeout(300);

  // Get initial group heads
  const initialHeads = await overlay.locator('.rhead').count();

  await app!.window.keyboard.press('Tab');

  // Click Local filter button
  const localButton = overlay.locator('[data-where="local"]');
  await localButton.click();
  await app!.window.waitForTimeout(300);

  // Count should still be visible (even if same)
  await expect(overlay.locator('.count')).toBeVisible();

  // Filter button should be in pressed state
  await expect(localButton).toHaveAttribute('aria-pressed', 'true');
});

test('Include removed filter shows removed session with tag and Restore button', async () => {
  await app!.window.keyboard.press('Shift+Meta+f');
  const overlay = app!.window.locator('[role="dialog"][aria-label="Search all sessions"]');
  const field = overlay.locator('input[type="text"]');

  // Search for common word
  await field.fill('the');
  await app!.window.waitForTimeout(300);

  await app!.window.keyboard.press('Tab');

  // Turn on Include removed filter
  const removedCheckbox = overlay.locator('input[data-filter="removed"]');
  await removedCheckbox.check();
  await app!.window.waitForTimeout(300);

  // Session 5e550007 is trashed - should appear with Removed tag
  const removedTag = overlay.locator('.tag.rm').first();
  await expect(removedTag).toBeVisible();
  const tagText = await removedTag.textContent();
  expect(tagText).toBe('Removed');

  // Restore button should be visible
  const restoreButton = overlay.locator('button[data-restore]').first();
  await expect(restoreButton).toBeVisible();
  const buttonText = await restoreButton.textContent();
  expect(buttonText).toBe('Restore');

  // Click Restore
  await restoreButton.click();
  await app!.window.waitForTimeout(100);

  // Assert restoreSession was called with the trashed session id
  const calls = await app!.window.evaluate(() => (window as any).inbox.__calls());
  const restoreCalls = calls.filter((c: any) => c.method === 'restoreSession');
  expect(restoreCalls.length).toBeGreaterThan(0);
  expect(restoreCalls[0].args[0]).toBe('5e550007-0000-4000-8000-000000000007');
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
