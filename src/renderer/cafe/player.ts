// The player (spec 5.8-5.10, 5.15): drives the ME rig by keys and clicks, walks up to agents to talk, follows with the
// camera (cameraGoal), and remembers its place. It owns the ME rig's motion; cafe.ts hands it each snapshot's look only.
// Every motion source sleeps when still (P1): held-key walking is a scene.onFrame stepper that returns false when idle,
// a programmatic walk is an awaited chain of single-cell rig walks, and the camera eases through scene.setCamera.
import { cameraGoal, fitFrame, type Room } from './camera';
import { cameraAxes } from './keys';
import { besideCell, findPath, nearestReachable } from './path';
import { isFree, step as stepCell } from './nav';
import type { Grid } from './nav';
import { talkEndMove } from './moves';
import type { Place } from './cast';
import type { CafeScene } from './scene';
import type { CafeTheme, Cell, Dir, Rig } from './theme';

export interface Player {
  readonly cell: Cell;
  readonly face: Dir;
  /** Start walking in a screen-mapped grid direction; a held key keeps walking (5.8). */
  hold(d: Dir): void;
  /** Release one held direction; walking stops when none are held. */
  release(d: Dir): void;
  /** Drop every held key, so the player stops after the current cell (map blur, visibilitychange). */
  clear(): void;
  /** Click-to-walk: the player walks to `c` (or the nearest reachable cell) by the path-finder (5.8). */
  walkTo(c: Cell): Promise<void>;
  /** Walk to the free cell next to `target` (one short of it), facing it, then stop (5.10). */
  walkBeside(target: Cell, taken: ReadonlySet<number>): Promise<void>;
  /** Walk back to your table seat and sit (talkEndMove, 5.10). */
  home(): Promise<void>;
  /** On, the camera shows the whole café; off, it follows (5.15). Remembered with the place. */
  setWhole(on: boolean): void;
  /** Pan the camera to show `c` (a character out of the follow view gaining focus, 5.15). */
  focus(c: Cell): void;
  /** Remove the held-key stepper (when the ME rig is rebuilt for a new look, so the stale one doesn't linger). */
  dispose(): void;
}

/** The café's camera extent (ruling N1 / T3.3): the footprint, walls and the street strip (cafe-scene.js:26,:211),
 *  not the bare floor. ponytail: corner-café dims (w 9, d 6); read theme.room when themes carry their own. */
const ROOM: Room = { min: { x: -0.15, z: -1.7 }, max: { x: 9.1, z: 6.15 } };

/** The grid direction from `a` to `b` (the larger axis wins; ties prefer x). */
function dirTo(a: Cell, b: Cell): Dir {
  const dx = b.x - a.x, dz = b.z - a.z;
  if (Math.abs(dx) >= Math.abs(dz)) return dx >= 0 ? 'east' : 'west';
  return dz >= 0 ? 'south' : 'north';
}

