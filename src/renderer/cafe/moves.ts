// Pure: transitions from one model to the next (spec §5.7).
import type { Cell, Spots } from './theme';
import type { CafeModel, Character, CharState } from './model';

export type MoveKind = 'place' | 'walk' | 'enter' | 'exit' | 'thank' | 'fade';

export interface Move {
  id: string;
  kind: MoveKind;
  via: Cell[];
  to: Cell;
  closesTalk?: boolean;
}

export interface MoveCtx {
  shownBoth: boolean;
  importing: boolean;
  spots: Spots;
  talkingTo: string | null;
  prevOnline(id: string): boolean;
  closed: ReadonlySet<string>;
}

function cellEq(a: Cell, b: Cell): boolean {
  return a.x === b.x && a.z === b.z;
}

function findChar(chars: Character[], id: string): Character | undefined {
  return chars.find(c => c.id === id);
}

export function moves(prev: CafeModel | null, next: CafeModel, ctx: MoveCtx): Move[] {
  const result: Move[] = [];

  // Build maps including _allStates for complete state tracking (gone/away)
  const prevStates = new Map<string, CharState>();
  const nextStates = new Map<string, CharState>();

  if (prev?._allStates) {
    for (const s of prev._allStates) {
      prevStates.set(s.id, s.state);
    }
  }
  if (next._allStates) {
    for (const s of next._allStates) {
      nextStates.set(s.id, s.state);
    }
  }

  // Track characters in prev and next
  const prevChars = new Map(prev?.characters.map(c => [c.id, c]) || []);
  const nextChars = new Map(next.characters.map(c => [c.id, c]));

  // Find all character IDs (from both characters and _allStates)
  const allIds = new Set([...prevStates.keys(), ...nextStates.keys()]);

  // First pass: count ALL new sessions for burst guard (from _allStates, not just on-screen)
  let totalNewSessions = 0;
  for (const id of allIds) {
    const prevState = prevStates.get(id);
    const nextState = nextStates.get(id);

    // Brand new session (not from gone or away)
    if (!prevState && nextState && nextState !== 'gone') {
      const canEnter =
        prev !== null &&
        ctx.shownBoth &&
        ctx.prevOnline(id) &&
        !ctx.importing;

      if (canEnter) {
        totalNewSessions++;
      }
    }
  }

  const burstGuard = totalNewSessions > 5;

  for (const id of allIds) {
    const prevState = prevStates.get(id);
    const nextState = nextStates.get(id);
    const p = prevChars.get(id);
    const n = nextChars.get(id);

    // Character went from present to gone/away (disappeared from screen)
    if (p && !n) {
      // Check if it's truly gone (trashed) or just moved to away
      if (nextState === 'gone') {
        const askClosed = p.ask && ctx.closed.has(p.ask.id);
        // If gone and ask closed in same diff, it's exit (no thank)
        const kind: MoveKind = askClosed ? 'exit' : 'walk';
        const closesTalk = kind === 'exit' && ctx.talkingTo === id;

        result.push({
          id,
          kind,
          via: [ctx.spots.door.inside, ctx.spots.door.outside],
          to: ctx.spots.door.outside,
          ...(closesTalk && { closesTalk: true })
        });
      } else if (nextState === 'away') {
        // Moved out of the 25: fade
        result.push({
          id,
          kind: 'fade',
          via: [],
          to: p.cell
        });
      }
      continue;
    }

    // Character appeared on screen (from nowhere, gone, or away)
    if (!p && n) {
      // Check if coming from gone or away
      if (prevState === 'gone') {
        // gone → back: enter
        result.push({
          id,
          kind: 'enter',
          via: [ctx.spots.door.outside, ctx.spots.door.inside],
          to: n.cell
        });
      } else if (prevState === 'away' || prevState) {
        // Moved into the 25 from away, or was present but not on screen: fade
        // prevState exists means it was in _allStates (exists in model) but not in characters (past 25)
        result.push({
          id,
          kind: 'fade',
          via: [],
          to: n.cell
        });
      } else {
        // Brand new character: check walk-in conditions
        const canEnter =
          prev !== null &&
          ctx.shownBoth &&
          ctx.prevOnline(id) &&
          !ctx.importing;

        if (canEnter && !burstGuard) {
          // Enter (walk-in conditions met and no burst guard)
          result.push({
            id,
            kind: 'enter',
            via: [ctx.spots.door.outside, ctx.spots.door.inside],
            to: n.cell
          });
        } else {
          // Place (walk-in conditions not met or burst guard active)
          result.push({
            id,
            kind: 'place',
            via: [],
            to: n.cell
          });
        }
      }
      continue;
    }

    // Character changed state or position (both on screen)
    if (p && n) {
      const stateChanged = p.state !== n.state;
      const cellChanged = !cellEq(p.cell, n.cell);
      const seatChanged = p.seat !== n.seat;
      const askClosed = p.ask && ctx.closed.has(p.ask.id);

      // Check if becoming gone (both on screen but next state is gone)
      if (nextState === 'gone') {
        // Gone and ask closed in same diff → exit
        const kind: MoveKind = askClosed ? 'exit' : 'walk';
        const closesTalk = kind === 'exit' && ctx.talkingTo === id;

        result.push({
          id,
          kind,
          via: [ctx.spots.door.inside, ctx.spots.door.outside],
          to: ctx.spots.door.outside,
          ...(closesTalk && { closesTalk: true })
        });
        continue;
      }

      // Ask closed from queued/atTable: thank then walk
      if (askClosed && (p.state === 'queued' || p.state === 'atTable')) {
        result.push({
          id,
          kind: 'thank',
          via: [],
          to: n.cell
        });
        continue;
      }

      // outside ↔ away: fade (but both should be detected by p/!n or !p/n cases above)
      if ((p.state === 'outside' && n.state === 'away') ||
          (p.state === 'away' && n.state === 'outside')) {
        result.push({
          id,
          kind: 'fade',
          via: [],
          to: n.cell
        });
        continue;
      }

      // any → outside: walk via door
      if (n.state === 'outside' && p.state !== 'outside' && p.state !== 'away') {
        result.push({
          id,
          kind: 'walk',
          via: [ctx.spots.door.inside, ctx.spots.door.outside],
          to: n.cell
        });
        continue;
      }

      // outside → anything (not away): walk back
      if (p.state === 'outside' && n.state !== 'outside' && n.state !== 'away') {
        result.push({
          id,
          kind: 'walk',
          via: [ctx.spots.door.outside, ctx.spots.door.inside],
          to: n.cell
        });
        continue;
      }

      // State or position changed: walk
      if (stateChanged || cellChanged || seatChanged) {
        result.push({
          id,
          kind: 'walk',
          via: [],
          to: n.cell
        });
        continue;
      }
    }
  }

  return result;
}

export function talkEndMove(spots: Spots, player: Cell): Move | null {
  const target = spots.myTable.player;
  if (cellEq(player, target)) {
    return null;
  }
  return {
    id: 'player',
    kind: 'walk',
    via: [],
    to: target
  };
}
