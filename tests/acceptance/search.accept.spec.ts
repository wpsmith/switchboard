// Search acceptance: spec 5.9, 5.1, 5.6, 5.7, 6 (acceptance tests).
// MOCK: tests/stubs/claude stands in for Claude Code. tmux is real, on a private server. With { remote: true },
// the Testcontainers sshd image runs real ssh and grep.
import { test, expect } from '@playwright/test';
import { launchAccept, type Accept } from './harness';

let acc: Accept;

/** inbox.search, with DEFAULT_FILTERS (src/shared/search.ts) less transcripts (Stage 1). One evaluate argument: Playwright passes no second. */
const FILTERS = { machine: 'all', where: 'all', since: 'any', messages: true, transcripts: false, toolOutput: false, removed: false };
const search = (query: string) =>
  acc.window.evaluate(([q, f]) => (window as any).inbox.search(1, q, f), [query, FILTERS] as const);

/**
 * Waits until Core has stored what the session said. Only then may a search run: the stored search caches the
 * index's vocabulary for 60 s (spec 5.9), so a search before the item is stored can't expand a typo to its words
 * for that minute (an exact prefix still matches).
 */
async function stored(id: string, text: string): Promise<void> {
  await expect.poll(async () => {
    const items = await acc.window.evaluate((sid: string) => (window as any).inbox.getThread(sid), id);
    return items.some((it: { text?: string }) => it.text?.includes(text));
  }, { timeout: 30_000 }).toBe(true);
}

test.describe('search', () => {
  test.afterEach(async () => { await acc?.close(); });

  test('a typo finds what a local session said', async () => {
    acc = await launchAccept({ remote: true });
    const s = await acc.addSession('api-7a');
    await s.say('The migration lock timed out after 30 s.');
    await stored(s.id, 'migration lock');

    // Poll for search results with a typo
    await expect.poll(async () => {
      const result = await search('migratoin lock');
      return result.groups.length === 1
        && result.groups[0].sessionId === s.id
        && result.groups[0].hits.length > 0
        && result.groups[0].hits[0].snippet.text.includes('migration');
    }, { timeout: 10_000 }).toBe(true);
  });

  test('a paused remote\'s stored messages are still found', async () => {
    acc = await launchAccept({ remote: true });
    const s = await acc.addSession('web-b8', { machine: 'testbox' });
    await s.say('Rate limit reached on the search API.');
    await stored(s.id, 'Rate limit');

    // Search finds it while the machine is connected
    await expect.poll(async () => {
      const result = await search('rate limt');
      return result.groups.length > 0 && result.groups[0].sessionId === s.id;
    }, { timeout: 10_000 }).toBe(true);

    // Pause the remote
    await acc.remote!.pause();

    // Poll until the machine isn't connected: only a failed probe says so, and a probe waits up to 15 s
    // (src/main/machines/machine.ts), so allow 30 s, as stage4.accept.spec.ts does.
    await expect.poll(async () => {
      const snapshot = await acc.window.evaluate(() => (window as any).inbox.getSnapshot());
      const machine = snapshot.machines.find((m: any) => m.id === 'testbox');
      return machine?.state !== 'connected';
    }, { timeout: 30_000 }).toBe(true);

    // Search for it with a typo
    const result = await search('rate limt');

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
    await stored(s.id, 'migration lock');

    // Press Meta+Shift+F to open search overlay
    await acc.window.keyboard.press('Meta+Shift+F');

    // Type the search query with a typo
    await acc.window.keyboard.type('migratoin');

    // Once the results are in (after the debounce), ArrowDown moves onto the first
    await expect(acc.window.getByRole('dialog', { name: 'Search all sessions' }).locator('.rrow .snip').first()).toContainText(/migration/i);
    await acc.window.keyboard.press('ArrowDown');

    // Press Enter to open
    await acc.window.keyboard.press('Enter');

    // The session should open and findbar should show "1 of 1"
    await expect(acc.window.locator('.findbar')).toContainText('1 of 1');
  });

  test('the sidebar field searches in place, and ⌘↵ opens the Search view', async () => {
    acc = await launchAccept({ remote: true });
    const s = await acc.addSession('api-7a');
    await s.say('The migration lock timed out after 30 s.');
    await stored(s.id, 'migration lock');

    await acc.window.locator('.side-search input').fill('migratoin');
    await expect(acc.window.locator('#side-list .rrow .snip').first()).toContainText(/migration/i);

    await acc.window.keyboard.press('Meta+Enter');
    const view = acc.window.locator('.main').getByRole('region', { name: 'Search', exact: true });
    await expect(view.getByRole('combobox', { name: 'Search all sessions' })).toHaveValue('migratoin');
  });
});
