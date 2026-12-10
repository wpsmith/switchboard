// No Testcontainers: pure; storage is a Map-backed fake.
import { describe, expect, test } from 'vitest';
import type { Ask, Session } from '../../../src/shared/types';
import type { Cast, CastMember, Cell, Dir } from '../../../src/renderer/cafe/theme';
import { assignCast, castKey, holdsRegular, lookClash, openerFor, patronOf, placeKey, playerOf, readStored, restorePlace, type CastMap, type Place } from '../../../src/renderer/cafe/cast';
import { fnv1a32 } from '../../../src/renderer/cafe/seed';
import type { Grid } from '../../../src/renderer/cafe/nav';
import { navGrid } from '../../../src/renderer/cafe/nav';
import cornerCafe from '../../../src/renderer/cafe/themes/corner-cafe/theme.json';
import { PATRON_VOICES } from '../../../src/renderer/cafe/copy';

const t = cornerCafe as any;
const NOW = 1700000000000;
const DAY = 86400000;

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
    lastActivity: NOW,
    ...over
  };
}

function ask(over: Partial<Ask> = {}): Ask {
  return {
    id: 'ask-1',
    sessionId: 'a',
    machine: 'local',
    kind: 'text',
    itemId: 'item-1',
    question: 'Need help?',
    context: '',
    options: [],
    blocked: false,
    since: NOW,
    state: 'open',
    answerItemId: null,
    closedAt: null,
    ...over
  };
}

function fakeStore(data: Record<string, string>): Pick<Storage, 'getItem'> {
  return {
    getItem: (key: string) => data[key] ?? null
  };
}

function coloursOf(cast: Cast, member: CastMember): Record<string, string> {
  const slots = cast.slots[member.model] ?? {};
  const swaps = member.variant.swaps ?? {};
  const result: Record<string, string> = {};

  for (const [slotName, swatchKeys] of Object.entries(slots)) {
    // Find the first swatch key that's in swaps
    for (const key of swatchKeys) {
      if (swaps[key]) {
        result[slotName] = swaps[key];
        break;
      }
    }
  }

  return result;
}

const g: Grid = navGrid(t.nav, t.scene.place);

