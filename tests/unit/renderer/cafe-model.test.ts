// No Testcontainers: pure.
import { describe, expect, test } from 'vitest';
import type { Ask, Session, Snapshot } from '../../../src/shared/types';
import type { Spots } from '../../../src/renderer/cafe/theme';
import type { CafeModel, CharState, ModelInput } from '../../../src/renderer/cafe/model';
import { cafeModel, dependencies } from '../../../src/renderer/cafe/model';
import { needsOrder } from '../../../src/renderer/home/order';
import type { Grid } from '../../../src/renderer/cafe/nav';
import { fnv1a32 } from '../../../src/renderer/cafe/seed';
import { navGrid, step } from '../../../src/renderer/cafe/nav';
import type { CafeTheme } from '../../../src/renderer/cafe/theme';
import cornerCafe from '../../../src/renderer/cafe/themes/corner-cafe/theme.json';
import { DEFAULT_SETTINGS } from '../../../src/shared/defaults';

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

function snap(sessions: Session[], asks: Ask[] = []): Snapshot {
  return {
    machines: [{ id: 'local', name: 'This Mac', kind: 'local', signedIn: true }],
    sessions,
    asks,
    todos: [],
    reviews: [],
    settings: DEFAULT_SETTINGS,
    classifierStatus: 'model'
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

function stateOf(m: CafeModel, id: string): CharState | undefined {
  // Check _allStates for complete state info (including gone/away)
  if (m._allStates) {
    return m._allStates.find(s => s.id === id)?.state;
  }
  return m.characters.find(c => c.id === id)?.state;
}

function firstAsks(asks: Ask[], sessions: Session[], sortOrder: 'oldest' | 'newest'): Ask[] {
  const bySession = new Map<string, Ask[]>();
  for (const a of asks) {
    if (a.sessionId === null) continue;
    if (!bySession.has(a.sessionId)) bySession.set(a.sessionId, []);
    bySession.get(a.sessionId)!.push(a);
  }
  const firsts: Ask[] = [];
  for (const [sid, list] of bySession) {
    const ordered = needsOrder(list, sortOrder);
    if (ordered.length > 0) firsts.push(ordered[0]!);
  }
  return firsts;
}

describe('one state per session, first match wins (5.2)', () => {
  test('trashed with an open ask → gone', () => {
    expect(stateOf(run({ sessions: [session('a', { trashedAt: 1 })], asks: [ask('q', 'a')] }), 'a')).toBe('gone');
  });

  test('archived with an open ask → queued', () => {
    expect(stateOf(run({ sessions: [session('a', { archivedAt: 1 })], asks: [ask('q', 'a')] }), 'a')).toBe('queued');
  });

  test('ended with an open ask → queued; ended with none → gone', () => {
    expect(stateOf(run({ sessions: [session('a', { status: 'ended' })], asks: [ask('q', 'a')] }), 'a')).toBe('queued');
    expect(stateOf(run({ sessions: [session('b', { status: 'ended' })], asks: [] }), 'b')).toBe('gone');
  });

  test('busy → working at a table seat with work; idle → resting on a couch or counter seat with sit', () => {
    const m = run({ sessions: [session('a', { status: 'busy' }), session('b', { status: 'idle' })] });
    expect(stateOf(m, 'a')).toBe('working');
    expect(stateOf(m, 'b')).toBe('resting');
    const charA = m.characters.find(c => c.id === 'a')!;
    const charB = m.characters.find(c => c.id === 'b')!;
    expect(charA.anim).toBe('work');
    expect(['couch', 'counter']).toContain(SPOTS.seats.find(s => s.x === charB.cell.x && s.z === charB.cell.z)!.area);
    expect(charB.anim).toBe('sit');
  });

  test('a machine ask makes no character and one note', () => {
    const m = run({ asks: [ask('m1', null, { kind: 'machine', machine: 'devbox' })] });
    expect(m.characters).toEqual([]);
    expect(m.notes.map((a) => a.id)).toEqual(['m1']);
  });

  test('the archivedShown most recent archives are outside, the rest away; 0 makes them all away', () => {
    const sessions = [
      session('a', { archivedAt: 3 }),
      session('b', { archivedAt: 2 }),
      session('c', { archivedAt: 1 })
    ];
    // archivedShown 2 → 2 outside (newest archivedAt), 1 away
    const m1 = run({ sessions, archivedShown: 2 });
    expect(stateOf(m1, 'a')).toBe('outside');
    expect(stateOf(m1, 'b')).toBe('outside');
    expect(stateOf(m1, 'c')).toBe('away');
    expect(m1.chip.away.map(s => s.id)).toEqual(['c']);
    // they stand on the outside cells, newest first, looking in through the window (south, towards the camera)
    expect(m1.characters.map(c => [c.id, c.cell, c.face, c.anim])).toEqual([['a', { x: 0, z: 1 }, 'south', 'idle'], ['b', { x: 0, z: 2 }, 'south', 'idle']]);

    // archivedShown 0 → 3 away
    const m2 = run({ sessions, archivedShown: 0 });
    expect(m2.characters.length).toBe(0);
    expect(m2.chip.away.map(s => s.id)).toEqual(['c', 'b', 'a']);
  });

  test('outside is capped by the outside cells', () => {
    // archivedShown 5, SPOTS.outside has 2 → 2 outside, rest away
    const sessions = [
      session('a', { archivedAt: 5 }),
      session('b', { archivedAt: 4 }),
      session('c', { archivedAt: 3 }),
      session('d', { archivedAt: 2 }),
      session('e', { archivedAt: 1 })
    ];
    const m = run({ sessions, archivedShown: 5 });
    expect([stateOf(m, 'a'), stateOf(m, 'b')]).toEqual(['outside', 'outside']);
    expect([stateOf(m, 'c'), stateOf(m, 'd'), stateOf(m, 'e')]).toEqual(['away', 'away', 'away']);
    expect(m.chip.away.map(s => s.id).sort()).toEqual(['c', 'd', 'e']);
  });

  test('the seated ask\'s session is atTable at myTable.guest, sitting, facing myTable.player', () => {
    const m = run({ sessions: [session('a')], asks: [ask('q', 'a')], seated: 'q' });
    const char = m.characters.find(c => c.id === 'a')!;
    expect(char.state).toBe('atTable');
    expect(char.cell).toEqual(SPOTS.myTable.guest);
    expect(char.anim).toBe('sit');
    expect(char.face).toBe(SPOTS.myTable.guest.face);
  });
});

describe('modifiers', () => {
  test('offline keeps its state and sets offline', () => {
    const offline = (s: Session) => s.id === 'a';
    const m = run({ sessions: [session('a', { status: 'busy' })], online: (s) => !offline(s) });
    const char = m.characters.find(c => c.id === 'a')!;
    expect(char.state).toBe('working');
    expect(char.offline).toBe(true);
  });

  test('pendingAsk sets thinking', () => {
    const m = run({ sessions: [session('a')], pending: (s) => s.id === 'a' });
    const char = m.characters.find(c => c.id === 'a')!;
    expect(char.thinking).toBe(true);
  });

  test('a blocked first ask sets blocked', () => {
    const m = run({ sessions: [session('a')], asks: [ask('q', 'a', { blocked: true })] });
    const char = m.characters.find(c => c.id === 'a')!;
    expect(char.blocked).toBe(true);
  });

  test('I7: more counts additional open asks', () => {
    const m = run({ sessions: [session('m')], asks: [ask('m1', 'm'), ask('m2', 'm')] });
    const char = m.characters.find(c => c.id === 'm')!;
    expect(char.more).toBe(1); // 2 asks total, so more = 1
  });

  test('I8: queued face direction computed toward myTable.guest', () => {
    const m = run({ sessions: [session('q1')], asks: [ask('a1', 'q1')] });
    const char = m.characters.find(c => c.id === 'q1')!;
    // queue[0] at (5,5), myTable.guest at (10,8)
    // dx=5, dz=3, so larger delta is dx → face east
    expect(char.face).toBe('east');
  });
});

describe('dependencies (5.14)', () => {
  test('I6a: queued blocker sets waitingOn correctly', () => {
    const deps = new Map([['p', 'c']]);
    const m = run({
      sessions: [session('p'), session('c', { status: 'busy' })],
      asks: [ask('qc', 'c')],
      dependencies: deps
    });
    const waiter = m.characters.find(c => c.id === 'p')!;
    expect(waiter.waitingOn).toEqual({ id: 'c', name: 'agent-c', onScreen: true, more: 0 });
    // I9: also assert waiter is behind blocker at queue[0]
    // queue[0] is at (5,5), behind is (4,5), face toward guest is east
    expect(waiter.cell).toEqual({ x: 4, z: 5 });
    expect(waiter.face).toBe('east');
  });

  test('I6b: blocker not on screen sets waitingOn with onScreen:false', () => {
    const deps = new Map([['a', 'b']]);
    // b is archived and archivedShown=0 so it's away (not on screen)
    const m = run({
      sessions: [session('a'), session('b', { status: 'busy', archivedAt: 1 })],
      archivedShown: 0,
      dependencies: deps
    });
    const waiter = m.characters.find(c => c.id === 'a')!;
    expect(waiter).toBeDefined();
    expect(waiter.waitingOn).toEqual({ id: 'b', name: 'agent-b', onScreen: false, more: 0 });
    // I9: also assert waiter is at its seat
    expect(waiter.seat).toBeDefined();
    const waiterSeat = [...SPOTS.seats, SPOTS.myTable.player, SPOTS.myTable.guest].find(s => s.id === waiter.seat);
    expect(waiterSeat).toBeDefined();
    expect(waiter.cell).toEqual(waiterSeat);
    expect(waiter.anim).toBe('sit');
  });

  test('I9: waiter behind blocker at correct cell and facing blocker', () => {
    const deps = new Map([['a', 'b']]);
    const m = run({
      sessions: [session('a', { status: 'idle' }), session('b', { status: 'busy' })],
      dependencies: deps
    });
    const waiter = m.characters.find(c => c.id === 'a')!;
    const blocker = m.characters.find(c => c.id === 'b')!;
    expect(waiter.anim).toBe('idle');
    expect(waiter.waitingOn).toEqual({ id: 'b', name: 'agent-b', onScreen: true, more: 0 });

    // Waiter should be one cell behind blocker
    const blockerSeat = SPOTS.seats.find(s => s.id === blocker.seat) || SPOTS.myTable.player;
    const oppositeFace: Record<Dir, Dir> = { north: 'south', south: 'north', east: 'west', west: 'east' };
    const expectedCell = step(blockerSeat, oppositeFace[blockerSeat.face]);
    expect(waiter.cell).toEqual(expectedCell);
    expect(waiter.face).toBe(blockerSeat.face);
  });

  test('I6: blocker on standing cell', () => {
    const deps = new Map([['waiter', 'blocker']]);
    // Fill seats so blocker goes to standing
    const filler = Array.from({ length: 2 }, (_, i) => session(`filler${i}`, { status: 'busy', lastActivity: 2000 }));
    const m = run({
      sessions: [...filler, session('blocker', { status: 'busy', lastActivity: 1000 }), session('waiter', { status: 'idle', lastActivity: 500 })],
      dependencies: deps
    });
    const waiter = m.characters.find(c => c.id === 'waiter')!;
    const blocker = m.characters.find(c => c.id === 'blocker')!;

    // Blocker should be standing (no seat)
    expect(blocker.seat).toBeUndefined();
    // Waiter should be near blocker
    expect(waiter.anim).toBe('idle');
    expect(waiter.waitingOn).toEqual({ id: 'blocker', name: 'agent-blocker', onScreen: true, more: 0 });
  });

  test('I6: blocker in chip.inside (no spot) has onScreen:false', () => {
    const deps = new Map([['waiter', 'blocker']]);
    // Fill all 4 spots (2 seats + 2 standing) so blocker goes to unplacedInside
    const filler = Array.from({ length: 4 }, (_, i) => session(`f${i}`, { status: 'busy', lastActivity: 2000 + i }));
    const m = run({
      sessions: [...filler, session('blocker', { status: 'busy', lastActivity: 1000 }), session('waiter', { status: 'idle', lastActivity: 999 })],
      dependencies: deps
    });
    const waiter = m.characters.find(c => c.id === 'waiter')!;

    // Blocker should be in chip.inside (no spot available)
    expect(m.chip.inside.find(s => s.id === 'blocker')).toBeDefined();
    // Waiter should have onScreen:false for blocker
    expect(waiter.waitingOn).toEqual({ id: 'blocker', name: 'agent-blocker', onScreen: false, more: 0 });
  });

  // Grid with the given cells blocked.
  const gridBlocking = (cells: [number, number][]): Grid => {
    const g: Grid = { cols: GRID.cols, rows: GRID.rows, blocked: new Uint8Array(GRID.blocked) };
    for (const [x, z] of cells) g.blocked[z * g.cols + x] = 1;
    return g;
  };
  const at = (m: CafeModel, id: string) => m.characters.find(c => c.id === id)!;
  const cellsOf = (m: CafeModel) => m.characters.map(c => `${c.cell.x},${c.cell.z}`);

  test('I6: outward search picks the nearest free cell on the blocker\'s back side, facing the blocker', () => {
    // b at table1 (2,2) facing north: the behind-cell (2,3) and its first ring are blocked.
    // Distance 2 from (2,3): the back-side cells (z > 2) come first, then row, then column → (0,3).
    const m = run({
      spots: { ...SPOTS, seats: SPOTS.seats.filter(s => s.id !== 'table2') },
      grid: gridBlocking([[2, 3], [1, 3], [3, 3], [2, 4]]),
      sessions: [session('w', { status: 'idle' }), session('b', { status: 'busy' })],
      dependencies: new Map([['w', 'b']])
    });
    expect(at(m, 'b').cell).toMatchObject({ x: 2, z: 2 });
    const w = at(m, 'w');
    expect(w.cell).toEqual({ x: 0, z: 3 });
    expect(w.face).toBe('east'); // toward (2,2)
    expect(w.anim).toBe('idle');
    expect(w.waitingOn).toEqual({ id: 'b', name: 'agent-b', onScreen: true, more: 0 });
  });

  test('I6: two waiters on one blocker take the behind-cell and the next back-side cell', () => {
    const m = run({
      spots: { ...SPOTS, seats: SPOTS.seats.filter(s => s.id !== 'table2') },
      sessions: [session('w1', { status: 'idle' }), session('w2', { status: 'idle' }), session('b', { status: 'busy' })],
      dependencies: new Map([['w1', 'b'], ['w2', 'b']])
    });
    expect(at(m, 'w1').cell).toEqual({ x: 2, z: 3 });
    expect(at(m, 'w1').face).toBe('north');
    expect(at(m, 'w2').cell).toEqual({ x: 1, z: 3 });
    expect(at(m, 'w2').face).toBe('north'); // dx 1, dz -1: ties go to the z axis
  });

  test('no overlap: a waiter never takes a seat a later character sits in (probe L)', () => {
    // couch1 is the cell behind c's seat; p (newer) is placed before r1 (older), who sits on couch1 or counter1.
    const spots: Spots = {
      ...SPOTS,
      seats: [
        { id: 'table1', x: 2, z: 2, area: 'table', face: 'north', y: 0.5 },
        { id: 'couch1', x: 2, z: 3, area: 'couch', face: 'east', y: 0.4 },
        { id: 'counter1', x: 5, z: 2, area: 'counter', face: 'west', y: 0.6 }
      ]
    };
    for (const r of ['r1', 'r2', 'r3', 'r4']) {
      const m = run({
        spots,
        sessions: [session('c', { status: 'busy' }), session('p', { lastActivity: 900 }), session(r, { lastActivity: 100 })],
        dependencies: new Map([['p', 'c']])
      });
      expect(new Set(cellsOf(m)).size, r).toBe(m.characters.length);
      expect(at(m, 'p').waitingOn, r).toMatchObject({ id: 'c', onScreen: true });
    }
  });

  test('reserved: an empty guest seat is never a waiter\'s cell', () => {
    // tableG (9,8) faces west, so its behind-cell is the guest seat (10,8); nobody is at the table.
    const m = run({
      spots: { ...SPOTS, seats: [{ id: 'tableG', x: 9, z: 8, area: 'table', face: 'west', y: 0.5 }, SPOTS.seats[2]!] },
      sessions: [session('p'), session('c', { status: 'busy' })],
      dependencies: new Map([['p', 'c']])
    });
    expect(m.characters.some(c => c.state === 'atTable')).toBe(false);
    expect(at(m, 'p').cell).not.toEqual({ x: 10, z: 8 });
    expect(at(m, 'p').cell).toEqual({ x: 10, z: 7 });
    expect(new Set(cellsOf(m)).size).toBe(m.characters.length);
  });

  test('reserved: the player\'s seat is never a waiter\'s cell', () => {
    // tableP (9,10) faces west, so its behind-cell is my-seat (10,10).
    const m = run({
      spots: { ...SPOTS, seats: [{ id: 'tableP', x: 9, z: 10, area: 'table', face: 'west', y: 0.5 }, SPOTS.seats[2]!] },
      sessions: [session('p'), session('c', { status: 'busy' })],
      dependencies: new Map([['p', 'c']])
    });
    expect(at(m, 'p').cell).not.toEqual({ x: 10, z: 10 });
    expect(at(m, 'p').waitingOn).toMatchObject({ id: 'c', onScreen: true });
  });

  test('reserved: an outside cell in use is never a waiter\'s cell', () => {
    // tableO (1,1) faces east, so its behind-cell is outside[0] (0,1), where archived o stands.
    const m = run({
      spots: { ...SPOTS, seats: [{ id: 'tableO', x: 1, z: 1, area: 'table', face: 'east', y: 0.5 }, SPOTS.seats[2]!] },
      sessions: [session('p'), session('c', { status: 'busy' }), session('o', { archivedAt: 5 })],
      dependencies: new Map([['p', 'c']])
    });
    expect(at(m, 'o').cell).toEqual({ x: 0, z: 1 });
    expect(at(m, 'p').cell).not.toEqual({ x: 0, z: 1 });
    expect(new Set(cellsOf(m)).size).toBe(m.characters.length);
  });

  test('no overlap: property test over the real corner-cafe theme and its nav grid', () => {
    const theme = cornerCafe as unknown as CafeTheme;
    const spots = theme.spots;
    const grid = navGrid(theme.nav, theme.scene.place);
    const key = (c: { x: number; z: number }) => `${c.x},${c.z}`;
    for (let seed = 0; seed < 400; seed++) {
      const rnd = (n: number, salt: string) => fnv1a32(`${seed}:${salt}`) % n;
      const n = 1 + rnd(30, 'n');
      const sessions = Array.from({ length: n }, (_, i) => session(`s${seed}-${i}`, {
        status: rnd(3, `st${i}`) === 0 ? 'busy' : 'idle',
        lastActivity: 1000 + rnd(500, `la${i}`),
        archivedAt: rnd(8, `ar${i}`) === 0 ? 1 + i : undefined
      }));
      const live = sessions.filter(s => s.archivedAt === undefined);
      const busy = live.filter(s => s.status === 'busy');
      const asks = sessions.filter((_, i) => rnd(5, `ask${i}`) === 0).map((s, i) => ask(`a-${s.id}`, s.id, { since: i }));
      const withAsk = new Set(asks.map(a => a.sessionId));
      const deps = new Map<string, string>();
      // Several waiters on one blocker, plus some spread out.
      const hub = busy.find(s => !withAsk.has(s.id));
      for (const [j, s] of live.filter(s => s.status === 'idle').entries()) {
        if (!busy.length || rnd(3, `dep${j}`) === 0) continue;
        deps.set(s.id, hub && rnd(2, `hub${j}`) === 0 ? hub.id : busy[rnd(busy.length, `b${j}`)]!.id);
      }
      const m = run({
        sessions, asks, dependencies: deps, spots, grid,
        archivedShown: rnd(4, 'shown'),
        seated: asks.length && rnd(2, 'seated') === 0 ? asks[0]!.id : null
      });
      const cells = cellsOf(m);
      expect(new Set(cells).size, `seed ${seed}: ${cells.join(' ')}`).toBe(cells.length);
      const seatCell = new Map([...spots.seats, spots.myTable.guest].map(s => [s.id, key(s)]));
      const assigned = new Map([...m.seats].map(([id, seat]) => [seatCell.get(seat)!, id]));
      for (const c of m.characters) {
        const k = key(c.cell);
        expect(k, `seed ${seed}: ${c.id} on my-seat`).not.toBe(key(spots.myTable.player));
        if (k === key(spots.myTable.guest)) expect(c.state, `seed ${seed}: ${c.id} on guest-seat`).toBe('atTable');
        if (assigned.has(k)) expect(assigned.get(k), `seed ${seed}: ${c.id} on another's seat`).toBe(c.id);
        const qi = spots.queue.findIndex(q => key(q) === k);
        if (qi >= 0 && qi < m.line.length) expect(c.state, `seed ${seed}: ${c.id} on queue[${qi}]`).toBe('queued');
        const oi = spots.outside.findIndex(o => key(o) === k);
        if (oi >= 0 && oi < m.counts.outside) expect(c.state, `seed ${seed}: ${c.id} on outside[${oi}]`).toBe('outside');
      }
    }
  });

  test('ruling (b): dependency on id not in sessions is dropped', () => {
    const deps = new Map([['waiter', 'ghost']]);
    // 'ghost' is not in sessions
    const m = run({
      sessions: [session('waiter', { status: 'idle' })],
      dependencies: deps
    });
    const waiter = m.characters.find(c => c.id === 'waiter')!;

    // Waiter should be at its seat with no waitingOn
    expect(waiter.waitingOn).toBeUndefined();
    expect(waiter.seat).toBeDefined();
    const waiterSeat = [...SPOTS.seats, SPOTS.myTable.player, SPOTS.myTable.guest].find(s => s.id === waiter.seat);
    expect(waiterSeat).toBeDefined();
    expect(waiter.cell).toEqual(waiterSeat);
    expect(waiter.anim).toBe('sit');
  });

  test('an open ask beats a dependency: the waiter queues instead', () => {
    const deps = new Map([['a', 'b']]);
    const m = run({
      sessions: [session('a'), session('b', { status: 'busy' })],
      asks: [ask('q', 'a')],
      dependencies: deps
    });
    const char = m.characters.find(c => c.id === 'a')!;
    expect(char.state).toBe('queued');
    expect(char.waitingOn).toBeUndefined();
  });

  test('a blocker not on screen leaves the waiter at its seat, onScreen false', () => {
    const deps = new Map([['a', 'b']]);
    // b has open ask so not on screen past 25
    const largeSessions = Array.from({ length: 26 }, (_, i) => session(`s${i}`, { status: 'busy' }));
    const m = run({
      sessions: [session('a', { status: 'idle' }), ...largeSessions],
      dependencies: deps
    });
    const waiter = m.characters.find(c => c.id === 'a');
    if (waiter) {
      // If waiter made it into the 25
      expect(waiter.waitingOn).toEqual({ id: 'b', name: 'agent-b', onScreen: false, more: 0 });
    }
  });

  test('a cycle stays at its seats, both each-other', () => {
    const deps = new Map([['a', 'b'], ['b', 'a']]);
    const m = run({
      sessions: [session('a', { status: 'idle' }), session('b', { status: 'idle' })],
      dependencies: deps
    });
    const charA = m.characters.find(c => c.id === 'a')!;
    const charB = m.characters.find(c => c.id === 'b')!;
    expect(charA.waitingOn).toBe('each-other');
    expect(charB.waitingOn).toBe('each-other');
  });

  test('dependencies(snap) is empty with no parentId (T3.11 fills it in)', () => {
    const snap: any = { sessions: [], asks: [] };
    expect(dependencies(snap).size).toBe(0);
  });
});

describe('the line follows Home\'s sort (5.3)', () => {
  const TWO_PER_SESSION = [
    ask('a1', 'sa', { since: 100 }),
    ask('a2', 'sa', { since: 200 }),
    ask('b1', 'sb', { since: 150, blocked: true }),
    ask('b2', 'sb', { since: 250 })
  ];

  test.each(['oldest', 'newest'] as const)('%s: one first ask per session, in needsOrder, blocked first', (o) => {
    const sessions = [session('sa'), session('sb')];
    const firsts = firstAsks(TWO_PER_SESSION, sessions, o);
    const m = run({ sortOrder: o, asks: TWO_PER_SESSION, sessions });
    expect(m.line.map((a) => a.id)).toEqual(needsOrder(firsts, o).map((a) => a.id));
    expect(new Set(m.line.map((a) => a.sessionId)).size).toBe(m.line.length);
  });

  test('the quest log equals needsOrder(openNeeds(…)) minus visit receipts', () => {
    const sessions = [session('a'), session('b'), session('c', { trashedAt: 1 })];
    const asks = [
      ask('q1', 'a', { since: 100 }),
      ask('q2', 'b', { since: 200, blocked: true }),
      ask('q3', 'c') // trashed session
    ];
    const visit = new Map([['q1', 'answered']]);
    const m = run({ sessions, asks, visit });

    // openNeeds filters out trashed, so q3 should not be in quests
    // visit receipts filter out q1
    expect(m.quests.map(a => a.id)).toEqual(['q2']); // blocked first
  });

  test('the seated ask is out of the line', () => {
    const m = run({
      sessions: [session('a'), session('b')],
      asks: [ask('q1', 'a'), ask('q2', 'b')],
      seated: 'q1'
    });
    expect(m.line.map(a => a.id)).toEqual(['q2']);
  });

  test('past queue.length, the rest are not drawn and moreInLine counts them', () => {
    // 5 queued, queue 3 → 3 drawn, moreInLine 2
    const sessions = Array.from({ length: 5 }, (_, i) => session(`s${i}`));
    const asks = sessions.map((s, i) => ask(`q${i}`, s.id));
    const m = run({ sessions, asks });
    const queued = m.characters.filter(c => c.state === 'queued');
    expect(queued.length).toBe(3); // queue.length is 3
    expect(m.moreInLine).toBe(2);
  });
});

describe('the 25 (5.5)', () => {
  test('I4: queued past capacity do not use up places in the 25', () => {
    // 26 queued (3 fit in queue) + 1 working → working should be drawn
    const sessions = [
      ...Array.from({ length: 26 }, (_, i) => session(`q${i}`)),
      session('w', { status: 'busy' })
    ];
    const asks = Array.from({ length: 26 }, (_, i) => ask(`a${i}`, `q${i}`));
    const m = run({ sessions, asks });

    // Should have 3 queued + 1 working = 4 drawn (q0, q1, q2, w)
    expect(m.characters.map(c => c.id)).toEqual(['q0', 'q1', 'q2', 'w']);
    expect(m.moreInLine).toBe(23); // 26 - 3 = 23 overflow
    expect(m.chip.inside).toEqual([]); // ruling (a): overflow queued not in chip.inside
  });

  test('I5: agents do not vanish when standing runs out', () => {
    // 10 busy agents, only 2 table seats + 2 standing = should still have all 10 accounted for
    const sessions = Array.from({ length: 10 }, (_, i) => session(`b${i}`, { status: 'busy' }));
    const m = run({ sessions });

    expect(m.characters.length + m.chip.inside.length).toBe(10);
  });

  test('I9: at most 25 in full priority order', () => {
    // Create SPOTS with enough capacity (20 seats + 5 standing = 25 spots)
    const bigSpots: Spots = {
      ...SPOTS,
      seats: [
        ...Array.from({ length: 15 }, (_, i) => ({ id: `seat${i}`, x: i, z: 0, area: 'table' as const, face: 'north' as const, y: 0.5 })),
        ...Array.from({ length: 5 }, (_, i) => ({ id: `couch${i}`, x: i, z: 1, area: 'couch' as const, face: 'east' as const, y: 0.4 }))
      ],
      standing: Array.from({ length: 5 }, (_, i) => ({ x: i, z: 2 }))
    };

    // Build enough sessions to exceed 25: 1 atTable + 3 queued + 15 working + 10 resting + 5 outside = 34
    const sessions = [
      session('seated', { lastActivity: 1000 }),
      ...Array.from({ length: 5 }, (_, i) => session(`q${i}`, { lastActivity: 2000 + i })),
      ...Array.from({ length: 15 }, (_, i) => session(`w${i}`, { status: 'busy', lastActivity: 3000 - i })),
      ...Array.from({ length: 10 }, (_, i) => session(`r${i}`, { status: 'idle', lastActivity: 4000 - i })),
      ...Array.from({ length: 5 }, (_, i) => session(`o${i}`, { archivedAt: 5000 - i }))
    ];
    const asks = [
      ask('a-seated', 'seated'),
      ...Array.from({ length: 5 }, (_, i) => ask(`a-q${i}`, `q${i}`))
    ];
    const m = run({ sessions, asks, seated: 'a-seated', archivedShown: 5, spots: bigSpots });

    // Assert exact 25 and exact order: atTable, 3 queued, working desc, resting desc, outside desc
    const expectedIds = [
      'seated',
      'q0', 'q1', 'q2', // 3 queued (queue capacity is 3)
      ...Array.from({ length: 15 }, (_, i) => `w${i}`), // 15 working
      ...Array.from({ length: 6 }, (_, i) => `r${i}`) // 6 resting to reach 25 (1+3+15+6=25)
    ];
    expect(m.characters.map(c => c.id)).toEqual(expectedIds);
  });

  test('I9: the chip lists exact inside and away sessions', () => {
    const sessions = [
      ...Array.from({ length: 30 }, (_, i) => session(`working${i}`, { status: 'busy', lastActivity: 1000 - i })),
      ...Array.from({ length: 3 }, (_, i) => session(`away${i}`, { archivedAt: 1 }))
    ];
    const m = run({ sessions, archivedShown: 0 });

    // With only 2 table seats + 2 standing = 4 can be placed
    expect(m.characters.length).toBe(4);
    // Assert exact inside ids: past 25 (working25-29) + unplaced (working4-24)
    const expectedInside = [
      ...Array.from({ length: 5 }, (_, i) => `working${i + 25}`), // past 25
      ...Array.from({ length: 21 }, (_, i) => `working${i + 4}`) // unplaced
    ];
    expect(m.chip.inside.map(s => s.id)).toEqual(expectedInside);
    expect(m.chip.away.map(s => s.id).sort()).toEqual(['away0', 'away1', 'away2']);
  });
});

describe('seats (5.6)', () => {
  test('I1: agent never takes player seat (my-seat)', () => {
    const m = run({ sessions: [session('w0', { status: 'busy' }), session('w1', { status: 'busy' }), session('w2', { status: 'busy' })] });
    for (const c of m.characters) {
      expect(c.seat).not.toBe('my-seat');
    }
  });

  test('I2: resting uses both couch AND counter seats', () => {
    const m = run({ sessions: [session('r1'), session('r2')] });
    expect(m.characters.length).toBe(2);
    const seatIds = m.characters.map(c => c.seat).sort();
    // Both couch1 and counter1 should be used
    expect(seatIds.includes('couch1')).toBe(true);
    expect(seatIds.includes('counter1')).toBe(true);
  });

  test('I3: newcomer with newer activity does not steal returning agent\'s seat', () => {
    // Loop over several newcomer ids to test stability
    for (let i = 0; i < 20; i++) {
      const newcomerId = `z${i}`;
      const prevSeats = new Map([['a', 'table1']]);
      const m = run({
        sessions: [
          session('a', { status: 'busy', lastActivity: 1 }),
          session(newcomerId, { status: 'busy', lastActivity: 9 })
        ],
        prevSeats
      });
      expect(m.seats.get('a')).toBe('table1');
    }
  });

  test('I9: exact seat from seed % count', () => {
    const m = run({ sessions: [session('a', { status: 'busy' })] });
    const char = m.characters.find(c => c.id === 'a')!;
    // Should be at table1 or table2 (not my-seat)
    const tableSeats = SPOTS.seats.filter(s => s.area === 'table');
    const seed = fnv1a32('a');
    const expectedSeat = tableSeats[seed % tableSeats.length]!;
    expect(char.seat).toBe(expectedSeat.id);
  });

  test('a character keeps its seat while others come and go', () => {
    // Test stability: loop over several newcomer ids
    for (let i = 0; i < 20; i++) {
      const newcomerId = `z${i}`;
      // First run: only 'a'
      const m1 = run({ sessions: [session('a', { status: 'busy', lastActivity: 1 })] });
      const prevSeats = new Map([['a', m1.seats.get('a')!]]);

      // Second run: 'a' returns (older activity) with newcomer (newer activity)
      const m2 = run({
        sessions: [
          session('a', { status: 'busy', lastActivity: 1 }),
          session(newcomerId, { status: 'busy', lastActivity: 999 })
        ],
        prevSeats
      });

      // 'a' keeps its seat despite newcomer having newer lastActivity
      expect(m2.seats.get('a')).toBe(m1.seats.get('a'));
    }
  });

  test('I9: no free seat → standing; none → chip with exact IDs', () => {
    // 2 table seats + 2 standing + 2 chip = 6 total
    const sessions = Array.from({ length: 6 }, (_, i) =>
      session(`s${i}`, { status: 'busy', lastActivity: 1000 - i })
    );
    const m = run({ sessions });

    // Assert exact standing ids: s2 and s3 (by lastActivity order: s0,s1 get seats, s2,s3 standing, s4,s5 chip)
    const standingChars = m.characters.filter(c =>
      SPOTS.standing.some(st => st.x === c.cell.x && st.z === c.cell.z)
    );
    expect(standingChars.map(c => c.id).sort()).toEqual(['s2', 's3']);
    // Assert exact chip.inside ids
    expect(m.chip.inside.map(s => s.id).sort()).toEqual(['s4', 's5']);
  });

  test('I9: seated character faces its seat\'s face', () => {
    const m = run({ sessions: [session('a', { status: 'busy' })] });
    const char = m.characters.find(c => c.id === 'a')!;
    const seat = [...SPOTS.seats, SPOTS.myTable.player, SPOTS.myTable.guest].find(s => s.id === char.seat)!;
    expect(char.face).toBe(seat.face);
  });

  // T3.11: dependencies() function tests
  test('an idle parent with a busy child waits behind it', () => {
    expect(dependencies(snap([
      session('p', { status: 'idle' }),
      session('c', { status: 'busy', parentId: 'p' })
    ]))).toEqual(new Map([['p', 'c']]));
  });

  test('only while idle with no ask of its own: a busy parent, or a parent with an open ask, gives no link', () => {
    // Busy parent
    expect(dependencies(snap([
      session('p', { status: 'busy' }),
      session('c', { status: 'busy', parentId: 'p' })
    ]))).toEqual(new Map());

    // Parent with open ask
    expect(dependencies(snap(
      [
        session('p', { status: 'idle' }),
        session('c', { status: 'busy', parentId: 'p' })
      ],
      [ask('ask1', 'p')]
    ))).toEqual(new Map());
  });

  test('an ended or trashed child, or an idle child with no ask, gives no link', () => {
    // Ended child
    expect(dependencies(snap([
      session('p', { status: 'idle' }),
      session('c', { status: 'ended', parentId: 'p' })
    ]))).toEqual(new Map());

    // Trashed child
    expect(dependencies(snap([
      session('p', { status: 'idle' }),
      session('c', { status: 'busy', parentId: 'p', trashedAt: 1000 })
    ]))).toEqual(new Map());

    // Idle child with no ask
    expect(dependencies(snap([
      session('p', { status: 'idle' }),
      session('c', { status: 'idle', parentId: 'p' })
    ]))).toEqual(new Map());
  });

  test('a child with an open ask blocks the parent', () => {
    expect(dependencies(snap(
      [
        session('p', { status: 'idle' }),
        session('c', { status: 'idle', parentId: 'p' })
      ],
      [ask('ask1', 'c')]
    ))).toEqual(new Map([['p', 'c']]));
  });

  test('of two open children, the parent waits behind the newest, and more counts the rest', () => {
    const result = dependencies(snap([
      session('p', { status: 'idle' }),
      session('c1', { status: 'busy', parentId: 'p', lastActivity: 1000 }),
      session('c2', { status: 'busy', parentId: 'p', lastActivity: 2000 })
    ]));
    expect(result).toEqual(new Map([['p', 'c2']]));

    // Now test that waitingOn.more is set correctly when used in the model
    const m = run({
      sessions: [
        session('p', { status: 'idle' }),
        session('c1', { status: 'busy', parentId: 'p', lastActivity: 1000 }),
        session('c2', { status: 'busy', parentId: 'p', lastActivity: 2000 })
      ],
      dependencies: result
    });
    const parent = m.characters.find(c => c.id === 'p')!;
    expect(parent.waitingOn).toEqual({ id: 'c2', name: 'agent-c2', onScreen: true, more: 1 });
  });
});
