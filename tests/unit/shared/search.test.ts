import { describe, it, expect } from 'vitest';
import {
  DEFAULT_FILTERS,
  ROLE_WORDS,
  sinceMs,
  groupHits,
  mergeEvent,
  pageTarget,
  type SearchHit,
  type SearchResults,
  type SearchEvent,
} from '../../../src/shared/search.js';

describe('DEFAULT_FILTERS', () => {
  it('has correct defaults', () => {
    expect(DEFAULT_FILTERS.machine).toBe('all');
    expect(DEFAULT_FILTERS.where).toBe('all');
    expect(DEFAULT_FILTERS.since).toBe('any');
    expect(DEFAULT_FILTERS.messages).toBe(true);
    expect(DEFAULT_FILTERS.transcripts).toBe(true);
    expect(DEFAULT_FILTERS.toolOutput).toBe(false);
    expect(DEFAULT_FILTERS.removed).toBe(false);
  });
});

describe('ROLE_WORDS', () => {
  it('has all role mappings', () => {
    expect(ROLE_WORDS.you).toBe('You');
    expect(ROLE_WORDS.claude).toBe('Claude');
    expect(ROLE_WORDS.subagent).toBe('subagent');
    expect(ROLE_WORDS.thinking).toBe('thinking');
    expect(ROLE_WORDS['tool-call']).toBe('tool call');
    expect(ROLE_WORDS['tool-output']).toBe('tool output');
    expect(ROLE_WORDS.other).toBe('transcript');
  });
});

describe('sinceMs', () => {
  it('returns -Infinity for any', () => {
    expect(sinceMs('any', Date.now())).toBe(-Infinity);
  });

  it('returns local midnight for today', () => {
    const now = new Date('2026-11-24T15:30:00').getTime();
    const midnight = new Date('2026-11-24T00:00:00').getTime();
    expect(sinceMs('today', now)).toBe(midnight);
  });

  it('returns 7 days ago', () => {
    const now = Date.now();
    const result = sinceMs('7d', now);
    expect(result).toBeLessThan(now);
    expect(now - result).toBeCloseTo(7 * 24 * 60 * 60 * 1000, -3);
  });

  it('returns 30 days ago', () => {
    const now = Date.now();
    const result = sinceMs('30d', now);
    expect(result).toBeLessThan(now);
    expect(now - result).toBeCloseTo(30 * 24 * 60 * 60 * 1000, -3);
  });
});

describe('groupHits', () => {
  const makeHit = (overrides: Partial<SearchHit>): SearchHit => ({
    key: 'hit-1',
    sessionId: 'session-1',
    machine: 'local',
    source: 'message',
    role: 'you',
    ts: Date.now(),
    score: 5,
    snippet: { text: 'test', ranges: [], before: false, after: false },
    ...overrides,
  });

  it('groups hits by session', () => {
    const hits = [
      makeHit({ key: 'h1', sessionId: 's1', score: 5 }),
      makeHit({ key: 'h2', sessionId: 's2', score: 4 }),
      makeHit({ key: 'h3', sessionId: 's1', score: 3 }),
    ];
    const removed = () => false;
    const result = groupHits(hits, removed);

    expect(result.groups).toHaveLength(2);
    expect(result.groups[0].sessionId).toBe('s1');
    expect(result.groups[0].hits).toHaveLength(2);
    expect(result.removedHits).toBe(0);
  });

  it('sorts groups by best score, then latest', () => {
    const hits = [
      makeHit({ key: 'h1', sessionId: 's1', score: 3, ts: 1000 }),
      makeHit({ key: 'h2', sessionId: 's2', score: 5, ts: 500 }),
      makeHit({ key: 'h3', sessionId: 's3', score: 3, ts: 2000 }),
    ];
    const removed = () => false;
    const result = groupHits(hits, removed);

    expect(result.groups[0].sessionId).toBe('s2'); // best score 5
    expect(result.groups[1].sessionId).toBe('s3'); // score 3, latest ts
    expect(result.groups[2].sessionId).toBe('s1'); // score 3, earlier ts
  });

  it('sorts hits within group by score, then newest', () => {
    const hits = [
      makeHit({ key: 'h1', sessionId: 's1', score: 3, ts: 1000 }),
      makeHit({ key: 'h2', sessionId: 's1', score: 5, ts: 500 }),
      makeHit({ key: 'h3', sessionId: 's1', score: 3, ts: 2000 }),
    ];
    const removed = () => false;
    const result = groupHits(hits, removed);

    expect(result.groups[0].hits[0].key).toBe('h2'); // best score
    expect(result.groups[0].hits[1].key).toBe('h3'); // score 3, latest
    expect(result.groups[0].hits[2].key).toBe('h1'); // score 3, earlier
  });

  it('separates removed session hits', () => {
    const hits = [
      makeHit({ key: 'h1', sessionId: 's1', score: 5 }),
      makeHit({ key: 'h2', sessionId: 's2', score: 4 }),
      makeHit({ key: 'h3', sessionId: 's3', score: 3 }),
    ];
    const removed = (id: string) => id === 's2';
    const result = groupHits(hits, removed);

    expect(result.groups).toHaveLength(2);
    expect(result.groups.find(g => g.sessionId === 's2')).toBeUndefined();
    expect(result.removedHits).toBe(1);
  });

  it('calculates group best and latest correctly', () => {
    const hits = [
      makeHit({ key: 'h1', sessionId: 's1', score: 3, ts: 1000 }),
      makeHit({ key: 'h2', sessionId: 's1', score: 5, ts: 500 }),
    ];
    const removed = () => false;
    const result = groupHits(hits, removed);

    expect(result.groups[0].best).toBe(5);
    expect(result.groups[0].latest).toBe(1000);
  });
});

