// Home feed acceptance: spec docs/specs/2026-11-21-home-feed-design.md, 5.8 (data) and 6 (testing).
// Written first and committed red (A6); wave 2 of the home feed plan (T1 getFeed, T2 failure asks, T3 marks) turns them green.
// Marks and failures come from real transcripts, so these run the built app against real tmux and the stub transcript.
// MOCK: tests/stubs/claude stands in for Claude Code (main spec 7). tmux is real, on a private server.
import { test, expect } from '@playwright/test';
import type { Ask, FeedEntry, Snapshot } from '../../src/shared/types';
import { launchAccept, type Accept } from './harness';

interface Inbox { getFeed(since: number): Promise<FeedEntry[]>; getSnapshot(): Promise<Snapshot> }

let acc: Accept;
test.beforeEach(async () => { acc = await launchAccept(); });
test.afterEach(async () => { await acc?.close(); });

// Discovery polls every 3 s, and a loaded Mac reads transcripts slowly (stage 1's DETECT_MS, Ruling 40).
const DETECT_MS = 15_000;

const feed = () => acc.window.evaluate(() => (window as unknown as { inbox: Inbox }).inbox.getFeed(0));
const snapshot = () => acc.window.evaluate(() => (window as unknown as { inbox: Inbox }).inbox.getSnapshot());
const openAsks = async () => (await snapshot()).asks.filter((a: Ask) => a.state === 'open');
const entry = async (text: string) => (await feed()).find((e) => e.item.text === text);
// turnFinished runs only when the discovery poll sees busy turn into idle, so wait until the app has seen busy.
const seenBusy = (name: string) => expect.poll(async () => (await snapshot()).sessions.find((x) => x.name === name)?.status,
  { message: `${name} reads busy`, timeout: DETECT_MS }).toBe('busy');

test.describe('home feed', () => {
  // Spec 5.8 (2): "Also update: status requests typed in the terminal (onUserItem with source: 'terminal') now count too.
  //           They are the scroll-past case this feature exists for."
  // Spec 5.8 (3): "FeedEntry = { item: ThreadItem; asked?: ThreadItem }. asked is the user's status request, for an update."
  test('a status request typed in the pane, then the reply, is an update in getFeed', async () => {
    const s = await acc.addSession('api-7a');
    await s.typeInTerminal('Give me an update on the export.');
    await s.say('Export: pass 2 of 3 is done.');
    await expect.poll(async () => {
      const e = await entry('Export: pass 2 of 3 is done.');
      return e && { mark: e.item.mark, asked: e.asked?.text };
    }, { message: 'the reply is an update in getFeed', timeout: DETECT_MS })
      .toEqual({ mark: 'update', asked: 'Give me an update on the export.' });
  });

  // Spec 5.8 (2): "Turn-end: set by turnFinished on that session's last agent item since its last user item."
  test("a turn's last agent line gets turn-end", async () => {
    const s = await acc.addSession('docs-91');
    await s.setStatus('busy');
    await seenBusy('docs-91');
    await s.say('Totals match last month.');
    await s.setStatus('idle');
    await expect.poll(async () => (await entry('Totals match last month.'))?.item.mark,
      { message: 'the last agent line is marked turn-end', timeout: DETECT_MS }).toBe('turn-end');
  });

  // Spec 5.8 (1): "When a session goes idle and its last agent item is an API error, core raises an ask of the new kind
  //           failure, with blocked: true. The question is "The turn stopped with an error." The context is the error text".
  // Spec 6: "an API error followed by idle raises one failure ask and one failed notification, and a later send closes it".
  test('an API error, then idle, raises one failure ask with a failed panel', async () => {
    const s = await acc.addSession('eval-12');
    await s.setStatus('busy');
    await seenBusy('eval-12');
    await s.sayApiError('API Error: 529 overloaded. Retried 10 times, then stopped.');
    await s.setStatus('idle');

    await expect.poll(async () => (await openAsks()).filter((a) => a.kind === 'failure').length,
      { message: 'one open failure ask', timeout: DETECT_MS }).toBe(1);
    const [ask] = (await openAsks()).filter((a) => a.kind === 'failure');
    expect(ask.question).toBe('The turn stopped with an error.');
    expect(ask.context).toContain('529 overloaded');

    await expect(acc.window.getByText('Waiting on you (1)')).toBeVisible({ timeout: DETECT_MS });
    await expect.poll(async () => {
      for (const p of await acc.panels()) {
        const text = await p.locator('body').innerText();
        if (text.includes('eval-12') && text.includes('The turn stopped with an error.')) return true;
      }
      return false;
    }, { message: 'a failed panel for eval-12', timeout: DETECT_MS }).toBe(true);

    await s.typeInTerminal('continue');
    await expect(acc.window.getByText('Waiting on you (0)')).toBeVisible({ timeout: DETECT_MS });
  });
});
