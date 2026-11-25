// Transcript search acceptance (Stage 2): spec 5.3, 5.7, 5.9, 6 (A2).
// MOCK: tests/stubs/claude stands in for Claude Code. tmux is real, on a private server. With { remote: true },
// the Testcontainers sshd image runs real ssh, find and GNU grep over the box's ~/.claude/projects.
import { test, expect } from '@playwright/test';
import { DEFAULT_FILTERS, type SearchFilters, type SearchHit } from '../../src/shared/search';
import { launchAccept, type Accept } from './harness';

let acc: Accept;
let nextId = 100;

const KUBECTL = { command: 'kubectl rollout status deploy/ingest' };
const ROLLED = 'deployment "ingest" successfully rolled out';

/**
 * Runs inbox.search and collects its onSearchEvent pushes in the page, since transcript hits arrive as events after
 * search() returns (spec 5.9). Then waits until every machine the search reached has a final status from an event,
 * so a missing hit means the search found none, not that it hadn't got there yet. Returns every hit, from the
 * results and the events alike (what the renderer's mergeEvent would show).
 */
async function search(query: string, f: Partial<SearchFilters> = {}): Promise<SearchHit[]> {
  const id = ++nextId;
  await acc.window.evaluate(async ({ id, q, f }) => {
    const w = window as any;
    if (!w.__srchEvents) { w.__srchEvents = []; w.inbox.onSearchEvent((e: unknown) => w.__srchEvents.push(e)); }
    w.__srchResults = { ...w.__srchResults, [id]: await w.inbox.search(id, q, f) };
  }, { id, q: query, f: { ...DEFAULT_FILTERS, ...f } });
  const state = () => acc.window.evaluate((id: number) => {
    const w = window as any;
    const r = w.__srchResults[id];
    const events = w.__srchEvents.filter((e: any) => e.id === id);
    const reached = Object.keys(r.machines).filter((m) => r.machines[m].state !== 'offline');
    const last = (m: string) => events.filter((e: any) => e.machine === m).at(-1)?.status.state;
    return {
      settled: reached.every((m) => ['done', 'failed'].includes(last(m))),
      hits: [...r.groups.flatMap((g: any) => g.hits), ...events.flatMap((e: any) => e.hits)],
    };
  }, id);
  await expect.poll(async () => (await state()).settled, { timeout: 30_000, message: `transcript search for “${query}” ends on every machine` }).toBe(true);
  return (await state()).hits;
}

const of = (hits: SearchHit[], sessionId: string) => hits.filter((h) => h.sessionId === sessionId);

/** Waits until Core lists the sessions and testbox is connected: transcript hits map only to listed sessions (5.3). */
async function ready(...ids: string[]): Promise<void> {
  await expect.poll(async () => {
    const snap = await acc.window.evaluate(() => (window as any).inbox.getSnapshot());
    return ids.every((id) => snap.sessions.some((s: { id: string }) => s.id === id))
      && snap.machines.find((m: { id: string }) => m.id === 'testbox')?.state === 'connected';
  }, { timeout: 30_000 }).toBe(true);
}

// Red until Task 12 (Stage 2) is complete.
test.describe.fixme('search transcripts', () => {
  test.afterEach(async () => { await acc?.close(); });

  test('a tool call is found as a transcript hit, locally and on the remote', async () => {
    acc = await launchAccept({ remote: true });
    const local = await acc.addSession('api-7a');
    const remote = await acc.addSession('web-b8', { machine: 'testbox' });
    await local.sayToolRun('Bash', KUBECTL, ROLLED);
    await remote.sayToolRun('Bash', KUBECTL, ROLLED);
    await ready(local.id, remote.id);

    const hits = await search('rollot ingest');
    for (const s of [local, remote]) {
      expect(of(hits, s.id).some((h) => h.source === 'transcript' && h.role === 'tool-call'), `${s.name} has a tool-call hit`).toBe(true);
      expect(of(hits, s.id).some((h) => h.role === 'tool-output'), `${s.name} has no tool-output hit`).toBe(false);
    }

    // The output's words: left out by default, found with Tool output on.
    const off = await search('succesfully ingest');
    for (const s of [local, remote]) expect(of(off, s.id).some((h) => h.role === 'tool-output'), `${s.name}, Tool output off`).toBe(false);
    const on = await search('succesfully ingest', { toolOutput: true });
    for (const s of [local, remote]) expect(of(on, s.id).some((h) => h.role === 'tool-output'), `${s.name}, Tool output on`).toBe(true);
  });

  test('a stored message isn\'t repeated as its transcript line', async () => {
    acc = await launchAccept({ remote: true });
    const s = await acc.addSession('api-7a');
    await s.say('Pinned the base image to node 24.');
    await expect.poll(async () => {
      const items = await acc.window.evaluate((sid: string) => (window as any).inbox.getThread(sid), s.id);
      return items.some((it: { text?: string }) => it.text?.includes('Pinned the base image'));
    }, { timeout: 30_000 }).toBe(true);
    await ready(s.id);

    const hits = of(await search('pinned base'), s.id);
    expect(hits).toHaveLength(1);
    expect(hits[0].source).toBe('message');
  });

  test('the remote search leaves nothing behind', async () => {
    acc = await launchAccept({ remote: true });
    const s = await acc.addSession('web-b8', { machine: 'testbox' });
    await s.sayToolRun('Bash', KUBECTL, ROLLED);
    await ready(s.id);

    const hits = await search('rollot ingest', { toolOutput: true });
    expect(of(hits, s.id).some((h) => h.source === 'transcript'), 'the remote was searched').toBe(true);
    expect(await acc.remote!.changes()).toEqual([]);
  });
});
