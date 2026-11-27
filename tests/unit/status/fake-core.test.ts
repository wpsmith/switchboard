// FakeCore's askStatus (ask-for-status Task 3): the e2e tests drive the window against it, so it applies the same rule
// (statusChoice, blockedWhy) to its fixture's facts, records the call, and on a send adds the status item and receipt.
import { describe, expect, test } from 'vitest';
import { FakeCore } from '../../../src/main/fake-core';
import { DEFAULT_SETTINGS } from '../../../src/shared/defaults';
import { DEFAULT_STATUS_PROMPT, hhmm, type StatusFacts } from '../../../src/shared/status';
import type { Session, Snapshot } from '../../../src/shared/types';

const NOW = Date.parse('2026-11-25T14:05:00');
const session = (id: string, name: string, extra: Partial<Session> = {}): Session => ({
  id, machine: 'local', name, cwd: '/Users/me/Projects/demo/eval', transcriptPath: '', pid: 1, status: 'idle',
  target: { kind: 'tmux', machine: 'local', pane: '%1', label: `${name}:0` }, muted: false, lastActivity: NOW, ...extra
});

function fixture(statusFacts?: Record<string, StatusFacts>): string {
  const snap = {
    machines: [{ id: 'local', label: 'This Mac', state: 'connected', since: 0, enabled: true }],
    sessions: [session('s1', 'eval-runner-12'), session('s2', 'legacy-81', { status: 'ended' })],
    asks: [], todos: [], reviews: [], settings: { ...DEFAULT_SETTINGS, status: undefined }, classifierStatus: 'rules-only',
    ...(statusFacts && { statusFacts }), threads: { s1: [] }, now: NOW
  } as unknown as Snapshot;
  return JSON.stringify(snap);
}

describe('FakeCore.askStatus', () => {
  test('a fixture without statusFacts serves an empty record', async () => {
    const f = FakeCore.fromFile(fixture());
    expect((await f.api.getSnapshot()).statusFacts).toEqual({});
  });

  test('recent fixture facts show the update instead; the call is recorded; blocked is held', async () => {
    const last = { itemId: 'u1', ts: NOW - 2 * 60_000, text: 'Pass 2 is done.' };
    const f = FakeCore.fromFile(fixture({ s1: { last, since: 0 } }));
    const r = await f.api.askStatus('s1');
    expect(r).toMatchObject({ asked: false, shown: 'recent', update: last, reason: expect.stringMatching(/^Showing the status from \d\d:\d\d, which you got (1|2) minutes? ago\.$/) });
    expect(f.calls.filter((c) => c.method === 'askStatus')).toEqual([{ method: 'askStatus', args: ['s1'] }]);
    expect(await f.api.askStatus('s2')).toEqual({ asked: false, held: 'blocked', detail: 'The session has ended. Resume it to ask for status.' });
    expect(await f.api.getThread('s1')).toEqual([]);
  });

  test('a send appends the status item and the receipt to the thread, and sets pending', async () => {
    const f = FakeCore.fromFile(fixture());
    const r = await f.api.askStatus('s1', { fresh: true });
    expect(r).toMatchObject({ asked: true, receipt: expect.stringMatching(/^Asked for status at \d\d:\d\d \(Ask anyway\)\. Typed into tmux pane eval-runner-12:0\.$/) });
    const thread = await f.api.getThread('s1');
    expect(thread.map((i) => [i.kind, i.text, i.mark, i.source])).toEqual([
      ['user', DEFAULT_STATUS_PROMPT, 'status', 'app'],
      ['receipt', r.asked ? r.receipt : '', undefined, undefined]
    ]);
    const facts = (await f.api.getSnapshot()).statusFacts.s1;
    expect(facts.pending?.ts).toBeGreaterThanOrEqual(NOW);
    expect(r.asked && r.receipt).toContain(hhmm(facts.pending!.ts));
    expect(await f.api.askStatus('s1')).toMatchObject({ asked: false, shown: 'pending' });
  });
});
