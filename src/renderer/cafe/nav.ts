import type { Cell, Dir, Nav, Placement, Rot } from './theme';

export interface Grid {
  cols: number;
  rows: number;
  blocked: Uint8Array;
}

export function idx(g: Grid, c: Cell): number {
  return c.z * g.cols + c.x;
}

export const NEIGHBOURS = [
  ['north', 0, -1],
  ['east', 1, 0],
  ['south', 0, 1],
  ['west', -1, 0],
] as const satisfies readonly [Dir, number, number][];

export function step(c: Cell, d: Dir): Cell {
  const [, dx, dz] = NEIGHBOURS.find(([dir]) => dir === d)!;
  return { x: c.x + dx, z: c.z + dz };
}

function rotateOffset(dx: number, dz: number, rot: Rot): [number, number] {
  if (rot === 0) return [dx, dz];
  if (rot === 90) return [dz, -dx];
  if (rot === 180) return [-dx, -dz];
  return [-dz, dx];
}

export function footprintCells(p: Placement): Cell[] {
  const footprint = p.footprint ?? [[0, 0]];
  return footprint.map(([dx, dz]) => {
    const [rx, rz] = rotateOffset(dx, dz, p.rot);
    return { x: p.cell.x + rx, z: p.cell.z + rz };
  });
}

export function navGrid(nav: Nav, place: Placement[]): Grid {
  const blocked = new Uint8Array(nav.blocked);
  for (const p of place) {
    const cells = footprintCells(p);
    for (const c of cells) {
      if (c.x >= 0 && c.x < nav.cols && c.z >= 0 && c.z < nav.rows) {
        blocked[c.z * nav.cols + c.x] = 1;
      }
    }
  }
  return { cols: nav.cols, rows: nav.rows, blocked };
}

export function isFree(g: Grid, c: Cell): boolean {
  if (c.x < 0 || c.x >= g.cols || c.z < 0 || c.z >= g.rows) return false;
  return g.blocked[c.z * g.cols + c.x] === 0;
}

export function cellCentre(nav: Nav, c: Cell): { x: number; z: number } {
  return {
    x: nav.origin.x + (c.x + 0.5) * nav.cell,
    z: nav.origin.z + (c.z + 0.5) * nav.cell,
  };
}

export function cellAt(nav: Nav, x: number, z: number): Cell {
  return {
    x: Math.floor((x - nav.origin.x) / nav.cell),
    z: Math.floor((z - nav.origin.z) / nav.cell),
  };
}
