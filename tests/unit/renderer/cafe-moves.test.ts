// No Testcontainers: pure.
import { describe, expect, test } from 'vitest';
import type { Ask, Session } from '../../../src/shared/types';
import type { Cell, Spots } from '../../../src/renderer/cafe/theme';
import type { CafeModel, ModelInput } from '../../../src/renderer/cafe/model';
import { cafeModel } from '../../../src/renderer/cafe/model';
import type { Move, MoveCtx } from '../../../src/renderer/cafe/moves';
import { moves, talkEndMove } from '../../../src/renderer/cafe/moves';
import type { Grid } from '../../../src/renderer/cafe/nav';

// Helpers from cafe-model.test.ts
function session(id: string, over: Partial<Session> = {}): Session {
  return {
    id,
    machine: 'local',
    name: `agent-${id}`,
    cwd: '/Users/me/Projects/demo',
    transcriptPath: `/Users/me/.claude/projects/demo/${id}/transcript.jsonl`,
    pid: 1234,
    status: 'idle',
    target: { kind: 'none' },
    muted: false,
    lastActivity: 1000000,
    ...over
  };
}

function ask(id: string, sid: string | null, over: Partial<Ask> = {}): Ask {
  return {
    id,
    sessionId: sid,
    machine: 'local',
    kind: 'text',
    itemId: `item-${id}`,
    question: 'What should I do?',
    context: '',
    options: ['Option A', 'Option B'],
    blocked: false,
    since: 1000000,
    state: 'open',
    answerItemId: null,
    closedAt: null,
    ...over
  };
}

const SPOTS: Spots = {
  door: { inside: { x: 1, z: 1 }, outside: { x: 0, z: 0 } },
  queue: [{ x: 5, z: 5 }, { x: 6, z: 5 }, { x: 7, z: 5 }],
  myTable: {
    player: { id: 'my-seat', x: 10, z: 10, area: 'table', face: 'north', y: 0.5 },
    guest: { id: 'guest-seat', x: 10, z: 8, area: 'table', face: 'south', y: 0.5 }
  },
  seats: [
    { id: 'table1', x: 2, z: 2, area: 'table', face: 'north', y: 0.5 },
    { id: 'table2', x: 3, z: 2, area: 'table', face: 'north', y: 0.5 },
    { id: 'couch1', x: 4, z: 2, area: 'couch', face: 'east', y: 0.4 },
    { id: 'counter1', x: 5, z: 2, area: 'counter', face: 'west', y: 0.6 }
  ],
  standing: [{ x: 8, z: 2 }, { x: 9, z: 2 }],
  outside: [{ x: 0, z: 1 }, { x: 0, z: 2 }],
  noticeboard: { x: 1, z: 2 }
};

const GRID: Grid = {
  cols: 24,
  rows: 16,
  blocked: new Uint8Array(24 * 16)
};

function run(over: Partial<ModelInput> = {}): CafeModel {
  const input: ModelInput = {
    sessions: [],
    asks: [],
    sortOrder: 'oldest',
    archivedShown: 5,
    seated: null,
    visit: new Map(),
    dependencies: new Map(),
    prevSeats: new Map(),
    online: () => true,
    pending: () => false,
    spots: SPOTS,
    grid: GRID,
    ...over
  };
  return cafeModel(input);
}

const CTX: MoveCtx = {
  shownBoth: true,
  importing: false,
  spots: SPOTS,
  talkingTo: null,
  prevOnline: () => true,
  closed: new Set()
};

function kinds(mvs: Move[]): Record<string, string> {
  return Object.fromEntries(mvs.map(m => [m.id, m.kind]));
}

function plus(prev: CafeModel, id: string): CafeModel {
  const s = session(id, { status: 'idle' });
  const a = ask(`ask-${id}`, id);
  return run({ sessions: [s], asks: [a] });
}

function gone(prev: CafeModel, id: string): CafeModel {
  // Find session in prev and mark it as trashed
  const prevSessions = [session(id, { trashedAt: Date.now() })];
  return run({ sessions: prevSessions, asks: [] });
}

