import { afterEach, describe, expect, test } from 'vitest';
import { dayStarts, focusQueue, groupFeed, isNew, needsOrder, openNeeds, type FeedGroups, type FeedRow } from '../../../src/renderer/home/order';
import type { Ask, FeedEntry, Session, ThreadItem } from '../../../src/shared/types';

const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).getTime(); // November 2026, local time
const NOW = at(20, 15);

const session = (id: string, over: Partial<Session> = {}): Session => ({
  id, machine: 'local', name: id, cwd: `/Users/me/Projects/demo/${id}`, transcriptPath: `/Users/me/.claude/projects/demo/${id}.jsonl`,
  pid: null, status: 'idle', target: { kind: 'none' }, muted: false, lastActivity: 0, seenAt: 0, ...over
});

const ask = (id: string, sessionId: string | null, since: number, over: Partial<Ask> = {}): Ask => ({
  id, sessionId, machine: 'local', kind: 'text', itemId: null, question: `q ${id}`, context: '', options: [],
  blocked: true, since, state: 'open', answerItemId: null, closedAt: null, ...over
});

let n = 0;
const item = (sessionId: string, ts: number, over: Partial<ThreadItem> = {}): ThreadItem => ({
  id: `i${++n}`, sessionId, kind: 'agent', ts, text: 'text', ...over
});
const update = (s: string, ts: number): FeedEntry => ({ item: item(s, ts, { mark: 'update' }) });
const turn = (s: string, ts: number, over: Partial<ThreadItem> = {}): FeedEntry => ({ item: item(s, ts, { mark: 'turn-end', ...over }) });
const receipt = (s: string, ts: number, askId?: string): FeedEntry => ({ item: item(s, ts, { kind: 'receipt', askId }) });
const gap = (s: string, ts: number): FeedEntry => ({ item: item(s, ts, { kind: 'gap' }) });

const sessions = ['api-7a', 'docs-91', 'eval-12', 'web-b8'].map(id => session(id));

const feed = (o: Partial<Parameters<typeof groupFeed>[0]>): FeedGroups =>
  groupFeed({ asks: [], entries: [], sessions, now: NOW, homeSeenAt: NOW - 1, sortOrder: 'oldest', visit: new Map(), ...o });

const tsOf = (r: FeedRow): number => {
  switch (r.kind) {
    case 'need': case 'done': return r.ask.since;
    case 'update': case 'turn': return r.entry.item.ts;
    case 'turns': return r.entries[0]!.item.ts;
    case 'history': return r.ts;
  }
};
const needIds = (rows: FeedRow[]) => rows.map(r => (r.kind === 'need' || r.kind === 'done' ? r.ask.id : '?'));

describe('needsOrder and focusQueue', () => {
  const asks = [
    ask('w11', 'api-7a', at(20, 11), { blocked: false }),
    ask('b1030', 'docs-91', at(20, 10, 30)),
    ask('w09', 'eval-12', at(20, 9), { blocked: false }),
    ask('b10', 'web-b8', at(20, 10))
  ];

  test('blocked first, then by since in the sort order', () => {
    expect(needsOrder(asks, 'oldest').map(a => a.id)).toEqual(['b10', 'b1030', 'w09', 'w11']);
    expect(needsOrder(asks, 'newest').map(a => a.id)).toEqual(['b1030', 'b10', 'w11', 'w09']);
  });

  test('focusQueue is the oldest order and leaves its input alone', () => {
    const before = asks.map(a => a.id);
    expect(focusQueue(asks).map(a => a.id)).toEqual(['b10', 'b1030', 'w09', 'w11']);
    expect(asks.map(a => a.id)).toEqual(before);
  });

  test('groupFeed orders Needs you blocked first in both sort orders', () => {
    expect(needIds(feed({ asks, sortOrder: 'oldest' }).needs)).toEqual(['b10', 'b1030', 'w09', 'w11']);
    expect(needIds(feed({ asks, sortOrder: 'newest' }).needs)).toEqual(['b1030', 'b10', 'w11', 'w09']);
  });
});

describe('openNeeds', () => {
  test('keeps open asks, machine asks, and drops closed ones and trashed sessions', () => {
    const ss = [session('api-7a'), session('old-3d', { trashedAt: at(20, 8) })];
    const asks = [
      ask('a', 'api-7a', at(20, 9)),
      ask('m', null, at(20, 9), { kind: 'machine', machine: 'build-box' }),
      ask('t', 'old-3d', at(20, 9)),
      ask('c', 'api-7a', at(20, 9), { state: 'handled', closedAt: at(20, 10) })
    ];
    expect(openNeeds(asks, ss).map(a => a.id)).toEqual(['a', 'm']);
  });
});

