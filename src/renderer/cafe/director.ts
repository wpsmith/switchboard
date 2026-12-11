// The director (spec 5.7): plays moves() on the rigs. Each move walks its `via` waypoints, then `to`, through findPath;
// a thank-you beats first, with the thanks mark over its head; an exit is removed once it's out of the door. Moves for
// different rigs play at once (a guest swap); a new move for a rig interrupts its last, which then never lands. While
// the Café isn't shown, or with reduced motion, nothing walks: each lands where it's going at once (with a fade).
import type { Move } from './moves';
import type { Grid } from './nav';
import { findPath } from './path';
import type { CafeScene } from './scene';
import type { Cell, Rig, Spots } from './theme';

/** canvas.cafeMoves keeps this many, the latest. */
const LOG = 100;

export interface Director {
  play(ms: Move[]): void;
}

export function createDirector(o: {
  scene: CafeScene;
  grid: Grid;
  spots: Spots;
  rigs: Map<string, Rig>;
  onClosesTalk(): void;
  /**
   * Poses `id` at its spot once its walk ends: animated, or at once with a jump (hidden, reduced motion, place, fade).
   * False when it has no spot any more (it left the 25): the director removes it.
   */
  land(id: string, animate: boolean): boolean;
  /** The thanks mark over `id`'s head, on for its beat. */
  thanks(id: string, on: boolean): void;
}): Director {
  const { scene, grid, rigs } = o;
  /** Each rig's latest move: an older one that resolves (interrupted) does nothing more. */
  const latest = new Map<string, number>();
  let n = 0;

  /** The path from `from` through each waypoint to `to`. */
  const route = (from: Cell, via: Cell[], to: Cell): Cell[] => {
    const path: Cell[] = [];
    let at = from;
    for (const c of [...via, to]) {
      const leg = findPath(grid, at, c);
      path.push(...leg);
      at = leg.at(-1) ?? at;
    }
    return path;
  };
  const remove = (id: string, rig: Rig) => {
    if (rigs.get(id) !== rig) return; // rebuilt meanwhile (gone, then back)
    rigs.delete(id);
    scene.removeRig(id);
  };

  async function run(m: Move, rig: Rig, live: () => boolean): Promise<void> {
    if (m.kind === 'thank') {
      await rig.beat('thank', { animate: true });
      if (!live()) return;
      o.thanks(m.id, false);
    }
    if (m.kind === 'enter') void rig.walk([m.via[0] ?? m.to], { animate: false }); // appears at the door
    await rig.walk(route(rig.cell, m.via, m.to), { animate: true });
    if (!live()) return;
    if (m.kind === 'exit' || !o.land(m.id, true)) remove(m.id, rig);
  }

  return {
    play(ms) {
      const shown = document.visibilityState === 'visible', animate = shown && !scene.host.reduced();
      for (const m of ms) {
        const rig = rigs.get(m.id);
        if (!rig) continue; // still loading: its load places it
        if (m.closesTalk) o.onClosesTalk();
        const moving = animate && m.kind !== 'place' && m.kind !== 'fade';
        if (shown) {
          const log = scene.canvas.cafeMoves;
          log.push({ id: m.id, kind: m.kind });
          if (log.length > LOG) log.splice(0, log.length - LOG);
          // an animatable move played at once: reduced motion (A7) — `animate` is false here only because host.reduced()
          if (!moving && m.kind !== 'place' && m.kind !== 'fade') scene.canvas.cafeJumps++;
        }
        const k = ++n;
        latest.set(m.id, k);
        o.thanks(m.id, moving && m.kind === 'thank');
        if (!moving) {
          // ponytail: a rig has no fade to nothing, so one leaving the 25 (or out of the door, hidden) goes at once
          if (m.kind === 'exit' || !o.land(m.id, false)) remove(m.id, rig);
          continue;
        }
        void scene.load(run(m, rig, () => latest.get(m.id) === k && rigs.get(m.id) === rig));
      }
    }
  };
}
