import type { Cell } from './theme';
import type { Grid } from './nav';
import { NEIGHBOURS, idx, isFree } from './nav';

export function findPath(g: Grid, from: Cell, to: Cell): Cell[] {
  if (from.x === to.x && from.z === to.z) return [];
  const target = isFree(g, to) ? to : nearestReachable(g, from, to);
  if (target.x === from.x && target.z === from.z) return [];

  const N = g.cols * g.rows;
  const visited = new Uint8Array(N);
  const parent = new Int32Array(N).fill(-1);
  const queue: Cell[] = [from];
  let head = 0;
  const startIdx = idx(g, from);
  const targetIdx = idx(g, target);
  visited[startIdx] = 1;

  while (head < queue.length) {
    const cur = queue[head++];
    const curIdx = idx(g, cur);
    if (curIdx === targetIdx) break;

    for (const [, dx, dz] of NEIGHBOURS) {
      const next: Cell = { x: cur.x + dx, z: cur.z + dz };
      if (!isFree(g, next)) continue;
      const nextIdx = idx(g, next);
      if (visited[nextIdx]) continue;
      visited[nextIdx] = 1;
      parent[nextIdx] = curIdx;
      queue.push(next);
    }
  }

  const path: Cell[] = [];
  let curIdx = targetIdx;
  while (curIdx !== startIdx && parent[curIdx] >= 0) {
    const x = curIdx % g.cols;
    const z = (curIdx - x) / g.cols;
    path.push({ x, z });
    curIdx = parent[curIdx];
  }
  path.reverse();
  return path;
}

export function nearestReachable(g: Grid, from: Cell, to: Cell): Cell {
  const reachable = reachableFrom(g, from);
  let best = from;
  let bestDist = manhattan(from, to);

  for (let z = 0; z < g.rows; z++) {
    for (let x = 0; x < g.cols; x++) {
      const c: Cell = { x, z };
      if (!reachable.has(idx(g, c))) continue;
      const dist = manhattan(c, to);
      if (dist < bestDist || (dist === bestDist && (z < best.z || (z === best.z && x < best.x)))) {
        best = c;
        bestDist = dist;
      }
    }
  }
  return best;
}

export function reachableFrom(g: Grid, from: Cell): Set<number> {
  const N = g.cols * g.rows;
  const visited = new Uint8Array(N);
  const result = new Set<number>();
  const queue: Cell[] = [from];
  let head = 0;
  const startIdx = idx(g, from);
  visited[startIdx] = 1;
  result.add(startIdx);

  while (head < queue.length) {
    const cur = queue[head++];
    for (const [, dx, dz] of NEIGHBOURS) {
      const next: Cell = { x: cur.x + dx, z: cur.z + dz };
      if (!isFree(g, next)) continue;
      const nextIdx = idx(g, next);
      if (visited[nextIdx]) continue;
      visited[nextIdx] = 1;
      result.add(nextIdx);
      queue.push(next);
    }
  }
  return result;
}

export function besideCell(g: Grid, target: Cell, from: Cell, taken: ReadonlySet<number>): Cell | null {
  let best: Cell | null = null;
  let bestDist = Infinity;

  for (const [, dx, dz] of NEIGHBOURS) {
    const neighbor: Cell = { x: target.x + dx, z: target.z + dz };
    if (!isFree(g, neighbor)) continue;
    const neighborIdx = idx(g, neighbor);
    if (taken.has(neighborIdx)) continue;

    const path = findPath(g, from, neighbor);
    const dist = path.length;
    if (best === null || dist < bestDist) {
      best = neighbor;
      bestDist = dist;
    }
  }
  return best;
}

function manhattan(a: Cell, b: Cell): number {
  return Math.abs(a.x - b.x) + Math.abs(a.z - b.z);
}
