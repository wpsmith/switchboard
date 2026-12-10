// No Testcontainers: pure.
import { describe, expect, test } from 'vitest';
import type { Ask, Session } from '../../../src/shared/types';
import type { Cell, Spots } from '../../../src/renderer/cafe/theme';
import type { CafeModel, ModelInput } from '../../../src/renderer/cafe/model';
import { cafeModel } from '../../../src/renderer/cafe/model';
import type { Move, MoveCtx } from '../../../src/renderer/cafe/moves';
import { moves, talkEndMove } from '../../../src/renderer/cafe/moves';
import type { Grid } from '../../../src/renderer/cafe/nav';

// Helpers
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
  queue: [{ x: 5, z: 5 }, { x: 6, z: 5 }, { x: 7, z: 5 }, { x: 8, z: 5 }, { x: 9, z: 5 }, { x: 10, z: 5 }, { x: 11, z: 5 }],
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

describe('moves', () => {
  test('(none) → any is enter with walk-in conditions, via door waypoints', () => {
    const prev = run();
    const s = session('new', { status: 'idle' });
    const a = ask('ask-new', 'new');
    const next = run({ sessions: [s], asks: [a] });
    const result = moves(prev, next, CTX);
    expect(result.length).toBe(1);
    expect(result[0]).toMatchObject({
      id: 'new',
      kind: 'enter',
      via: [SPOTS.door.outside, SPOTS.door.inside],
      to: next.characters[0]!.cell
    });
  });

  test.each([
    ['the first output', (c: MoveCtx) => c, true],
    ['hidden', (c: MoveCtx) => ({ ...c, shownBoth: false }), false],
    ['reconnect', (c: MoveCtx) => ({ ...c, prevOnline: () => false }), false],
    ['importing', (c: MoveCtx) => ({ ...c, importing: true }), false],
  ])('%s alone turns enter into place', (_n, f, first) => {
    const prev = first ? null : run();
    const next = plus(run(), 'new');
    const result = moves(prev, next, f(CTX));
    expect(result[0]?.kind).toBe('place');
    expect(result[0]?.via).toEqual([]);
  });

  test('burst guard: 5 enters walk, 6 all become place', () => {
    const prev = run();
    // 5 new sessions
    const sessions5 = Array.from({ length: 5 }, (_, i) => session(`s${i}`, { status: 'idle' }));
    const asks5 = sessions5.map((s, i) => ask(`ask${i}`, s.id));
    const next5 = run({ sessions: sessions5, asks: asks5 });
    const result5 = moves(prev, next5, CTX);
    expect(result5.length).toBe(5);
    expect(result5.every(m => m.kind === 'enter')).toBe(true);

    // 6 new sessions
    const sessions6 = Array.from({ length: 6 }, (_, i) => session(`s${i}`, { status: 'idle' }));
    const asks6 = sessions6.map((s, i) => ask(`ask${i}`, s.id));
    const next6 = run({ sessions: sessions6, asks: asks6 });
    const result6 = moves(prev, next6, CTX);
    expect(result6.length).toBe(6);
    expect(result6.every(m => m.kind === 'place')).toBe(true);
  });

  test('burst guard counts gone → back enters', () => {
    // 5 trashed sessions
    const trashed = Array.from({ length: 5 }, (_, i) => session(`t${i}`, { trashedAt: 1000 }));
    const prev = run({ sessions: trashed, asks: [] });

    // All 5 restored plus 1 new = 6 enters, all become place
    const restored = trashed.map(s => session(s.id, { status: 'idle' }));
    const newS = session('new', { status: 'idle' });
    const restoredAsks = restored.map((s, i) => ask(`ask-t${i}`, s.id));
    const newAsk = ask('ask-new', 'new');
    const next = run({ sessions: [...restored, newS], asks: [...restoredAsks, newAsk] });

    const result = moves(prev, next, CTX);
    expect(result.length).toBe(6);
    expect(result.every(m => m.kind === 'place')).toBe(true);
  });

  test('working ↔ resting walks to new cell', () => {
    const s1 = session('s1', { status: 'busy', lastActivity: 1000 });
    const prev = run({ sessions: [s1], asks: [] });
    const prevCell = prev.characters[0]!.cell;

    const s1Rest = session('s1', { status: 'idle', lastActivity: 1001 });
    const next = run({ sessions: [s1Rest], asks: [] });
    const nextCell = next.characters[0]!.cell;

    const result = moves(prev, next, CTX);
    expect(result[0]).toMatchObject({ id: 's1', kind: 'walk', via: [], to: nextCell });
    expect(nextCell).not.toEqual(prevCell);
  });

  test('any → queued walks to queue cell', () => {
    const s1 = session('s1', { status: 'idle' });
    const prev = run({ sessions: [s1], asks: [] });
    const a1 = ask('ask1', 's1');
    const next = run({ sessions: [s1], asks: [a1] });
    const result = moves(prev, next, CTX);
    expect(result[0]).toMatchObject({ id: 's1', kind: 'walk', via: [], to: SPOTS.queue[0] });
  });

  test('queued → atTable walks to guest seat; old guest walks to queue', () => {
    const s1 = session('s1');
    const s2 = session('s2');
    const a1 = ask('ask1', 's1', { since: 1000 });
    const a2 = ask('ask2', 's2', { since: 2000 });
    const prev = run({ sessions: [s1, s2], asks: [a1, a2], seated: 'ask1' });

    const next = run({ sessions: [s1, s2], asks: [a1, a2], seated: 'ask2' });
    const result = moves(prev, next, CTX);

    const s1Move = result.find(m => m.id === 's1');
    const s2Move = result.find(m => m.id === 's2');
    expect(s1Move).toMatchObject({ kind: 'walk', to: SPOTS.queue[0] });
    expect(s2Move).toMatchObject({ kind: 'walk', to: SPOTS.myTable.guest });
  });

  test('moving up the line walks to new queue cell', () => {
    const s1 = session('s1');
    const s2 = session('s2');
    const s3 = session('s3');
    const a1 = ask('ask1', 's1', { since: 1000 });
    const a2 = ask('ask2', 's2', { since: 2000 });
    const a3 = ask('ask3', 's3', { since: 3000 });
    const prev = run({ sessions: [s1, s2, s3], asks: [a1, a2, a3] });

    // Close s1's ask, s2 and s3 move up
    const next = run({ sessions: [s1, s2, s3], asks: [a2, a3] });
    const result = moves(prev, next, CTX);

    const s2Move = result.find(m => m.id === 's2');
    const s3Move = result.find(m => m.id === 's3');
    expect(s2Move).toMatchObject({ kind: 'walk', to: SPOTS.queue[0] });
    expect(s3Move).toMatchObject({ kind: 'walk', to: SPOTS.queue[1] });
  });

  test('outside ↔ away fades where it stands', () => {
    const s1 = session('s1', { archivedAt: 1000 });
    const prev = run({ sessions: [s1], asks: [], archivedShown: 1 });
    const prevCell = prev.characters[0]!.cell;

    const next = run({ sessions: [s1], asks: [], archivedShown: 0 });
    const result = moves(prev, next, CTX);
    expect(result[0]).toMatchObject({ id: 's1', kind: 'fade', via: [], to: prevCell });

    // away → outside
    const prev2 = run({ sessions: [s1], asks: [], archivedShown: 0 });
    const next2 = run({ sessions: [s1], asks: [], archivedShown: 1 });
    const result2 = moves(prev2, next2, CTX);
    expect(result2[0]).toMatchObject({ id: 's1', kind: 'fade', via: [], to: next2.characters[0]!.cell });
  });

  test('dependency appears: walk to cell behind blocker', () => {
    const s1 = session('s1', { status: 'idle' });
    const s2 = session('s2', { status: 'idle' });
    const prev = run({ sessions: [s1, s2], asks: [] });

    // s2 now waits on s1
    const deps = new Map([['s2', 's1']]);
    const next = run({ sessions: [s1, s2], asks: [], dependencies: deps });

    const result = moves(prev, next, CTX);
    const s2Move = result.find(m => m.id === 's2');
    expect(s2Move?.kind).toBe('walk');
    expect(s2Move?.to).toBeDefined();
  });

  test('ask closed from queued → thank with session id in ctx.closed', () => {
    const s1 = session('s1', { status: 'idle' });
    const a1 = ask('ask1', 's1');
    const prev = run({ sessions: [s1], asks: [a1] });

    const next = run({ sessions: [s1], asks: [] });
    const ctx = { ...CTX, closed: new Set(['s1']) }; // session id, not ask id
    const result = moves(prev, next, ctx);

    expect(result[0]).toMatchObject({ id: 's1', kind: 'thank', via: [], to: next.characters[0]!.cell });
  });

  test('ask closed from queued → outside: thank with door waypoints', () => {
    const s1 = session('s1', { status: 'idle' });
    const a1 = ask('ask1', 's1');
    const prev = run({ sessions: [s1], asks: [a1] });

    const s1Archived = session('s1', { archivedAt: Date.now() });
    const next = run({ sessions: [s1Archived], asks: [], archivedShown: 1 });
    const ctx = { ...CTX, closed: new Set(['s1']) };
    const result = moves(prev, next, ctx);

    expect(result[0]).toMatchObject({
      id: 's1',
      kind: 'thank',
      via: [SPOTS.door.inside, SPOTS.door.outside],
      to: next.characters[0]!.cell
    });
  });

  test('any → outside walks via door waypoints', () => {
    const s1 = session('s1', { status: 'idle' });
    const prev = run({ sessions: [s1], asks: [] });

    const s1Archived = session('s1', { archivedAt: Date.now() });
    const next = run({ sessions: [s1Archived], asks: [], archivedShown: 1 });
    const result = moves(prev, next, CTX);

    expect(result[0]?.kind).toBe('walk');
    expect(result[0]?.via).toEqual([SPOTS.door.inside, SPOTS.door.outside]);
  });

  test('outside → anything walks back via door waypoints', () => {
    const s1 = session('s1', { archivedAt: 1000 });
    const prev = run({ sessions: [s1], asks: [], archivedShown: 1 });

    const s1Back = session('s1', { status: 'idle' });
    const next = run({ sessions: [s1Back], asks: [] });
    const result = moves(prev, next, CTX);

    expect(result[0]?.kind).toBe('walk');
    expect(result[0]?.via).toEqual([SPOTS.door.outside, SPOTS.door.inside]);
  });

  test('any → gone is exit (C1: trash, no ask closed)', () => {
    const s1 = session('s1', { status: 'idle' });
    const prev = run({ sessions: [s1], asks: [] });

    const s1Trashed = session('s1', { trashedAt: Date.now() });
    const next = run({ sessions: [s1Trashed], asks: [] });
    const result = moves(prev, next, CTX);

    expect(result[0]).toMatchObject({
      id: 's1',
      kind: 'exit',
      via: [SPOTS.door.inside, SPOTS.door.outside],
      to: SPOTS.door.outside
    });
  });

  test('any → gone is exit (C1: ended)', () => {
    const s1 = session('s1', { status: 'idle' });
    const prev = run({ sessions: [s1], asks: [] });

    const s1Ended = session('s1', { status: 'ended' });
    const next = run({ sessions: [s1Ended], asks: [] });
    const result = moves(prev, next, CTX);

    expect(result[0]).toMatchObject({
      id: 's1',
      kind: 'exit',
      via: [SPOTS.door.inside, SPOTS.door.outside],
      to: SPOTS.door.outside
    });
  });

  test('gone while talking → exit with closesTalk (C1: brief verbatim)', () => {
    const s1 = session('docs-91', { status: 'idle' });
    const a1 = ask('ask-docs-91', 'docs-91');
    const prev = run({ sessions: [s1], asks: [a1] });

    const s1Gone = session('docs-91', { trashedAt: Date.now() });
    const next = run({ sessions: [s1Gone], asks: [] });
    const result = moves(prev, next, { ...CTX, talkingTo: 'docs-91' });

    expect(result.find(m => m.id === 'docs-91')).toMatchObject({ kind: 'exit', closesTalk: true });
  });

  test('closesTalk absent on non-exit move of talkingTo', () => {
    const s1 = session('s1', { status: 'idle' });
    const prev = run({ sessions: [s1], asks: [] });

    const s1Busy = session('s1', { status: 'busy' });
    const next = run({ sessions: [s1Busy], asks: [] });
    const result = moves(prev, next, { ...CTX, talkingTo: 's1' });

    expect(result[0]?.closesTalk).toBeUndefined();
  });

  test('gone → back is enter (I5: follows walk-in conditions)', () => {
    const s1 = session('s1', { trashedAt: 1000 });
    const prev = run({ sessions: [s1], asks: [] });

    const s1Back = session('s1', { status: 'idle' });
    const a1 = ask('ask1', 's1');
    const next = run({ sessions: [s1Back], asks: [a1] });

    // With walk-in conditions met
    const result = moves(prev, next, CTX);
    expect(result[0]).toMatchObject({
      id: 's1',
      kind: 'enter',
      via: [SPOTS.door.outside, SPOTS.door.inside]
    });

    // Hidden turns it into place
    const resultHidden = moves(prev, next, { ...CTX, shownBoth: false });
    expect(resultHidden[0]?.kind).toBe('place');
  });

  test('moving into the 25 fades in', () => {
    // Create 25 working sessions
    const working = Array.from({ length: 25 }, (_, i) =>
      session(`w${i}`, { status: 'busy', lastActivity: 10000 - i })
    );
    const s26 = session('s26', { status: 'busy', lastActivity: 1 });
    const prev = run({ sessions: [...working, s26], asks: [] });

    // s26 moves into the 25 by having higher lastActivity
    const s26Updated = session('s26', { status: 'busy', lastActivity: 20000 });
    const next = run({ sessions: [...working, s26Updated], asks: [] });

    const result = moves(prev, next, CTX);
    const s26Move = result.find(m => m.id === 's26');
    expect(s26Move).toMatchObject({ kind: 'fade', via: [], to: next.characters.find(c => c.id === 's26')!.cell });
  });

  test('moving out of the 25 fades where it stands (C2)', () => {
    // 6 working sessions - only 6 seats available, so at spot cap
    const working = Array.from({ length: 6 }, (_, i) =>
      session(`w${i}`, { status: 'busy', lastActivity: 10000 - i })
    );
    const prev = run({ sessions: working, asks: [] });
    const prevLast = prev.characters[prev.characters.length - 1]!;

    // Add s7 with higher activity, pushing the last one out
    const s7 = session('s7', { status: 'busy', lastActivity: 20000 });
    const next = run({ sessions: [...working, s7], asks: [] });

    const result = moves(prev, next, CTX);
    const leaverMove = result.find(m => m.id === prevLast.id);
    expect(leaverMove).toMatchObject({ kind: 'fade', via: [], to: prevLast.cell });
  });

  test('sort flip: guest unmoved, changed ranks walk, not counted by burst (I7)', () => {
    const s1 = session('s1');
    const s2 = session('s2');
    const s3 = session('s3');
    const s4 = session('s4');
    const s5 = session('s5');
    const s6 = session('s6');
    const s7 = session('s7');
    const a1 = ask('ask1', 's1', { since: 1000 });
    const a2 = ask('ask2', 's2', { since: 2000 });
    const a3 = ask('ask3', 's3', { since: 3000 });
    const a4 = ask('ask4', 's4', { since: 4000 });
    const a5 = ask('ask5', 's5', { since: 5000 });
    const a6 = ask('ask6', 's6', { since: 6000 });
    const a7 = ask('ask7', 's7', { since: 7000 });
    const prev = run({ sessions: [s1, s2, s3, s4, s5, s6, s7], asks: [a1, a2, a3, a4, a5, a6, a7], sortOrder: 'oldest', seated: 'ask1' });

    const next = run({ sessions: [s1, s2, s3, s4, s5, s6, s7], asks: [a1, a2, a3, a4, a5, a6, a7], sortOrder: 'newest', seated: 'ask1' });
    const result = moves(prev, next, CTX);

    // Guest s1 has no move
    expect(result.find(m => m.id === 's1')).toBeUndefined();

    // Changed queue positions walk
    const walkers = result.filter(m => m.kind === 'walk');
    expect(walkers.length).toBeGreaterThan(0);
    expect(walkers.every(m => m.kind === 'walk')).toBe(true);

    // None are place (not counted by burst guard)
    expect(result.every(m => m.kind !== 'place')).toBe(true);
  });

  test('equal model makes no moves (I7: populated)', () => {
    const s1 = session('s1', { status: 'busy' });
    const s2 = session('s2', { status: 'idle' });
    const s3 = session('s3', { archivedAt: 1000 });
    const a1 = ask('ask1', 's1');
    const a2 = ask('ask2', 's2');
    const model = run({ sessions: [s1, s2, s3], asks: [a1, a2], seated: 'ask1', archivedShown: 1 });

    expect(moves(model, model, CTX)).toEqual([]);
  });

  test('the model names every session’s state, gone and away included: moves() reads `states` (T3.2 ruling)', () => {
    const model = run({ sessions: [session('s1', { status: 'busy' }), session('s2', { status: 'ended' })] });
    expect(model.states).toEqual([{ id: 's1', state: 'working' }, { id: 's2', state: 'gone' }]);
  });

  test('a session absent from `sessions` exits through the door (M14)', () => {
    const prev = run({ sessions: [session('s1', { status: 'idle' })] });
    const next = run({ sessions: [] });
    expect(moves(prev, next, { ...CTX, talkingTo: 's1' })).toEqual([
      { id: 's1', kind: 'exit', via: [SPOTS.door.inside, SPOTS.door.outside], to: SPOTS.door.outside, closesTalk: true }
    ]);
  });

  test('talkEndMove: player walks back to table if away, null if already there', () => {
    expect(talkEndMove(SPOTS, { x: 9, z: 3 })).toEqual({
      id: 'player',
      kind: 'walk',
      via: [],
      to: SPOTS.myTable.player
    });
    expect(talkEndMove(SPOTS, SPOTS.myTable.player)).toBeNull();
  });
});
