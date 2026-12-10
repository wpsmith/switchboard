// The director (plan Task T3.7, spec 5.7): the order it plays moves in, with fake rigs and a fake scene.
// No Testcontainers: pure sequencing. happy-dom for document.visibilityState.
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createDirector } from '../../../src/renderer/cafe/director';
import type { Move } from '../../../src/renderer/cafe/moves';
import type { Grid } from '../../../src/renderer/cafe/nav';
import type { CafeScene } from '../../../src/renderer/cafe/scene';
import type { Cell, Rig, Spots } from '../../../src/renderer/cafe/theme';

const GRID: Grid = { cols: 24, rows: 16, blocked: new Uint8Array(24 * 16) };
const SPOTS = { door: { inside: { x: 19, z: 4 }, outside: { x: 22, z: 1 } } } as Spots;

/** A rig whose walk and beat wait until the test ends them; each call is logged. */
function fakeRig(log: string[], name: string, at: Cell = { x: 2, z: 2 }) {
  let cell = at, walkEnd: (() => void) | null = null, beatEnd: (() => void) | null = null;
  const rig = {
    get cell() { return cell; },
    box: { x: 0, y: 0, w: 0, h: 0 }, head: { x: 0, y: 0 },
    pose: vi.fn(), talking: vi.fn(), faded: vi.fn(), awake: () => false, update: vi.fn(), finish: vi.fn(), destroy: vi.fn(),
    walk(path: Cell[], o: { animate: boolean }) {
      log.push(`${name} walk ${path.map((c) => `${c.x},${c.z}`).join(' ')}${o.animate ? '' : ' (jump)'}`);
      walkEnd?.(); // a new walk ends the earlier one where it stopped (T3.4)
      walkEnd = null;
      if (path.length) cell = path.at(-1)!;
      if (!path.length || !o.animate) return Promise.resolve();
      return new Promise<void>((res) => (walkEnd = res));
    },
    beat(_b: 'thank', o: { animate: boolean }) {
      log.push(`${name} beat`);
      if (!o.animate) return Promise.resolve();
      return new Promise<void>((res) => (beatEnd = res));
    },
    endWalk: () => walkEnd?.(),
    endBeat: () => beatEnd?.()
  };
  return rig;
}
type FakeRig = ReturnType<typeof fakeRig>;

const flush = () => new Promise((r) => setTimeout(r, 0));

let log: string[], rigs: Map<string, Rig>, scene: CafeScene, reduced: boolean, closes: number, loads: number, left: Set<string>;
function director() {
  return createDirector({
    scene, grid: GRID, spots: SPOTS, rigs,
    onClosesTalk: () => closes++,
    land: (id, animate) => {
      if (left.has(id)) return false;
      log.push(`${id} land${animate ? '' : ' (jump)'}`);
      return true;
    },
    thanks: (id, on) => log.push(`${id} thanks ${on ? 'on' : 'off'}`)
  });
}
const add = (id: string, at?: Cell) => {
  const r = fakeRig(log, id, at);
  rigs.set(id, r as unknown as Rig);
  return r;
};
const move = (id: string, kind: Move['kind'], to: Cell, via: Cell[] = [], extra: Partial<Move> = {}): Move => ({ id, kind, via, to, ...extra });
const setHidden = (h: boolean) => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });

beforeEach(() => {
  log = [];
  rigs = new Map();
  reduced = false;
  closes = 0;
  loads = 0;
  left = new Set();
  setHidden(false);
  scene = {
    canvas: { cafeMoves: [] },
    host: { reduced: () => reduced },
    removeRig: (id: string) => {
      log.push(`${id} removed`);
      rigs.delete(id);
    },
    load: <T>(p: Promise<T>) => {
      loads++;
      return p.finally(() => loads--);
    }
  } as unknown as CafeScene;
});
afterEach(() => setHidden(false));

