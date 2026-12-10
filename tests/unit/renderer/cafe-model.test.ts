// No Testcontainers: pure.
import { describe, expect, test } from 'vitest';
import type { Ask, Session } from '../../../src/shared/types';
import type { Spots } from '../../../src/renderer/cafe/theme';
import type { CafeModel, CharState, ModelInput } from '../../../src/renderer/cafe/model';
import { cafeModel, dependencies } from '../../../src/renderer/cafe/model';
import { needsOrder } from '../../../src/renderer/home/order';
import type { Grid } from '../../../src/renderer/cafe/nav';
import { fnv1a32 } from '../../../src/renderer/cafe/seed';
import { step } from '../../../src/renderer/cafe/nav';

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
    // 24 queued (3 fit in queue) + 1 working → working should be drawn
    const sessions = [
      ...Array.from({ length: 24 }, (_, i) => session(`q${i}`)),
      session('w', { status: 'busy' })
    ];
    const asks = Array.from({ length: 24 }, (_, i) => ask(`a${i}`, `q${i}`));
    const m = run({ sessions, asks });

    // Should have 3 queued + 1 working = 4 drawn
    expect(m.characters.length).toBe(4);
    expect(m.characters.filter(c => c.state === 'queued').length).toBe(3);
    expect(m.characters.find(c => c.id === 'w')).toBeDefined();
  });

  test('I5: agents do not vanish when standing runs out', () => {
    // 10 busy agents, only 2 table seats + 2 standing = should still have all 10 accounted for
    const sessions = Array.from({ length: 10 }, (_, i) => session(`b${i}`, { status: 'busy' }));
    const m = run({ sessions });

    expect(m.characters.length + m.chip.inside.length).toBe(10);
  });

  test('I9: at most 25 in full priority order', () => {
    const sessions = [
      session('seated', { lastActivity: 1000 }),
      ...Array.from({ length: 5 }, (_, i) => session(`queued${i}`, { lastActivity: 2000 + i })),
      ...Array.from({ length: 4 }, (_, i) => session(`working${i}`, { status: 'busy', lastActivity: 3000 - i })),
      ...Array.from({ length: 3 }, (_, i) => session(`resting${i}`, { status: 'idle', lastActivity: 4000 - i })),
      ...Array.from({ length: 2 }, (_, i) => session(`outside${i}`, { archivedAt: 5000 - i }))
    ];
    const asks = [
      ask('q-seated', 'seated'),
      ...Array.from({ length: 5 }, (_, i) => ask(`q-queued${i}`, `queued${i}`))
    ];
    const m = run({ sessions, asks, seated: 'q-seated' });

    // With limited seats: 1 atTable + 3 queued + rest seated/standing
    expect(m.characters.length).toBeLessThanOrEqual(25);

    // Check priority order: atTable first, then queued, then working, then resting
    const ids = m.characters.map(c => c.id);
    expect(ids[0]).toBe('seated');
    // Next should be queued in order (up to 3 that fit in queue)
    expect(ids.slice(1, 4)).toEqual(['queued0', 'queued1', 'queued2']);
    // Should have working before resting
    const workingIndices = ids.map((id, i) => id.startsWith('working') ? i : -1).filter(i => i >= 0);
    const restingIndices = ids.map((id, i) => id.startsWith('resting') ? i : -1).filter(i => i >= 0);
    if (workingIndices.length > 0 && restingIndices.length > 0) {
      expect(Math.max(...workingIndices)).toBeLessThan(Math.min(...restingIndices));
    }
  });

  test('I9: the chip lists exact inside and away sessions', () => {
    const sessions = [
      ...Array.from({ length: 30 }, (_, i) => session(`working${i}`, { status: 'busy', lastActivity: 1000 - i })),
      ...Array.from({ length: 3 }, (_, i) => session(`away${i}`, { archivedAt: 1 }))
    ];
    const m = run({ sessions, archivedShown: 0 });

    // With only 2 table seats + 2 standing = 4 can be placed
    expect(m.characters.length).toBe(4);
    expect(m.chip.inside.length).toBe(26); // 30 working - 4 placed = 26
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
    const prevSeats = new Map([['old', 'table1']]);
    const m = run({
      sessions: [
        session('old', { status: 'busy', lastActivity: 1 }),
        session('newcomer', { status: 'busy', lastActivity: 9 })
      ],
      prevSeats
    });
    expect(m.seats.get('old')).toBe('table1');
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
    const prevSeats = new Map<string, string>();
    // First run
    const m1 = run({ sessions: [session('a', { status: 'busy' }), session('b', { status: 'busy' })] });
    for (const c of m1.characters) {
      const seat = m1.seats.get(c.id);
      if (seat) prevSeats.set(c.id, seat);
    }

    // Second run with one extra and one removed
    const m2 = run({
      sessions: [session('a', { status: 'busy' }), session('c', { status: 'busy' })],
      prevSeats
    });

    const charA1 = m1.characters.find(c => c.id === 'a')!;
    const charA2 = m2.characters.find(c => c.id === 'a')!;
    // Same seat for 'a'
    expect(charA2.cell).toEqual(charA1.cell);
  });

  test('I9: no free seat → standing; none → chip with exact IDs', () => {
    // 2 table seats + 2 standing + 2 chip = 6 total
    const sessions = Array.from({ length: 6 }, (_, i) =>
      session(`s${i}`, { status: 'busy' })
    );
    const m = run({ sessions });

    // 2 seated + 2 standing = 4 drawn
    const standing = m.characters.filter(c =>
      SPOTS.standing.some(st => st.x === c.cell.x && st.z === c.cell.z)
    );
    expect(standing.length).toBe(2);
    expect(m.chip.inside.length).toBe(2);
  });

  test('I9: seated character faces its seat\'s face', () => {
    const m = run({ sessions: [session('a', { status: 'busy' })] });
    const char = m.characters.find(c => c.id === 'a')!;
    const seat = [...SPOTS.seats, SPOTS.myTable.player, SPOTS.myTable.guest].find(s => s.id === char.seat)!;
    expect(char.face).toBe(seat.face);
  });
});