export function createPlayer(o: {
  scene: CafeScene;
  grid: Grid;
  theme: CafeTheme;
  rig: Rig;
  place: Place;
  save(p: Place): void;
  busy(): boolean;
  /** Fired on each cell the player enters (and at first placement): cafe.ts writes data-player-cell and the .near tag. */
  step(cell: Cell, face: Dir): void;
}): Player {
  const { scene, grid, theme, rig } = o;
  const seat = theme.spots.myTable.player;
  let cell: Cell = { x: o.place.cell.x, z: o.place.cell.z };
  let face: Dir = o.place.face;
  let whole = o.place.whole;

  const held = new Set<Dir>();
  let holdDir: Dir | null = null;
  let pendingDir: Dir | null = null; // a tap that arrived mid-cell owes one step, even once its key is up
  let walking = false; // a held single-cell rig walk is in flight
  let walked = false; // a held walk has taken at least one cell, so stopping should settle and save
  let running = false; // a programmatic walk (walkTo/walkBeside/home) owns the rig
  let cooldown = 0;
  let seq = 0; // bumped by every programmatic walk; an older one that resolves does nothing more

  const world = (c: Cell) => scene.host.world(c);
  const reduced = () => scene.host.reduced();
  const shown = () => document.visibilityState === 'visible';
  const atSeat = () => cell.x === seat.x && cell.z === seat.z;
  const place = (): Place => ({ cell: { x: cell.x, z: cell.z }, face, whole });

  /** Eases (or jumps, with animate:false) the camera to follow `at` (clamped), or to the fixed whole view. */
  function aim(at: { x: number; z: number }, o: { animate?: boolean } = {}): void {
    const goal = cameraGoal(at, ROOM, theme.camera, scene.viewAspect(), whole);
    scene.setCamera(goal, { animate: o.animate ?? true, settle: whole ? 0.4 : 0.3 });
  }

  /** Enter one cell: turn to it, commit the cell, report it, move the ring and camera, and animate the rig there. */
  async function enter(next: Cell): Promise<void> {
    face = dirTo(cell, next);
    cell = next;
    o.step(cell, face);
    scene.setPlayer(world(cell));
    aim(world(cell));
    await rig.walk([next], { animate: shown() && !reduced() });
  }

  /** Settle the rig when a walk stops: sitting if back at the seat, else standing idle facing where it last walked. */
  function settle(): void {
    if (atSeat()) rig.pose('sit', seat.face, { animate: true, seat });
    else rig.pose('idle', face, { animate: true });
  }
  function sitHome(): void {
    cell = { x: seat.x, z: seat.z };
    face = seat.face;
    o.step(cell, face);
    scene.setPlayer(world(cell));
    aim(world(cell));
    rig.pose('sit', seat.face, { animate: true, seat });
    o.save(place());
  }
  /** A blocked step just turns (5.8); no smooth turn-in-place, so the rig snaps. ponytail: snap turn. */
  function turn(d: Dir): void {
    face = d;
    if (!atSeat()) rig.pose('idle', d, { animate: false }); // don't stand a seated player on a wall bump
    o.step(cell, face);
  }

  /** Walk a path cell by cell (so data-player-cell, the ring and the camera update per step); then `done`. */
  async function run(cells: Cell[], done: () => void): Promise<void> {
    holdDir = null; // a programmatic walk supersedes held walking
    const k = ++seq;
    running = true;
    try {
      for (const c of cells) {
        if (k !== seq || holdDir !== null) return; // a newer walk, or the user started walking (5.10)
        await enter(c);
      }
      if (k !== seq || holdDir !== null) return;
      done();
      o.save(place()); // the walk ended (5.1)
    } finally {
      if (k === seq) running = false;
    }
  }

  /** The direction to walk now: the held key, else a tap that's still owed a step. */
  const wantDir = (): Dir | null => holdDir ?? pendingDir;

  /** One cell in the wanted direction: a free cell is walked, a blocked one just turns (5.8). Returns whether it acted. */
  function tryStep(): boolean {
    const d = wantDir();
    if (d === null || walking || running || cooldown > 0 || o.busy()) return false;
    pendingDir = null;
    const next = stepCell(cell, d);
    if (!isFree(grid, next)) {
      turn(d);
      cooldown = 0.15; // a wall bump doesn't spin
      return true;
    }
    void stepHeld(next);
    return true;
  }

  // Held-key walking (P1): a stepper that advances one cell at a time while a key is held, and sleeps when it isn't.
  const offFrame = scene.onFrame((dt) => {
    if (cooldown > 0) cooldown = Math.max(0, cooldown - dt);
    tryStep();
    return wantDir() !== null || walking;
  });

  async function stepHeld(next: Cell): Promise<void> {
    walking = true;
    walked = true;
    await enter(next);
    walking = false; // always clear, so a press mid-cell can't leave it stuck
    if (wantDir() === null) stopHeld(); // nothing more owed: settle now that this cell is done
  }

  /** The held walk has stopped: settle the rig and save the place (a walk ends, 5.1). Not while a run owns the rig. */
  function stopHeld(): void {
    if (!walked || running) return;
    walked = false;
    settle();
    o.save(place());
  }

  // Place the ME rig where it's remembered, and frame it.
  o.step(cell, face);
  scene.setPlayer(world(cell));
  if (atSeat()) rig.pose('sit', seat.face, { animate: false, seat });
  else rig.pose('idle', face, { animate: false });
  aim(world(cell), { animate: false }); // jump to the entry view, so the scene settles at once (P1)

  return {
    get cell() {
      return cell;
    },
    get face() {
      return face;
    },
    hold(d) {
      held.add(d);
      holdDir = d; // a run() in flight sees holdDir set and aborts (cancels the walk home, 5.10)
      // move at once; if a cell is already in flight, owe this tap one step so a quick press-and-release still counts
      if (!tryStep()) pendingDir = d;
      scene.wake();
    },
    release(d) {
      held.delete(d);
      holdDir = [...held].at(-1) ?? null;
      if (wantDir() === null && !walking) stopHeld(); // stopped between cells: settle and save now
    },
    clear() {
      held.clear();
      holdDir = null;
      pendingDir = null;
      if (!walking) stopHeld();
    },
    walkTo(c) {
      const target = isFree(grid, c) ? c : nearestReachable(grid, cell, c);
      return run(findPath(grid, cell, target), settle);
    },
    walkBeside(target, taken) {
      const beside = besideCell(grid, target, cell, taken) ?? nearestReachable(grid, cell, target);
      return run(findPath(grid, cell, beside), () => {
        face = dirTo(cell, target);
        rig.pose('idle', face, { animate: true });
        o.step(cell, face);
      });
    },
    home() {
      const mv = talkEndMove(theme.spots, cell);
      if (!mv) {
        sitHome();
        return Promise.resolve();
      }
      return run(findPath(grid, cell, mv.to), sitHome);
    },
    setWhole(on) {
      whole = on;
      aim(world(cell));
      o.save(place());
    },
    focus(c) {
      // Only pan for a character OUT of the follow view (5.15); one already on screen (e.g. the line next to you) stays put.
      if (whole) return;
      const at = world(c), vt = scene.viewTarget(), fit = fitFrame(theme.camera.follow.frame, scene.viewAspect());
      const { right, forward } = cameraAxes(theme.camera.yaw);
      const du = (at.x - vt.x) * right.x + (at.z - vt.z) * right.z;
      const dv = (at.x - vt.x) * forward.x + (at.z - vt.z) * forward.z;
      if (Math.abs(du) <= fit.w / 2 && Math.abs(dv) <= fit.h / 2) return; // already in view
      aim(at);
    },
    dispose() {
      offFrame();
      holdDir = null;
      ++seq;
    }
  };
}