describe('isNew', () => {
  const s = session('api-7a', { seenAt: at(20, 12) });
  const HOME = at(20, 11);

  test('false at or before homeSeenAt or seenAt, true after both', () => {
    expect(isNew(update('api-7a', at(20, 11)), s, at(20, 13))).toBe(false);
    expect(isNew(update('api-7a', HOME), s, HOME)).toBe(false);
    expect(isNew(update('api-7a', at(20, 12)), s, HOME)).toBe(false);
    expect(isNew(update('api-7a', at(20, 12, 1)), s, HOME)).toBe(true);
    expect(isNew(turn('api-7a', at(20, 12, 1)), s, HOME)).toBe(true);
  });

  test('unset homeSeenAt and seenAt count as 0', () => {
    expect(isNew(update('api-7a', 1), session('api-7a', { seenAt: undefined }), undefined)).toBe(true);
  });

  test('a muted session: turn-end is not new, update is', () => {
    const m = session('api-7a', { muted: true });
    expect(isNew(turn('api-7a', at(20, 14)), m, HOME)).toBe(false);
    expect(isNew(update('api-7a', at(20, 14)), m, HOME)).toBe(true);
  });

  test('receipts and gaps are never new', () => {
    expect(isNew(receipt('api-7a', at(20, 14)), s, HOME)).toBe(false);
    expect(isNew(gap('api-7a', at(20, 14)), s, HOME)).toBe(false);
  });
});

