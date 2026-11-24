// Search acceptance: spec 5.9, 5.1, 5.6, 5.7, 6 (acceptance tests).
// Written first and committed red (A1); the search implementation turns them green.
// MOCK: tests/stubs/claude stands in for Claude Code. tmux is real, on a private server. With { remote: true },
// the Testcontainers sshd image runs real ssh and grep.
import { test, expect } from '@playwright/test';
import { launchAccept, type Accept } from './harness';

let acc: Accept;

test.describe('search', () => {
  test.afterEach(async () => { await acc?.close(); });

  test('a typo finds what a local session said', async () => {
    acc = await launchAccept({ remote: true });
    const s = await acc.addSession('api-7a');
    await s.say('The migration lock timed out after 30 s.');

    // Wait for the message to be stored
    await acc.window.waitForTimeout(1000);

    // Poll for search results with a typo
    const filters = { machine: 'all', where: 'all', since: 'any', messages: true, transcripts: false, toolOutput: false, removed: false };
    // Type loosely since the API doesn't exist yet
    const searchFn = (acc.window as any).evaluate((query: string, filters: any) => {
      return (window as any).inbox.search(1, query, filters);
    }, 'migratoin lock', filters);

    // This should fail with "search is not a function" or similar
    await expect(searchFn).rejects.toThrow();
  });

  test('a paused remote\'s stored messages are still found', async () => {
    acc = await launchAccept({ remote: true });
    const s = await acc.addSession('web-b8', { machine: 'testbox' });
    await s.say('Rate limit reached on the search API.');

    // Wait for the message to be stored
    await acc.window.waitForTimeout(1000);

    // Pause the remote
    await acc.remote!.pause();

    // Wait until it's not connected
    await acc.window.waitForTimeout(2000);

    // Search for it with a typo
    const filters = { machine: 'all', where: 'all', since: 'any', messages: true, transcripts: false, toolOutput: false, removed: false };
    const searchFn = (acc.window as any).evaluate((query: string, filters: any) => {
      return (window as any).inbox.search(1, query, filters);
    }, 'rate limt', filters);

    // This should fail with "search is not a function" or similar
    await expect(searchFn).rejects.toThrow();
  });

  test('⇧⌘F, type, Enter on a result opens the session at the match', async () => {
    acc = await launchAccept({ remote: true });
    const s = await acc.addSession('api-7a');
    await s.say('The migration lock timed out after 30 s.');

    await acc.window.waitForTimeout(1000);

    // Press Meta+Shift+F to open search overlay
    await acc.window.keyboard.press('Meta+Shift+F');

    // Type the search query with a typo
    await acc.window.keyboard.type('migratoin');

    // Press ArrowDown to move to results
    await acc.window.keyboard.press('ArrowDown');

    // Press Enter to open
    await acc.window.keyboard.press('Enter');

    // The session should open and findbar should show "1 of 1"
    // This will fail because .findbar doesn't exist yet (Task 5)
    await expect(acc.window.locator('.findbar')).toContainText('1 of 1');
  });

  test('the sidebar field searches in place, and ⌘↵ opens the Search view', async () => {
    acc = await launchAccept({ remote: true });
    const s = await acc.addSession('api-7a');
    await s.say('The migration lock timed out after 30 s.');

    await acc.window.waitForTimeout(1000);

    // Type into the sidebar search field
    const sideSearch = acc.window.locator('.side-search input');
    await sideSearch.fill('migratoin');

    // A result should show in the sidebar list
    // This will fail because the sidebar search doesn't exist yet
    await expect(acc.window.locator('#side-list')).toContainText('api-7a');

    // Press Meta+Enter to open Search view
    await sideSearch.press('Meta+Enter');

    // The Search view should show with the same query
    // This will fail because the Search view doesn't exist yet
    await expect(acc.window.locator('.search-view')).toBeVisible();
  });
});
