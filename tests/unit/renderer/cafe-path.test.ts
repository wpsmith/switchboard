// No Testcontainers: pure functions. Grids are built in the test.
import { describe, test, expect } from 'vitest';
import { footprintCells, navGrid, idx, type Grid } from '../../../src/renderer/cafe/nav';
import { findPath, nearestReachable, besideCell } from '../../../src/renderer/cafe/path';
import { fnv1a32, mulberry32 } from '../../../src/renderer/cafe/seed';
import type { Nav, Placement } from '../../../src/renderer/cafe/theme';

function grid(rows: string[]): Grid {
  const cols = rows[0].length;
  const blocked = new Uint8Array(cols * rows.length);
  for (let z = 0; z < rows.length; z++) {
    for (let x = 0; x < cols; x++) {
      blocked[z * cols + x] = rows[z][x] === '#' ? 1 : 0;
    }
  }
  return { cols, rows: rows.length, blocked };
}

function time(fn: () => unknown): number {
  const start = performance.now();
  fn();
  return performance.now() - start;
}

function mockHash(s: string): number {
  let h = 2166136261;
  for (const ch of s) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mockRng(seed: number, count: number): number[] {
  let a = seed;
  const rng = () => {
    a = (a + 0x6D2B79F5) | 0;
    const t = Math.imul(a ^ (a >>> 15), 1 | a);
    const t2 = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t2 ^ (t2 >>> 14)) >>> 0) / 4294967296;
  };
  return Array.from({ length: count }, rng);
}

describe('cafe path', () => {
  test('a footprint is rotated by rot like three.js rotation.y, then offset by cell', () => {
    const p: Placement = { model: 'sofa', cell: { x: 5, z: 5 }, rot: 90, footprint: [[0, 0], [1, 0]] };
    expect(footprintCells(p)).toEqual([{ x: 5, z: 5 }, { x: 5, z: 4 }]);
    expect(footprintCells({ ...p, rot: 180 })).toEqual([{ x: 5, z: 5 }, { x: 4, z: 5 }]);
    expect(footprintCells({ ...p, rot: 270 })).toEqual([{ x: 5, z: 5 }, { x: 5, z: 6 }]);
    expect(footprintCells({ ...p, footprint: [] })).toEqual([]);
    expect(footprintCells({ model: 'lamp', cell: { x: 2, z: 3 }, rot: 0 })).toEqual([{ x: 2, z: 3 }]);
  });

  test('navGrid adds the footprints to nav.blocked', () => {
    const nav: Nav = { cols: 4, rows: 3, cell: 0.5, origin: { x: 0, z: 0 }, blocked: [0,0,0,0, 0,0,0,0, 1,0,0,0] };
    const g = navGrid(nav, [{ model: 't', cell: { x: 2, z: 1 }, rot: 0 }]);
    expect([...g.blocked]).toEqual([0,0,0,0, 0,0,1,0, 1,0,0,0]);
  });

  test('a shortest path goes round the furniture, and is stable', () => {
    const g = grid(['.....', '.###.', '.....']);
    expect(findPath(g, { x: 0, z: 1 }, { x: 4, z: 1 })).toEqual([{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 2, z: 0 }, { x: 3, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 1 }]);
    expect(findPath(g, { x: 0, z: 0 }, { x: 0, z: 0 })).toEqual([]);
  });

  test('a blocked target gives the nearest reachable cell, ties to the lower row then column', () => {
    const g = grid(['.#.', '###', '...']);
    expect(nearestReachable(g, { x: 0, z: 0 }, { x: 1, z: 1 })).toEqual({ x: 0, z: 0 });
    expect(findPath(g, { x: 0, z: 2 }, { x: 1, z: 1 }).at(-1)).toEqual({ x: 1, z: 2 });
  });

  test('beside a character: the nearest free untaken neighbour, by path', () => {
    const g = grid(['.....', '.....']);
    expect(besideCell(g, { x: 2, z: 0 }, { x: 0, z: 1 }, new Set([idx(g, { x: 1, z: 0 })]))).toEqual({ x: 2, z: 1 }); // 2 steps; east (3,0) is 4
    expect(besideCell(g, { x: 2, z: 0 }, { x: 0, z: 0 }, new Set([idx(g, { x: 1, z: 0 })]))).toEqual({ x: 3, z: 0 }); // a 3-step tie with (2,1): NEIGHBOURS order
  });

  test('a 64 × 64 grid: best of 20 runs under 5 ms (a smoke-guard against an algorithmic regression, not a wall-clock budget)', () => {
    // Wall-clock on a shared/variable machine is noisy — best-of-20 is ~1 ms quiet but drifts past 1 ms under load.
    // 5 ms keeps ~4× headroom over the observed best while still catching a real blowup (a quadratic regression on
    // 4096 cells is hundreds of ms). The real in-context pathfinding budget is the perf suite's P3 (25 walking, p95 ≤ 6 ms).
    const g = grid(Array.from({ length: 64 }, (_, z) => (z % 4 === 2 ? '#'.repeat(63) + '.' : '.'.repeat(64))));
    expect(Math.min(...Array.from({ length: 20 }, () => time(() => findPath(g, { x: 0, z: 0 }, { x: 0, z: 63 }))))).toBeLessThan(5);
  });

  test('fnv1a32 and mulberry32 match the mockup', () => {
    expect(fnv1a32('')).toBe(2166136261);
    expect(fnv1a32('api-7a')).toBe(mockHash('api-7a'));
    expect(Array.from({ length: 3 }, mulberry32(1))).toEqual(mockRng(1, 3));
  });
});