describe('mergeEvent', () => {
  const makeResults = (overrides?: Partial<SearchResults>): SearchResults => ({
    id: 1,
    groups: [],
    removedHits: 0,
    capped: false,
    machines: {},
    ...overrides,
  });

  const makeEvent = (overrides?: Partial<SearchEvent>): SearchEvent => ({
    id: 1,
    machine: 'local',
    hits: [],
    removedHits: 0,
    status: { state: 'done', n: 0 },
    ...overrides,
  });

  const makeHit = (overrides: Partial<SearchHit>): SearchHit => ({
    key: 'hit-1',
    sessionId: 'session-1',
    machine: 'local',
    source: 'transcript',
    role: 'claude',
    ts: Date.now(),
    score: 5,
    snippet: { text: 'test', ranges: [], before: false, after: false },
    ...overrides,
  });

  it('ignores events with different id', () => {
    const results = makeResults({ id: 1, groups: [] });
    const event = makeEvent({ id: 2, hits: [makeHit({})] });
    const merged = mergeEvent(results, event);

    expect(merged.groups).toHaveLength(0);
  });

  it('adds hits to existing group', () => {
    const results = makeResults({
      id: 1,
      groups: [
        {
          sessionId: 's1',
          machine: 'local',
          removed: false,
          best: 5,
          latest: 1000,
          hits: [makeHit({ key: 'h1', sessionId: 's1', score: 5, ts: 1000 })],
        },
      ],
    });
    const event = makeEvent({
      id: 1,
      hits: [makeHit({ key: 'h2', sessionId: 's1', score: 3, ts: 2000 })],
    });
    const merged = mergeEvent(results, event);

    expect(merged.groups).toHaveLength(1);
    expect(merged.groups[0].hits).toHaveLength(2);
  });

  it('creates new group for new session', () => {
    const results = makeResults({ id: 1, groups: [] });
    const event = makeEvent({
      id: 1,
      hits: [makeHit({ sessionId: 's1', score: 5 })],
    });
    const merged = mergeEvent(results, event);

    expect(merged.groups).toHaveLength(1);
    expect(merged.groups[0].sessionId).toBe('s1');
  });

  it('places new better group below kept key group', () => {
    const results = makeResults({
      id: 1,
      groups: [
        {
          sessionId: 's1',
          machine: 'local',
          removed: false,
          best: 3,
          latest: 1000,
          hits: [makeHit({ key: 'keep-me', sessionId: 's1', score: 3, ts: 1000 })],
        },
      ],
    });
    const event = makeEvent({
      id: 1,
      hits: [makeHit({ sessionId: 's2', score: 10 })],
    });
    const merged = mergeEvent(results, event, 'keep-me');

    // s2 has better score but should be below s1 because of keep
    expect(merged.groups[0].sessionId).toBe('s1');
    expect(merged.groups[1].sessionId).toBe('s2');
  });

  it('keeps the rows above the selection in place: held groups keep their order, new hits go after their rows', () => {
    const g = (sessionId: string, keys: [string, number][]) => ({
      sessionId, machine: 'local', removed: false, best: Math.max(...keys.map(([, s]) => s)), latest: 1000,
      hits: keys.map(([key, score]) => makeHit({ key, sessionId, score, ts: 1000 })),
    });
    const results = makeResults({ id: 1, groups: [g('s1', [['a', 5]]), g('s2', [['keep-me', 4]]), g('s3', [['c', 3]])] });
    const event = makeEvent({ id: 1, hits: [makeHit({ key: 'a2', sessionId: 's1', score: 9 }), makeHit({ key: 'c2', sessionId: 's3', score: 9 })] });
    const merged = mergeEvent(results, event, 'keep-me');
    expect(merged.groups.map((x) => x.sessionId)).toEqual(['s1', 's2', 's3']);
    expect(merged.groups[0].hits.map((h) => h.key)).toEqual(['a', 'a2']); // held: appended, not ranked above 'a'
    expect(merged.groups[2].hits.map((h) => h.key)).toEqual(['c2', 'c']); // below the selection: ranked
    // With nothing selected, everything ranks
    const free = mergeEvent(makeResults({ id: 1, groups: [g('s1', [['a', 5]])] }), makeEvent({ id: 1, hits: [makeHit({ key: 'a2', sessionId: 's1', score: 9 })] }));
    expect(free.groups[0].hits.map((h) => h.key)).toEqual(['a2', 'a']);
  });

  it("tags a new group of a removed session (Include removed on), as groupHits' are", () => {
    const event = makeEvent({ id: 1, hits: [makeHit({ key: 'x', sessionId: 'gone' }), makeHit({ key: 'y', sessionId: 'here' })] });
    const merged = mergeEvent(makeResults({ id: 1 }), event, undefined, (id) => id === 'gone');
    expect(merged.groups.map((x) => [x.sessionId, x.removed])).toEqual(expect.arrayContaining([['gone', true], ['here', false]]));
    expect(mergeEvent(makeResults({ id: 1 }), event).groups.every((x) => !x.removed)).toBe(true);
  });

  it('adds up removed hits counts', () => {
    const results = makeResults({ id: 1, removedHits: 5 });
    const event = makeEvent({ id: 1, removedHits: 3 });
    const merged = mergeEvent(results, event);

    expect(merged.removedHits).toBe(8);
  });

  it('updates machine status', () => {
    const results = makeResults({ id: 1, machines: {} });
    const event = makeEvent({
      id: 1,
      machine: 'remote-1',
      status: { state: 'done', n: 10 },
    });
    const merged = mergeEvent(results, event);

    expect(merged.machines['remote-1']).toEqual({ state: 'done', n: 10 });
  });

  it('sets capped flag if event has it', () => {
    const results = makeResults({ id: 1, capped: false });
    const event = makeEvent({ id: 1, capped: true });
    const merged = mergeEvent(results, event);

    expect(merged.capped).toBe(true);
  });
});