describe('groupFeed', () => {
  test('an open ask from three days ago, and a muted agent\'s ask, stay in needs', () => {
    const ss = [...sessions, session('song-7e', { muted: true })];
    const g = feed({ sessions: ss, asks: [ask('old', 'api-7a', at(17, 9)), ask('mute', 'song-7e', at(20, 14))] });
    expect(needIds(g.needs)).toEqual(['old', 'mute']);
    expect([...g.fresh, ...g.earlier, ...g.yesterday]).toEqual([]);
  });

  test('time order in earlier follows the sort order', () => {
    const entries = [update('api-7a', at(20, 9)), gap('docs-91', at(20, 11)), turn('eval-12', at(20, 10))];
    expect(feed({ entries }).earlier.map(tsOf)).toEqual([at(20, 9), at(20, 10), at(20, 11)]);
    expect(feed({ entries, sortOrder: 'newest' }).earlier.map(tsOf)).toEqual([at(20, 11), at(20, 10), at(20, 9)]);
  });

  test('fresh holds new updates and turns, sorted; old ones go to earlier with isNew false', () => {
    const g = feed({ homeSeenAt: at(20, 12), entries: [update('api-7a', at(20, 14)), turn('docs-91', at(20, 13)), update('eval-12', at(20, 11))] });
    expect(g.fresh.map(r => r.kind)).toEqual(['turn', 'update']);
    expect(g.fresh.map(tsOf)).toEqual([at(20, 13), at(20, 14)]);
    expect(g.earlier).toEqual([expect.objectContaining({ kind: 'update', isNew: false })]);
    expect(g.fresh[1]).toEqual(expect.objectContaining({ isNew: true }));
  });

  test('a muted agent\'s new turn-end lands in earlier, not fresh', () => {
    const g = feed({ sessions: [session('song-7e', { muted: true })], homeSeenAt: 0, entries: [turn('song-7e', at(20, 14))] });
    expect(g.fresh).toEqual([]);
    expect(g.earlier.map(r => r.kind)).toEqual(['turn']);
  });

  test('a trashed or missing session\'s update, turn, receipt and closed ask are left out', () => {
    const ss = [session('old-3d', { trashedAt: at(20, 12) })];
    const g = feed({
      sessions: ss, homeSeenAt: 0,
      asks: [ask('c', 'old-3d', at(20, 9), { state: 'handled', closedAt: at(20, 12) })],
      entries: [update('old-3d', at(20, 10)), turn('old-3d', at(20, 11)), receipt('old-3d', at(20, 11, 30)), update('infra-5e', at(20, 10))]
    });
    expect(g).toEqual({ needs: [], fresh: [], earlier: [], yesterday: [] });
  });

  describe('folding', () => {
    test('three turns in a row from web-b8 fold into one turns row', () => {
      const entries = [turn('web-b8', at(20, 9)), turn('web-b8', at(20, 10)), turn('web-b8', at(20, 11))];
      const g = feed({ entries });
      expect(g.earlier).toEqual([{ kind: 'turns', sessionId: 'web-b8', entries }]);
    });

    test('folded entries follow the sort order', () => {
      const entries = [turn('web-b8', at(20, 9)), turn('web-b8', at(20, 10))];
      const r = feed({ entries, sortOrder: 'newest' }).earlier[0];
      expect(r).toEqual({ kind: 'turns', sessionId: 'web-b8', entries: [entries[1], entries[0]] });
    });

    test('turn, update, turn from one agent fold nothing; two agents interleaved fold nothing', () => {
      expect(feed({ entries: [turn('web-b8', at(20, 9)), update('web-b8', at(20, 10)), turn('web-b8', at(20, 11))] }).earlier.map(r => r.kind))
        .toEqual(['turn', 'update', 'turn']);
      expect(feed({ entries: [turn('web-b8', at(20, 9)), turn('api-7a', at(20, 10)), turn('web-b8', at(20, 11))] }).earlier.map(r => r.kind))
        .toEqual(['turn', 'turn', 'turn']);
    });

    test('updates never fold', () => {
      expect(feed({ entries: [update('web-b8', at(20, 9)), update('web-b8', at(20, 10))] }).earlier.map(r => r.kind)).toEqual(['update', 'update']);
    });

    test('turns fold in fresh too', () => {
      const g = feed({ homeSeenAt: 0, entries: [turn('web-b8', at(20, 9)), turn('web-b8', at(20, 10))] });
      expect(g.fresh.map(r => r.kind)).toEqual(['turns']);
    });
  });

  test('an ask in visit is a done row at its blocked or went-ahead place, and not a history row', () => {
    const asks = [
      ask('b', 'api-7a', at(20, 10)),
      ask('v', 'docs-91', at(20, 9), { blocked: false, state: 'answered', closedAt: at(20, 14) }),
      ask('w', 'eval-12', at(20, 8), { blocked: false }),
      ask('vo', 'web-b8', at(20, 11)) // still open: the close hasn't arrived yet
    ];
    const visit = new Map([['v', 'Typed "yes" into tmux pane demo:1 at 14:00'], ['vo', 'Pressed 1 in demo:2']]);
    const g = feed({ asks, visit, entries: [receipt('docs-91', at(20, 14), 'v')] });
    expect(g.needs.map(r => [r.kind, needIds([r])[0]])).toEqual([['need', 'b'], ['done', 'vo'], ['need', 'w'], ['done', 'v']]);
    expect(g.needs[3]).toEqual({ kind: 'done', ask: asks[1], receipt: visit.get('v') });
    expect(g.earlier).toEqual([]);
  });

  test('closed asks become history rows; a matching receipt is shown once, as the answered row\'s item', () => {
    const r = receipt('api-7a', at(20, 10, 1), 'a');
    const asks = [
      ask('a', 'api-7a', at(20, 9), { state: 'answered', closedAt: at(20, 10, 2) }),
      ask('h', 'docs-91', at(20, 9), { state: 'handled', closedAt: at(20, 11) }),
      ask('t', 'eval-12', at(19, 9), { state: 'answered-in-terminal', closedAt: at(19, 10) }),
      ask('gone', 'eval-12', at(18, 9), { state: 'handled', closedAt: at(18, 23) }),
      ask('m', null, at(20, 9), { kind: 'machine', state: 'handled', closedAt: at(20, 12) })
    ];
    const g = feed({ asks, entries: [r, receipt('web-b8', at(20, 13)), receipt('web-b8', at(20, 13, 30), 'elsewhere'), gap('web-b8', at(19, 8))] });
    expect(g.earlier).toEqual([
      { kind: 'history', what: 'answered', ts: at(20, 10, 2), sessionId: 'api-7a', ask: asks[0], item: r.item },
      { kind: 'history', what: 'handled', ts: at(20, 11), sessionId: 'docs-91', ask: asks[1] },
      expect.objectContaining({ kind: 'history', what: 'sent', ts: at(20, 13), sessionId: 'web-b8' }),
      expect.objectContaining({ kind: 'history', what: 'answered', ts: at(20, 13, 30), sessionId: 'web-b8' })
    ]);
    expect(g.yesterday).toEqual([
      expect.objectContaining({ kind: 'history', what: 'gap', ts: at(19, 8) }),
      { kind: 'history', what: 'terminal', ts: at(19, 10), sessionId: 'eval-12', ask: asks[2] }
    ]);
  });

  test('a turn-end on an ask\'s item is left out', () => {
    const t = turn('api-7a', at(20, 14));
    const g = feed({ homeSeenAt: 0, asks: [ask('f', 'api-7a', at(20, 14), { kind: 'failure', itemId: t.item.id })], entries: [t] });
    expect(g.needs.map(r => r.kind)).toEqual(['need']);
    expect([...g.fresh, ...g.earlier]).toEqual([]);
  });

  test('entries before yesterday are dropped', () => {
    expect(feed({ entries: [update('api-7a', at(18, 23, 59)), gap('api-7a', at(18, 12))] })).toEqual({ needs: [], fresh: [], earlier: [], yesterday: [] });
  });
});

