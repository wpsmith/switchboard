// Archiving agents (spec 6.11): the header's Archive button hides the agent in an Archived section, and it comes
// back by itself once anything happens. MOCK: FakeCore stands in for Core; its patch applies Core's wokeUp rule,
// which the core unit tests ("archiving agents") cover on the real Core.
import { test, expect } from '@playwright/test';
import type { Snapshot } from '../../src/shared/types';
import { fakeCalls, launchFake, openAgent, patchSnapshot, type FakeApp } from './app';

const SONG = '5e550005-0000-4000-8000-000000000005';
let f: FakeApp;

const row = (name: string) => f.window.locator('.side .item.compact[data-go]').filter({ has: f.window.locator('.name', { hasText: new RegExp(`^${name}$`) }) });
const archHead = () => f.window.locator('.side .grp[data-sec="archived"]');

test.beforeEach(async () => {
  f = await launchFake();
});
test.afterEach(async () => f?.close());

test('Archive moves the agent to Archived (N); new activity brings it back', async () => {
  await openAgent(f.window, 'song-7e');
  await f.window.locator('.main').getByRole('button', { name: "Archive — returns when it's active again", exact: true }).click();
  await expect.poll(async () => (await fakeCalls(f.window)).filter((c) => c.method === 'archiveSession').map((c) => c.args)).toEqual([[SONG]]);
  await expect(row('song-7e')).toHaveCount(0);
  await expect(f.window.locator('.main .head .name')).not.toHaveText('song-7e'); // the next agent shows
  await expect(archHead()).toHaveText('Archived (1)');
  await expect(archHead()).toHaveAttribute('aria-expanded', 'false'); // collapsed the first time
  await archHead().click();
  await expect(f.window.locator('.side .trashed', { hasText: 'song-7e' }).getByRole('button', { name: 'Restore song-7e' })).toBeVisible();

  // A new message: its lastActivity moves on.
  const snap = await f.window.evaluate(() => (window as unknown as { inbox: { getSnapshot(): Promise<Snapshot> } }).inbox.getSnapshot());
  await patchSnapshot(f.app, { sessions: snap.sessions.map((s) => (s.id === SONG ? { ...s, lastActivity: s.lastActivity + 60_000 } : s)) });
  await expect(row('song-7e')).toHaveCount(1);
  await expect(archHead()).toHaveCount(0);
});