describe('pageTarget', () => {
  const items = [{ id: 'a', ts: 10 }, { id: 'b', ts: 20 }, { id: 'c', ts: 30 }];

  it('an id target: here once loaded, older while it could be on the page before', () => {
    expect(pageTarget({ id: 'b', ts: 20 }, items, true)).toBe('here');
    expect(pageTarget({ id: 'x', ts: 5 }, items, true)).toBe('older');
    expect(pageTarget({ id: 'x' }, items, true)).toBe('older'); // a to-do: no time, page until the first item
  });

  it('a tie with the oldest loaded item pages once more, unless the id is loaded', () => {
    expect(pageTarget({ id: 'x', ts: 10 }, items, true)).toBe('older');
    expect(pageTarget({ id: 'a', ts: 10 }, items, true)).toBe('here');
  });

  it('an id target is gone at the first item, or when its time is inside what is loaded', () => {
    expect(pageTarget({ id: 'x', ts: 5 }, items, false)).toBe('gone');
    expect(pageTarget({ id: 'x' }, items, false)).toBe('gone');
    expect(pageTarget({ id: 'x', ts: 15 }, items, true)).toBe('gone');
  });

  it('a target newer than the newest loaded item never pages', () => {
    expect(pageTarget({ id: 'x', ts: 40 }, items, true)).toBe('wait'); // the next newest page brings it
    expect(pageTarget({ ts: 40 }, items, true)).toBe('here');
  });

  it('a time target: here once the oldest loaded item is no newer, or at the first', () => {
    expect(pageTarget({ ts: 10 }, items, true)).toBe('here');
    expect(pageTarget({ ts: 5 }, items, true)).toBe('older');
    expect(pageTarget({ ts: 5 }, items, false)).toBe('here');
  });

  it('nothing loaded yet: wait', () => {
    expect(pageTarget({ id: 'x', ts: 5 }, [], false)).toBe('wait');
  });
});