describe('Review Focus 4: midnight and DST', () => {
  const TZ = process.env.TZ;
  // Assigning undefined would set TZ to the string "undefined", so an unset TZ is deleted again.
  afterEach(() => { if (TZ === undefined) delete process.env.TZ; else process.env.TZ = TZ; });

  test('crossing midnight moves 22:00 to yesterday and drops the day before', () => {
    const entries = [update('api-7a', at(20, 22)), update('docs-91', at(19, 12))];
    const before = feed({ entries, now: at(20, 23, 59), homeSeenAt: at(20, 23, 59) });
    expect(before.earlier.map(tsOf)).toEqual([at(20, 22)]);
    expect(before.yesterday.map(tsOf)).toEqual([at(19, 12)]);
    const after = feed({ entries, now: at(21, 0, 1), homeSeenAt: at(21, 0, 1) });
    expect(after.earlier).toEqual([]);
    expect(after.yesterday.map(tsOf)).toEqual([at(20, 22)]);
  });

  test('last looked at 23:59: at 00:01 the 00:01 update is new and the 23:58 one is under yesterday', () => {
    const entries = [update('api-7a', at(20, 23, 58)), update('docs-91', at(21, 0, 1))];
    const g = feed({ entries, now: at(21, 0, 1) + 30_000, homeSeenAt: at(20, 23, 59) });
    expect(g.fresh.map(tsOf)).toEqual([at(21, 0, 1)]);
    expect(g.earlier).toEqual([]);
    expect(g.yesterday.map(tsOf)).toEqual([at(20, 23, 58)]);
  });

  test('dayStarts returns local midnights on 25- and 23-hour days in America/New_York', () => {
    process.env.TZ = 'America/New_York';
    // 2026-11-01: clocks fall back at 02:00 EDT. 23:00 EST is 04:00 UTC the next day.
    const fall = Date.UTC(2026, 10, 2, 4);
    expect(dayStarts(fall)).toEqual({ today: Date.UTC(2026, 10, 1, 4), yesterday: Date.UTC(2026, 9, 31, 4) });
    expect(fall - dayStarts(fall).today).toBe(24 * 3_600_000); // 23:00 is 24 hours after midnight on a 25-hour day
    // 2026-03-08: clocks spring forward at 02:00 EST. 23:00 EDT is 03:00 UTC the next day.
    const spring = Date.UTC(2026, 2, 9, 3);
    expect(dayStarts(spring)).toEqual({ today: Date.UTC(2026, 2, 8, 5), yesterday: Date.UTC(2026, 2, 7, 5) });
    expect(spring - dayStarts(spring).today).toBe(22 * 3_600_000);
  });

  test('an entry at 00:30 on a DST day is in earlier at 23:00', () => {
    process.env.TZ = 'America/New_York';
    for (const [y, m, d] of [[2026, 10, 1], [2026, 2, 8]] as const) {
      const e = update('api-7a', new Date(y, m, d, 0, 30).getTime());
      const g = feed({ entries: [e], now: new Date(y, m, d, 23).getTime(), homeSeenAt: Infinity });
      expect(g.earlier.map(tsOf)).toEqual([e.item.ts]);
    }
  });
});

describe('Review Focus 5: 30 agents', () => {
  test('30 sessions with 4 turns and 1 update each give 30 turns rows and 30 update rows', () => {
    const ss = Array.from({ length: 30 }, (_, i) => session(`agent-${i}`));
    const entries = ss.flatMap((s, i) => {
      const t0 = at(20, 8) + i * 10 * 60_000;
      return [0, 1, 2, 3].map(k => turn(s.id, t0 + k * 60_000)).concat(update(s.id, t0 + 5 * 60_000));
    });
    const g = feed({ sessions: ss, entries });
    expect(g.earlier.filter(r => r.kind === 'turns').length).toBe(30);
    expect(g.earlier.filter(r => r.kind === 'update').length).toBe(30);
    expect(g.earlier.length).toBe(60);
    expect(g.earlier.every(r => r.kind !== 'turns' || r.entries.length === 4)).toBe(true);
  });
});