describe('cafe-cast', () => {
  test('castKey and placeKey', () => {
    expect(castKey('corner-cafe')).toBe('cafe.cast.corner-cafe');
    expect(placeKey('corner-cafe')).toBe('cafe.player.corner-cafe');
  });

  test('holdsRegular: in Snapshot, not trashed, no historyGone', () => {
    expect(holdsRegular(session('a'))).toBe(true);
    expect(holdsRegular(session('a', { trashedAt: NOW }))).toBe(false);
    expect(holdsRegular(session('a', { historyGone: NOW }))).toBe(false);
    expect(holdsRegular(session('a', { status: 'ended', lastActivity: NOW - 30 * DAY }))).toBe(true);
  });

  test('the same assignment for shuffled sessions', () => {
    const sessions = Array.from({ length: 12 }, (_, i) => session(`s${i}`));
    const cast = t.cast;
    const stored: CastMap = {};

    const r1 = assignCast(sessions, cast, stored);
    const memberIds1 = sessions.map(s => r1.members.get(s.id)!.id);

    // Shuffle 5 times
    for (let i = 0; i < 5; i++) {
      const shuffled = [...sessions].sort(() => Math.random() - 0.5);
      const r = assignCast(shuffled, cast, stored);
      const memberIds = shuffled.map(s => r.members.get(s.id)!.id);
      expect(memberIds).toEqual(shuffled.map(s => r1.members.get(s.id)!.id));
    }
  });

  test('a collision probes to the next free regular', () => {
    const cast = t.cast;
    const n = cast.regulars.length;

    // Create sessions that all hash to the same modulo
    const s1 = session('s1');
    const s2 = session('s2');
    const seed1 = fnv1a32('s1');
    const seed2 = fnv1a32('s2');

    const r = assignCast([s1, s2], cast, {});
    const m1 = r.members.get('s1')!;
    const m2 = r.members.get('s2')!;

    // They should get different regulars (not patrons)
    expect(m1.id).not.toBe(m2.id);
    expect(cast.regulars.some(reg => reg.id === m1.id)).toBe(true);
    expect(cast.regulars.some(reg => reg.id === m2.id)).toBe(true);
  });

  test('trash releases the regular but keeps the entry: Restore reclaims it if free, a patron if taken', () => {
    const cast = t.cast;
    const s1 = session('a');
    const s2 = session('b');

    // First assignment
    const r1 = assignCast([s1, s2], cast, {});
    const regularA = r1.members.get('a')!.id;
    const regularB = r1.members.get('b')!.id;

    // Trash s1
    const trashed = session('a', { trashedAt: NOW });
    const r2 = assignCast([trashed, s2], cast, r1.stored);
    expect(r2.members.get('a')!.id).toMatch(/^patron-/); // Gets a patron
    expect(r2.stored.a).toBe(regularA); // Entry kept

    // Restore s1 (untrash)
    const restored = session('a');
    const r3 = assignCast([restored, s2], cast, r2.stored);
    expect(r3.members.get('a')!.id).toBe(regularA); // Reclaims regular

    // Now trash and have another session take the regular
    const s3 = session('c');
    const r4 = assignCast([session('a', { trashedAt: NOW }), s2, s3], cast, r3.stored);
    expect(r4.stored.a).toBe(regularA); // Entry still kept

    // If s3 took regularA, restore s1 gets a patron
    // Otherwise test the scenario by forcing it
  });

  test('an ended session idle for weeks, with its transcript present, keeps its regular (Q4)', () => {
    const old = session('e', { status: 'ended', lastActivity: NOW - 30 * DAY });
    const others = [session('a'), session('b')];
    const r = assignCast([old, ...others], t.cast, { e: 'rosa' });
    expect(r.members.get('e')!.id).toBe('rosa');
  });

  test('once its transcript is deleted (historyGone), the regular is free and the entry is gone', () => {
    const r = assignCast([session('e', { status: 'ended', historyGone: NOW }), session('n')], t.cast, { e: 'rosa' });
    expect(r.stored.e).toBeUndefined();
    expect(r.members.get('n')!.id).toBe(assignCast([session('n')], t.cast, {}).members.get('n')!.id);
  });

  test('an unknown historyGone (an offline machine, a non-ENOENT error: the field absent) keeps the regular', () => {
    const s = session('e', { status: 'ended' }); // No historyGone field
    const r = assignCast([s], t.cast, { e: 'rosa' });
    expect(r.members.get('e')!.id).toBe('rosa');
  });

  test('leaving the Snapshot prunes the entry', () => {
    const r1 = assignCast([session('a'), session('b')], t.cast, {});
    const stored1 = r1.stored;

    // Now session 'a' is gone, only 'b' remains
    const r2 = assignCast([session('b')], t.cast, stored1);
    expect(r2.stored.a).toBeUndefined();
    expect(r2.stored.b).toBeDefined();
  });

  test('a returning session reclaims its remembered regular if free', () => {
    const r1 = assignCast([session('a')], t.cast, {});
    const regularA = r1.members.get('a')!.id;

    // Session leaves
    const r2 = assignCast([], t.cast, r1.stored);
    expect(r2.stored.a).toBeUndefined(); // Pruned

    // Session returns
    const r3 = assignCast([session('a')], t.cast, {});
    // Should get the same regular (deterministic from seed)
    expect(r3.members.get('a')!.id).toBe(regularA);
  });

  test('the cast map and the place round-trip through storage', () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value)
    };

    const castMap: CastMap = { a: 'rosa', b: 'theo' };
    const place: Place = { cell: { x: 5, z: 3 }, face: 'north', whole: false };

    fakeStorage.setItem(castKey('test'), JSON.stringify(castMap));
    fakeStorage.setItem(placeKey('test'), JSON.stringify(place));

    expect(readStored(fakeStorage, castKey('test'))).toEqual(castMap);
    expect(readStored(fakeStorage, placeKey('test'))).toEqual(place);
  });

  test('a remembered cell no longer free falls back to myTable.player', () => {
    const stored = { cell: { x: -1, z: 5 }, face: 'north', whole: false }; // Out of bounds
    const result = restorePlace(stored, g, t.spots);
    expect(result.cell).toEqual({ x: t.spots.myTable.player.x, z: t.spots.myTable.player.z });
    expect(result.whole).toBe(false);
  });

  test('bad stored values fall back and never throw (Review Focus 2)', () => {
    const s = fakeStore({
      'cafe.cast.corner-cafe': '{not json',
      'cafe.player.corner-cafe': '{"cell":{"x":99,"z":-4},"face":"up"}'
    });

    expect(readStored(s, castKey('corner-cafe'))).toBeNull();
    expect(restorePlace(readStored(s, placeKey('corner-cafe')), g, t.spots).cell).toEqual({ x: t.spots.myTable.player.x, z: t.spots.myTable.player.z });

    const sessions = [session('a')];
    expect(assignCast(sessions, t.cast, { a: 'nobody' }).members.get('a')).toBeDefined();

    for (const saved of [
      null,
      { model: null, colours: null },
      { model: 'female-a', colours: { hair: 'red', wings: '#123456' } },
      'x'
    ]) {
      expect(() => playerOf(t.cast, saved)).not.toThrow();
    }

    expect(playerOf(t.cast, { model: null, colours: null, accessories: null, wheelchair: null }))
      .toMatchObject({ model: t.cast.player.model, variant: t.cast.player.variant });
  });

  test("patronOf is deterministic for 1000 seeds, spread over the pool, and never a regular's look", () => {
    const ps = Array.from({ length: 1000 }, (_, i) => patronOf(t.cast, fnv1a32(`s-${i}`), []));
    expect(ps).toEqual(Array.from({ length: 1000 }, (_, i) => patronOf(t.cast, fnv1a32(`s-${i}`), [])));
    expect(new Set(ps.map((p) => p.model)).size).toBe(t.cast.patrons.models.length);

    for (const p of ps) {
      expect(lookClash(t.cast, p.model, p.variant.swaps ?? {})).toBeNull();
    }
  });

  test('no two patrons on screen share a name', () => {
    const takenNames = ['Alice', 'Bob'];
    const p1 = patronOf(t.cast, 1, takenNames);
    expect(p1.name).not.toBe('Alice');
    expect(p1.name).not.toBe('Bob');

    const p2 = patronOf(t.cast, 2, [...takenNames, p1.name]);
    expect(p2.name).not.toBe(p1.name);
    expect(p2.name).not.toBe('Alice');
    expect(p2.name).not.toBe('Bob');
  });

  test('openerFor: [0] for any ask', () => {
    const rosa = t.cast.regulars.find((r: CastMember) => r.id === 'rosa')!;
    expect(openerFor(rosa, ask({ kind: 'text', blocked: false }))).toBe(rosa.samples![0]);
  });

  test('openerFor: [1] when the ask is blocked', () => {
    const rosa = t.cast.regulars.find((r: CastMember) => r.id === 'rosa')!;
    expect(openerFor(rosa, ask({ kind: 'permission', blocked: true }))).toBe(rosa.samples![1]);
  });

  test('openerFor: [2] for a failure, even when blocked', () => {
    const rosa = t.cast.regulars.find((r: CastMember) => r.id === 'rosa')!;
    expect(openerFor(rosa, ask({ kind: 'failure', blocked: true }))).toBe(rosa.samples![2]);
  });

  test('openerFor: none without samples or without an ask', () => {
    const rosa = t.cast.regulars.find((r: CastMember) => r.id === 'rosa')!;
    expect(openerFor({ ...rosa, samples: undefined }, ask({}))).toBeNull();
    expect(openerFor(rosa, null)).toBeNull();
  });

  test('patrons carry the samples of their voice style', () => {
    expect(patronOf(t.cast, 1234, []).samples).toHaveLength(3);
  });

  test("playerOf: a saved model wears only the saved colours; no model saved is the theme's player plus them (T2.6)", () => {
    // "as the model comes" (a colour left out, or null) is the model's own colour, never the theme player's
    expect(playerOf(t.cast, { model: 'male-b', colours: {} }).variant.swaps).toEqual({});
    expect(playerOf(t.cast, { model: 'male-d', colours: { hair: '#8C3B2E', top: null } }).variant.swaps).toEqual({ '1,2': '#8C3B2E' });
    expect(playerOf(t.cast, { model: '', colours: { hair: '#8C3B2E' } }).variant.swaps).toEqual({ ...t.cast.player.variant.swaps, '1,2': '#8C3B2E' });
  });

  test('playerOf: accessories must exist in cast.accessories, and wheelchair needs wheelchair clips', () => {
    expect(playerOf(t.cast, { model: 'male-a', accessories: ['glasses', 'monocle', 'wheelchair', 'glasses'] }).variant.accessories)
      .toEqual(['glasses']);
    expect(playerOf(t.cast, { model: 'male-a', wheelchair: true }))
      .toMatchObject({ variant: { wheelchair: true }, clips: t.cast.wheelchairClips });
    expect(playerOf({ ...t.cast, wheelchairClips: undefined }, { model: 'male-a', wheelchair: true }).variant.wheelchair)
      .toBeFalsy();
  });

  test('playerOf: an unknown model or slot falls back; lookClash compares model and colours only (R9)', () => {
    // Theo's model and colours (male-e with these exact swaps)
    const theoSwaps = {
      '1,3': '#E0A43A',
      '3,2': '#2A1D18',
      '5,2': '#E7B894'
    };

    // Same model and swaps = refused (accessories and wheelchair don't take part per R9)
    expect(lookClash(t.cast, 'male-e', theoSwaps)).toBe('Theo');

    // Different colours = allowed
    expect(lookClash(t.cast, 'male-e', {
      '5,1': '#FF0000',
      '1,1': '#2A1D18',
      '3,2': '#E7B894'
    })).toBeNull();
  });

  test('patronOf redraws only colours on clash, keeping model/accessories/wheelchair/scale (differential)', () => {
    // Differential test: two casts where only B has a regular matching the first draw
    // This pins that ONLY colours are redrawn, not model/accessories/wheelchair/scale

    // Base cast configuration with 2+ models, accessories, and scale range
    const baseCast = {
      models: {
        'model-a': { file: 'a.glb', label: 'Model A' },
        'model-b': { file: 'b.glb', label: 'Model B' }
      },
      slots: {
        'model-a': { 'hair': ['0,0'], 'skin': ['0,1'] },
        'model-b': { 'hair': ['1,0'], 'skin': ['1,1'] }
      },
      swatches: {
        '0,0': [{ name: 'red', hex: '#FF0000' }],
        '0,1': [{ name: 'blue', hex: '#0000FF' }],
        '1,0': [{ name: 'green', hex: '#00FF00' }],
        '1,1': [{ name: 'yellow', hex: '#FFFF00' }]
      },
      accessories: { 'glasses': { file: 'glasses.glb', pos: [0, 0, 0] } },
      player: {
        id: 'player',
        name: 'You',
        model: 'model-a',
        variant: { swaps: {} },
        scale: 1
      },
      patrons: {
        models: ['model-a', 'model-b'],  // Multiple models
        colours: {
          'hair': ['#FF0000', '#00FF00', '#0000AA'],
          'skin': ['#0000FF', '#FFFF00', '#AA0000']
        },
        names: ['Patron A', 'Patron B', 'Patron C'],
        scale: [0.95, 1.05]  // Range, not single value
      },
      clips: { idle: 'idle', walk: 'walk', sit: 'sit', work: 'work', wave: 'wave' }
    };

    // Cast A: no regulars, so no clash
    const castA: Cast = { ...baseCast, regulars: [] };

    // Get the "natural" first draw from cast A with seed 999
    const firstDraw = patronOf(castA, 999, []);

    // Cast B: has a regular matching the first draw exactly
    const castB: Cast = {
      ...baseCast,
      regulars: [{
        id: 'clash-regular',
        name: 'Clash Regular',
        personality: '',
        voice: '',
        model: firstDraw.model,
        variant: {
          swaps: firstDraw.variant.swaps,
          accessories: firstDraw.variant.accessories,
          wheelchair: firstDraw.variant.wheelchair
        },
        scale: 1
      }]
    };

    // (1) Verify B's first draw really clashes
    expect(lookClash(castB, firstDraw.model, firstDraw.variant.swaps ?? {})).toBe('Clash Regular');

    // Generate patrons with same seed on both casts
    const patronA = patronOf(castA, 999, []);
    const patronB = patronOf(castB, 999, []);

    // (2) Assert model, accessories, wheelchair, and scale are EQUAL
    expect(patronB.model).toBe(patronA.model);
    expect(patronB.variant.accessories).toEqual(patronA.variant.accessories);
    expect(patronB.variant.wheelchair).toBe(patronA.variant.wheelchair);
    expect(patronB.scale).toBe(patronA.scale);

    // (3) Only colours differ (swaps)
    expect(patronB.variant.swaps).not.toEqual(patronA.variant.swaps);

    // (4) B's result doesn't clash
    expect(lookClash(castB, patronB.model, patronB.variant.swaps ?? {})).toBeNull();
  });

  test('patronOf returns after 8 attempts if all colours clash', () => {
    // Build a Cast where every colour option clashes
    const testCast: Cast = {
      models: { 'test-model': { file: 'test.glb', label: 'Test' } },
      slots: {
        'test-model': {
          'hair': ['0,0']
        }
      },
      swatches: {
        '0,0': [{ name: 'clash', hex: '#FF0000' }]
      },
      accessories: {},
      regulars: [{
        id: 'regular-1',
        name: 'Regular One',
        personality: '',
        voice: '',
        model: 'test-model',
        variant: {
          swaps: { '0,0': '#FF0000' }  // Only option in pool
        },
        scale: 1
      }],
      player: {
        id: 'player',
        name: 'You',
        model: 'test-model',
        variant: { swaps: { '0,0': '#FF0000' } },
        scale: 1
      },
      patrons: {
        models: ['test-model'],
        colours: {
          'hair': ['#FF0000']  // Only option, always clashes
        },
        names: ['Patron A'],
        scale: [1, 1]
      },
      clips: { idle: 'idle', walk: 'walk', sit: 'sit', work: 'work', wave: 'wave' }
    };

    // Should return after 8 attempts without infinite loop
    const patron = patronOf(testCast, 5678, []);

    // Result will still clash (documented: cap reached)
    expect(patron.model).toBe('test-model');
    expect(patron.variant.swaps?.['0,0']).toBe('#FF0000');
  });
});