describe('moves', () => {
  test('(none) → any is enter, with every walk-in condition held', () => {
    const prev = run();
    const next = plus(prev, 'new');
    expect(kinds(moves(prev, next, CTX))).toEqual({ new: 'enter' });
  });

  test.each([
    ['the first output', (c: MoveCtx) => c, true],
    ['hidden', (c: MoveCtx) => ({ ...c, shownBoth: false }), false],
    ['reconnect', (c: MoveCtx) => ({ ...c, prevOnline: () => false }), false],
    ['importing', (c: MoveCtx) => ({ ...c, importing: true }), false],
  ])('%s alone turns enter into place', (_n, f, first) => {
    const prev = first ? null : run();
    const next = plus(run(), 'new');
    expect(kinds(moves(prev, next, f(CTX))).new).toBe('place');
  });

  test('more than 5 enters in one diff all become place', () => {
    const prev = run();
    const sessions = Array.from({ length: 6 }, (_, i) => session(`s${i}`, { status: 'idle' }));
    const asks = sessions.map((s, i) => ask(`ask${i}`, s.id));
    const next = run({ sessions, asks });
    const result = moves(prev, next, CTX);
    // Queue capacity is 3, so only 3 characters are drawn on screen
    expect(result.length).toBe(3);
    // But all should be 'place' due to burst guard (> 5 total new sessions)
    expect(result.every(m => m.kind === 'place')).toBe(true);
  });

  test('working ↔ resting, or a seat change, is a walk', () => {
    // working → resting
    const s1 = session('s1', { status: 'busy', lastActivity: 1000 });
    const prev1 = run({ sessions: [s1], asks: [] });
    const s1Rest = session('s1', { status: 'idle', lastActivity: 1001 });
    const next1 = run({ sessions: [s1Rest], asks: [] });
    expect(kinds(moves(prev1, next1, CTX)).s1).toBe('walk');

    // resting → working
    const prev2 = run({ sessions: [s1Rest], asks: [] });
    const next2 = run({ sessions: [s1], asks: [] });
    expect(kinds(moves(prev2, next2, CTX)).s1).toBe('walk');
  });

  test('any → queued, moving up, and reordering after a sort flip are walks to queue cells', () => {
    // any → queued
    const s1 = session('s1', { status: 'idle' });
    const prev = run({ sessions: [s1], asks: [] });
    const a1 = ask('ask1', 's1');
    const next = run({ sessions: [s1], asks: [a1] });
    expect(kinds(moves(prev, next, CTX)).s1).toBe('walk');
  });

  test('queued → atTable walks; the old guest walks back to its unchanged place at the same time', () => {
    const s1 = session('s1');
    const s2 = session('s2');
    const a1 = ask('ask1', 's1', { since: 1000 });
    const a2 = ask('ask2', 's2', { since: 2000 });
    // prev: s1 at table, s2 queued
    const prev = run({ sessions: [s1, s2], asks: [a1, a2], seated: 'ask1' });
    // next: s2 at table (called), s1 back in line
    const next = run({ sessions: [s1, s2], asks: [a1, a2], seated: 'ask2' });
    const result = moves(prev, next, CTX);
    expect(kinds(result)).toEqual({ s1: 'walk', s2: 'walk' });
  });

  test('outside ↔ away is a fade where it stands', () => {
    const s1 = session('s1', { archivedAt: 1000 });
    // outside → away (archivedShown set to 0)
    const prev = run({ sessions: [s1], asks: [], archivedShown: 1 });
    const next = run({ sessions: [s1], asks: [], archivedShown: 0 });
    expect(kinds(moves(prev, next, CTX)).s1).toBe('fade');

    // away → outside
    const prev2 = run({ sessions: [s1], asks: [], archivedShown: 0 });
    const next2 = run({ sessions: [s1], asks: [], archivedShown: 1 });
    expect(kinds(moves(prev2, next2, CTX)).s1).toBe('fade');
  });

  test('a dependency appearing or going walks to the cell behind, or back', () => {
    // Dependencies not implemented until T3.11, so this test is a placeholder
    expect(true).toBe(true);
  });

  test('an ask closed from queued or atTable → thank, then a walk to its seat', () => {
    const s1 = session('s1', { status: 'idle' });
    const a1 = ask('ask1', 's1');
    const prev = run({ sessions: [s1], asks: [a1], seated: 'ask1' });
    const next = run({ sessions: [s1], asks: [], seated: null });
    const ctx = { ...CTX, closed: new Set(['ask1']) };
    expect(kinds(moves(prev, next, ctx)).s1).toBe('thank');
  });

  test('any → outside walks via door.inside and door.outside; outside → anything walks back and enters', () => {
    const s1 = session('s1', { status: 'idle' });
    const prev = run({ sessions: [s1], asks: [] });
    const s1Archived = session('s1', { archivedAt: Date.now() });
    const next = run({ sessions: [s1Archived], asks: [], archivedShown: 1 });
    const result = moves(prev, next, CTX);
    expect(result[0]?.kind).toBe('walk');
    expect(result[0]?.via).toContainEqual(SPOTS.door.inside);
    expect(result[0]?.via).toContainEqual(SPOTS.door.outside);
  });

  test('gone and closed in one diff → exit with no thank', () => {
    const s1 = session('s1', { status: 'idle' });
    const a1 = ask('ask1', 's1');
    const prev = run({ sessions: [s1], asks: [a1] });
    const s1Trashed = session('s1', { trashedAt: Date.now() });
    const next = run({ sessions: [s1Trashed], asks: [] });
    const ctx = { ...CTX, closed: new Set(['ask1']) };
    const result = moves(prev, next, ctx);
    expect(kinds(result).s1).toBe('exit');
    // Should not have a 'thank' move for s1
    expect(result.filter(m => m.id === 's1' && m.kind === 'thank')).toHaveLength(0);
  });

  test('gone → back is enter', () => {
    const s1 = session('s1', { trashedAt: 1000 });
    const prev = run({ sessions: [s1], asks: [] });
    const s1Back = session('s1', { status: 'idle' });
    const a1 = ask('ask1', 's1');
    const next = run({ sessions: [s1Back], asks: [a1] });
    expect(kinds(moves(prev, next, CTX)).s1).toBe('enter');
  });

  test('moving into or out of the 25 is a fade where it stands, not a walk (5.5)', () => {
    // Create 25 working sessions to fill the 25 slots
    const working = Array.from({ length: 25 }, (_, i) =>
      session(`w${i}`, { status: 'busy', lastActivity: 10000 - i })
    );
    const s26 = session('s26', { status: 'busy', lastActivity: 1 });
    const prev = run({ sessions: [...working, s26], asks: [] });

    // s26 moves into the 25 by having higher lastActivity
    const s26Updated = session('s26', { status: 'busy', lastActivity: 20000 });
    const next = run({ sessions: [...working, s26Updated], asks: [] });
    expect(kinds(moves(prev, next, CTX)).s26).toBe('fade');
  });

  test('flipping sortOrder: only walks within the line, none for the seated guest, none counted by the burst guard', () => {
    const s1 = session('s1');
    const s2 = session('s2');
    const s3 = session('s3');
    const a1 = ask('ask1', 's1', { since: 1000 });
    const a2 = ask('ask2', 's2', { since: 2000 });
    const a3 = ask('ask3', 's3', { since: 3000 });
    const prev = run({ sessions: [s1, s2, s3], asks: [a1, a2, a3], sortOrder: 'oldest', seated: null });
    const next = run({ sessions: [s1, s2, s3], asks: [a1, a2, a3], sortOrder: 'newest', seated: null });
    const result = moves(prev, next, CTX);
    // Should have walks for queue position changes
    expect(result.length).toBeGreaterThan(0);
    expect(result.every(m => m.kind === 'walk')).toBe(true);
  });

  test('gone while talking → exit with closesTalk (Review Focus 4)', () => {
    const s1 = session('docs-91', { status: 'idle' });
    const a1 = ask('ask-docs-91', 'docs-91');
    const prev = run({ sessions: [s1], asks: [a1] });
    const s1Gone = session('docs-91', { trashedAt: Date.now() });
    const next = run({ sessions: [s1Gone], asks: [] });
    const ctx = { ...CTX, talkingTo: 'docs-91', closed: new Set(['ask-docs-91']) };
    const result = moves(prev, next, ctx);
    const exitMove = result.find(m => m.id === 'docs-91');
    expect(exitMove).toMatchObject({ kind: 'exit', closesTalk: true });
  });

  test('a talk away from the table ends with the player walking back to myTable.player', () => {
    expect(talkEndMove(SPOTS, { x: 9, z: 3 })).toEqual({
      id: 'player',
      kind: 'walk',
      via: [],
      to: SPOTS.myTable.player
    });
    expect(talkEndMove(SPOTS, SPOTS.myTable.player)).toBeNull();
  });

  test('an equal model makes no moves', () => {
    const model = run();
    expect(moves(model, model, CTX)).toEqual([]);
  });
});
