// Search acceptance: spec 5.9, 5.1, 5.6, 5.7, 6 (acceptance tests).
// Written first and committed red (A1); the search implementation turns them green.
// MOCK: tests/stubs/claude stands in for Claude Code. tmux is real, on a private server. With { remote: true },
// the Testcontainers sshd image runs real ssh and grep.
import { test, expect } from '@playwright/test';
import { launchAccept, type Accept } from './harness';

let acc: Accept;

// Red until Stage 1 is complete: Task 9 (the W6 hand-off) turns this describe back on.
test.describe.fixme('search', () => {
  test.afterEach(async () => { await acc?.close(); });

  test('a typo finds what a local session said', async () => {
    acc = await launchAccept({ remote: true });
    const s = await acc.addSession('api-7a');
    await s.say('The migration lock timed out after 30 s.');

    // Wait for the message to be stored
    await acc.window.waitForTimeout(1000);

    // Poll for search results with a typo
    const filters = { machine: 'all', where: 'all', since: 'any', messages: true, transcripts: false, toolOutput: false, removed: false };
    const result = await expect.poll(async () => {
      return acc.window.evaluate((query: string, filters: any) => {
        return (window as any).inbox.search(1, query, filters);
      }, 'migratoin lock', filters);
    }, { timeout: 10_000 }).resolves.toBeDefined();

    // Should have one group for that session
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].sessionId).toBe(s.id);

    // Should have a hit whose snippet contains "migration"
    expect(result.groups[0].hits.length).toBeGreaterThan(0);
    expect(result.groups[0].hits[0].snippet.text).toContain('migration');
  });

  test('a paused remote\'s stored messages are still found', async () => {
    acc = await launchAccept({ remote: true });
    const s = await acc.addSession('web-b8', { machine: 'testbox' });
    await s.say('Rate limit reached on the search API.');

    // Wait for the message to be stored
    await acc.window.waitForTimeout(1000);

    // Pause the remote
    await acc.remote!.pause();

    // Poll until the machine isn't connected
    await expect.poll(async () => {
      const snapshot = await acc.window.evaluate(() => (window as any).inbox.getSnapshot());
      return snapshot.machines.testbox?.state !== 'connected';
    }, { timeout: 10_000 }).toBe(true);

    // Search for it with a typo
    const filters = { machine: 'all', where: 'all', since: 'any', messages: true, transcripts: false, toolOutput: false, removed: false };
    const result = await acc.window.evaluate((query: string, filters: any) => {
      return (window as any).inbox.search(1, query, filters);
    }, 'rate limt', filters);

    // The hit should be there
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].sessionId).toBe(s.id);
    expect(result.groups[0].hits.length).toBeGreaterThan(0);

    // And the machine should be offline
    expect(result.machines.testbox.state).toBe('offline');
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
});