describe('createDirector', () => {
  test('a walk follows findPath from its cell to `to`, then lands animated, and is logged', async () => {
    const a = add('a', { x: 2, z: 2 });
    director().play([move('a', 'walk', { x: 4, z: 2 })]);
    expect(log).toEqual(['a thanks off', 'a walk 3,2 4,2']);
    expect(scene.canvas.cafeMoves).toEqual([{ id: 'a', kind: 'walk' }]);
    a.endWalk();
    await flush();
    expect(log.at(-1)).toBe('a land');
  });

  test('the path passes through each `via` waypoint in order', () => {
    add('a', { x: 17, z: 4 });
    director().play([move('a', 'exit', SPOTS.door.outside, [SPOTS.door.inside, SPOTS.door.outside])]);
    const path = log[1]!.replace('a walk ', '').split(' ');
    expect(path.indexOf('19,4')).toBeGreaterThan(-1); // through the door's inside
    expect(path.indexOf('19,4')).toBeLessThan(path.indexOf('22,1'));
    expect(path.at(-1)).toBe('22,1');
  });

  test('thank: the thanks mark goes on, the beat plays, the mark goes off, and only then the walk', async () => {
    const a = add('a');
    director().play([move('a', 'thank', { x: 4, z: 2 })]);
    expect(log).toEqual(['a thanks on', 'a beat']); // the mark is up while the beat plays
    await flush();
    expect(log).toEqual(['a thanks on', 'a beat']); // still waiting on the beat: no walk yet
    a.endBeat();
    await flush();
    expect(log).toEqual(['a thanks on', 'a beat', 'a thanks off', 'a walk 3,2 4,2']);
    a.endWalk();
    await flush();
    expect(log.at(-1)).toBe('a land');
  });

  test('a new move for a walking rig interrupts it: the earlier walk never lands', async () => {
    const a = add('a');
    const d = director();
    d.play([move('a', 'walk', { x: 6, z: 2 })]);
    d.play([move('a', 'walk', { x: 6, z: 4 })]);
    await flush();
    expect(log.filter((l) => l.endsWith('land'))).toEqual([]); // the first resolved, as stale
    a.endWalk();
    await flush();
    expect(log.filter((l) => l.endsWith('land'))).toEqual(['a land']);
    expect(scene.canvas.cafeMoves).toEqual([{ id: 'a', kind: 'walk' }, { id: 'a', kind: 'walk' }]);
  });

  test('a guest swap plays at the same time: both walks start before either ends', () => {
    add('old', { x: 6, z: 13 });
    add('new', { x: 5, z: 12 });
    director().play([move('old', 'walk', { x: 5, z: 11 }), move('new', 'walk', { x: 6, z: 13 })]);
    expect(log.filter((l) => l.includes(' walk ')).map((l) => l.split(' ')[0])).toEqual(['old', 'new']);
  });

  test('an exit walks out, then removes the rig, never landing it', async () => {
    const a = add('a', { x: 19, z: 5 });
    director().play([move('a', 'exit', SPOTS.door.outside, [SPOTS.door.inside, SPOTS.door.outside])]);
    expect(rigs.has('a')).toBe(true); // still walking out
    a.endWalk();
    await flush();
    expect(log.at(-1)).toBe('a removed');
    expect(rigs.has('a')).toBe(false);
    expect(log.some((l) => l.endsWith('land'))).toBe(false);
  });

  test('an exit whose rig was replaced (gone, then back) leaves the new rig alone', async () => {
    const a = add('a', { x: 19, z: 5 });
    director().play([move('a', 'exit', SPOTS.door.outside, [SPOTS.door.inside, SPOTS.door.outside])]);
    add('a'); // rebuilt
    a.endWalk();
    await flush();
    expect(log).not.toContain('a removed');
    expect(rigs.has('a')).toBe(true);
  });

  test('a fade for a character that left the 25 (nowhere to land) removes its rig, and is logged', () => {
    add('a');
    left.add('a');
    director().play([move('a', 'fade', { x: 2, z: 2 })]);
    expect(log).toEqual(['a thanks off', 'a removed']);
    expect(scene.canvas.cafeMoves).toEqual([{ id: 'a', kind: 'fade' }]);
  });

  test('closesTalk calls onClosesTalk once; other moves don’t', () => {
    add('a');
    add('b');
    director().play([move('a', 'exit', SPOTS.door.outside, [], { closesTalk: true }), move('b', 'walk', { x: 3, z: 3 })]);
    expect(closes).toBe(1);
  });

  test('enter: appears at the door at once, then walks in through it', () => {
    add('a', { x: 0, z: 0 });
    director().play([move('a', 'enter', { x: 15, z: 9 }, [SPOTS.door.outside, SPOTS.door.inside])]);
    expect(log[1]).toBe('a walk 22,1 (jump)');
    const path = log[2]!.replace('a walk ', '').split(' ');
    expect(path[0]).not.toBe('22,1'); // it starts from the door's outside
    expect(path).toContain('19,4');
    expect(path.at(-1)).toBe('15,9');
  });

  test('hidden: nothing plays or is logged; each lands at once, an exit is removed at once', () => {
    setHidden(true);
    add('a');
    add('b');
    director().play([move('a', 'thank', { x: 4, z: 2 }), move('b', 'exit', SPOTS.door.outside, [SPOTS.door.inside, SPOTS.door.outside])]);
    expect(log).toEqual(['a thanks off', 'a land (jump)', 'b thanks off', 'b removed']);
    expect(scene.canvas.cafeMoves).toEqual([]);
  });

  test('reduced motion: no beat and no walk; it lands with a fade (animate: false)', () => {
    reduced = true;
    add('a');
    director().play([move('a', 'thank', { x: 4, z: 2 })]);
    expect(log).toEqual(['a thanks off', 'a land (jump)']);
    expect(scene.canvas.cafeMoves).toEqual([{ id: 'a', kind: 'thank' }]);
  });

  test('a move for a rig not built yet is skipped (its load places it)', () => {
    director().play([move('a', 'walk', { x: 4, z: 2 })]);
    expect(log).toEqual([]);
    expect(scene.canvas.cafeMoves).toEqual([]);
  });

  test('the chain runs through scene.load, so the scene isn’t settled between the beat and the walk', async () => {
    const a = add('a');
    director().play([move('a', 'thank', { x: 4, z: 2 })]);
    expect(loads).toBe(1);
    a.endBeat();
    await flush();
    expect(loads).toBe(1); // walking now
    a.endWalk();
    await flush();
    expect(loads).toBe(0);
  });

  test('cafeMoves keeps the last 100', () => {
    add('a');
    const d = director();
    for (let i = 0; i < 150; i++) d.play([move('a', 'place', { x: 2, z: 2 })]);
    expect(scene.canvas.cafeMoves.length).toBe(100);
  });
});
