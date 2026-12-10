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

  // First pass: collect candidate enter moves for burst guard
  const candidateEnters: Array<{ id: string; to: Cell }> = [];

  for (const id of allIds) {
    const prevState = prevStates.get(id);
    const nextState = nextStates.get(id);
    const n = nextChars.get(id);

    // Brand new session or gone → back
    if (!prevState || prevState === 'gone') {
      if (n && nextState && nextState !== 'gone') {
        const canEnter =
          prev !== null &&
          ctx.shownBoth &&
          ctx.prevOnline(id) &&
          !ctx.importing;

        if (canEnter) {
          candidateEnters.push({ id, to: n.cell });
        }
      }
    }
  }

  const burstGuard = candidateEnters.length > 5;

  for (const id of allIds) {
    const prevState = prevStates.get(id);
    const nextState = nextStates.get(id);
    const p = prevChars.get(id);
    const n = nextChars.get(id);

    // Character went from present to gone/away/off-screen (disappeared from screen)
    if (p && !n) {
      // C1/C2: any → gone or absent from _allStates = exit
      if (nextState === 'gone' || !nextState) {
        const closesTalk = ctx.talkingTo === id;
        result.push({
          id,
          kind: 'exit',
          via: [ctx.spots.door.inside, ctx.spots.door.outside],
          to: ctx.spots.door.outside,
          ...(closesTalk && { closesTalk: true })
        });
      } else {
        // C2: Moved out of the 25 or spot cap (away, or still working/resting/queued): fade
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
      // Check if this is a candidate enter (brand new or gone → back)
      const isEnter = candidateEnters.some(e => e.id === id);

      if (isEnter) {
        // I4/I5: Enter or place based on burst guard
        if (burstGuard) {
          result.push({
            id,
            kind: 'place',
            via: [],
            to: n.cell
          });
        } else {
          result.push({
            id,
            kind: 'enter',
            via: [ctx.spots.door.outside, ctx.spots.door.inside],
            to: n.cell
          });
        }
      } else if (!prevState || prevState === 'gone') {
        // Brand new or gone → back but walk-in conditions not met: place
        result.push({
          id,
          kind: 'place',
          via: [],
          to: n.cell
        });
      } else {
        // Moved into the 25 from away, or was present but not on screen: fade
        result.push({
          id,
          kind: 'fade',
          via: [],
          to: n.cell
        });
      }
      continue;
    }

    // Character changed state or position (both on screen)
    if (p && n) {
      const stateChanged = p.state !== n.state;
      const cellChanged = !cellEq(p.cell, n.cell);
      const seatChanged = p.seat !== n.seat;
      const askClosed = ctx.closed.has(id); // I3: session ids, not ask ids

      // Ask closed from queued/atTable: thank then walk
      if (askClosed && (p.state === 'queued' || p.state === 'atTable')) {
        // I6: thank → outside needs door waypoints
        const via = n.state === 'outside'
          ? [ctx.spots.door.inside, ctx.spots.door.outside]
          : [];

        result.push({
          id,
          kind: 'thank',
          via,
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
