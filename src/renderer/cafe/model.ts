// The state mapping (spec §5.1-5.6): pure, no DOM, window, IPC or three.js, like home/order.ts.
import type { Ask, Session, Snapshot } from '../../shared/types';
import type { Cell, Dir, Spots } from './theme';
import type { Grid } from './nav';
import { fnv1a32 } from './seed';
import { needsOrder, openNeeds, type SortOrder } from '../home/order';
import { isFree, step } from './nav';

export type CharState = 'atTable' | 'queued' | 'working' | 'resting' | 'outside' | 'away' | 'gone';

export interface Character {
  id: string;
  state: CharState;
  cell: Cell;
  face: Dir;
  anim: 'idle' | 'sit' | 'work';
  seat?: string;
  queueIndex?: number;
  ask?: Ask;
  more: number;
  blocked: boolean;
  offline: boolean;
  thinking: boolean;
  waitingOn?: { id: string; name: string; onScreen: boolean; more: number } | 'each-other';
}

export interface ModelInput {
  sessions: Session[];
  asks: Ask[];
  sortOrder: SortOrder;
  archivedShown: number;
  seated: string | null;
  visit: ReadonlyMap<string, string>;
  dependencies: ReadonlyMap<string, string>;
  prevSeats: ReadonlyMap<string, string>;
  online(s: Session): boolean;
  pending(s: Session): boolean;
  spots: Spots;
  grid: Grid;
}

export interface CafeModel {
  characters: Character[];
  line: Ask[];
  quests: Ask[];
  moreInLine: number;
  chip: { inside: Session[]; away: Session[] };
  notes: Ask[];
  counts: { working: number; resting: number; outside: number };
  seats: Map<string, string>;
  /** Every session's state, gone and away included (5.2): moves() reads it to tell leaving from fading. */
  states: Array<{ id: string; state: CharState }>;
}

const OPPOSITE: Record<Dir, Dir> = { north: 'south', south: 'north', east: 'west', west: 'east' };

export function dependencies(snap: Snapshot): Map<string, string> {
  const result = new Map<string, string>();
  const { sessions, asks } = snap;

  // Group children by parentId
  const childrenByParent = new Map<string, Session[]>();
  for (const session of sessions) {
    if (session.parentId) {
      const children = childrenByParent.get(session.parentId) || [];
      children.push(session);
      childrenByParent.set(session.parentId, children);
    }
  }

  // For each potential parent, check if it should wait on a child
  for (const [parentId, children] of childrenByParent) {
    const parent = sessions.find(s => s.id === parentId);
    if (!parent) continue;

    // Parent must be: not trashed/ended, idle, and have no open ask
    if (parent.trashedAt || parent.status === 'ended') continue;
    if (parent.status !== 'idle') continue;
    if (asks.some(a => a.sessionId === parentId && a.state === 'open')) continue;

    // Find open children (busy or with open ask, not trashed/ended)
    const openChildren = children.filter(child => {
      if (child.trashedAt || child.status === 'ended') return false;
      if (child.status === 'busy') return true;
      return asks.some(a => a.sessionId === child.id && a.state === 'open');
    });

    if (openChildren.length === 0) continue;

    // Pick the child with the newest lastActivity
    const newestChild = openChildren.reduce((newest, child) =>
      child.lastActivity > newest.lastActivity ? child : newest
    );

    result.set(parentId, newestChild.id);
  }

  return result;
}

export function cafeModel(i: ModelInput): CafeModel {
  const { sessions, asks, sortOrder, archivedShown, seated, visit, dependencies: deps, prevSeats, online, pending, spots, grid } = i;

  // T3.11: Count additional open children per parent (for waitingOn.more)
  const childCountByParent = new Map<string, number>();
  for (const [parentId, childId] of deps) {
    const parentSession = sessions.find(s => s.id === parentId);
    if (!parentSession) continue;

    // Count all children of this parent that are open (busy or have ask), not just the one blocked on
    const allChildren = sessions.filter(s => s.parentId === parentId && !s.trashedAt && s.status !== 'ended');
    const openChildren = allChildren.filter(child => {
      if (child.status === 'busy') return true;
      return asks.some(a => a.sessionId === child.id && a.state === 'open');
    });

    // more = total open children - 1 (the one we're waiting behind), but minimum 0
    childCountByParent.set(parentId, Math.max(0, openChildren.length - 1));
  }

  // Filter out trashed sessions for openNeeds
  const openAsks = openNeeds(asks, sessions);

  // Machine asks (no character, pin to noticeboard)
  const notes = asks.filter(a => a.state === 'open' && a.sessionId === null);

  // Build the line: one first ask per session, in needsOrder
  const firstAsksBySession = new Map<string, Ask>();
  const orderedOpen = needsOrder(openAsks, sortOrder);
  for (const a of orderedOpen) {
    if (a.sessionId && !firstAsksBySession.has(a.sessionId)) {
      firstAsksBySession.set(a.sessionId, a);
    }
  }

  // The line is first asks, with seated ask removed
  const lineAsks = Array.from(firstAsksBySession.values());
  const line = needsOrder(lineAsks.filter(a => a.id !== seated), sortOrder);

  // Quests: openNeeds minus visit receipts
  const quests = orderedOpen.filter(a => !visit.has(a.id));

  // Determine states
  interface SessionState {
    id: string;
    session: Session;
    state: CharState;
    ask?: Ask;
    area?: 'table' | 'couch' | 'counter';
  }

  const charStates: SessionState[] = [];

  for (const s of sessions) {
    // 1. Trashed → gone
    if (s.trashedAt != null) {
      charStates.push({ id: s.id, session: s, state: 'gone' });
      continue;
    }

    const firstAsk = firstAsksBySession.get(s.id);

    // 2. Has open ask and first ask is seated → atTable
    if (firstAsk && firstAsk.id === seated) {
      charStates.push({ id: s.id, session: s, state: 'atTable', ask: firstAsk });
      continue;
    }

    // 3. Has open ask → queued
    if (firstAsk) {
      charStates.push({ id: s.id, session: s, state: 'queued', ask: firstAsk });
      continue;
    }

    // 4. Ended → gone
    if (s.status === 'ended') {
      charStates.push({ id: s.id, session: s, state: 'gone' });
      continue;
    }

    // 5. Archived
    if (s.archivedAt != null) {
      // Will determine outside/away based on archivedShown later
      charStates.push({ id: s.id, session: s, state: 'outside' }); // temp
      continue;
    }

    // 6. Busy → working
    if (s.status === 'busy') {
      charStates.push({ id: s.id, session: s, state: 'working', area: 'table' });
      continue;
    }

    // 7. Idle → resting (I2: will use both couch and counter, assigned during seat selection)
    charStates.push({ id: s.id, session: s, state: 'resting' });
  }

  // Handle archived: sort by archivedAt desc, take top N (capped by outside cells), rest are away
  const archived = charStates.filter(c => c.state === 'outside')
    .sort((a, b) => (b.session.archivedAt ?? 0) - (a.session.archivedAt ?? 0));
  const outsideCount = Math.min(archivedShown, spots.outside.length);
  for (let i = 0; i < archived.length; i++) {
    if (i < outsideCount && archivedShown > 0) {
      archived[i]!.state = 'outside';
    } else {
      archived[i]!.state = 'away';
    }
  }

  // The 25 on screen (5.5): atTable, queued (line order), working/resting by lastActivity desc, outside by archivedAt desc
  const priority: SessionState[] = [];
  priority.push(...charStates.filter(c => c.state === 'atTable'));

  // Queued in line order (up to queue capacity - I4)
  const queued = charStates.filter(c => c.state === 'queued');
  const queuedInOrder = line
    .map(a => queued.find(c => c.ask?.id === a.id))
    .filter((c): c is SessionState => c !== undefined)
    .slice(0, spots.queue.length); // Only up to queue capacity
  priority.push(...queuedInOrder);

  // Track overflow queued (ruling a: count only in moreInLine, not chip.inside)
  const overflowQueuedIds = new Set(
    line.slice(spots.queue.length).map(a => queued.find(c => c.ask?.id === a.id)?.id).filter((id): id is string => id !== undefined)
  );

  // Working and resting by lastActivity desc
  const working = charStates.filter(c => c.state === 'working')
    .sort((a, b) => b.session.lastActivity - a.session.lastActivity);
  const resting = charStates.filter(c => c.state === 'resting')
    .sort((a, b) => b.session.lastActivity - a.session.lastActivity);
  priority.push(...working, ...resting);

  // Outside by archivedAt desc
  const outsideChars = charStates.filter(c => c.state === 'outside')
    .sort((a, b) => (b.session.archivedAt ?? 0) - (a.session.archivedAt ?? 0));
  priority.push(...outsideChars);

  const onScreen = priority.slice(0, 25);
  const onScreenIds = new Set(onScreen.map(c => c.id));

  // Seat assignment (5.6) - I3: two passes to keep valid prevSeats first
  const seats = new Map<string, string>();
  const usedSeats = new Set<string>();
  const needsNewSeat: SessionState[] = [];

  // First, handle atTable
  for (const c of onScreen) {
    if (c.state === 'atTable') {
      seats.set(c.id, spots.myTable.guest.id);
      usedSeats.add(spots.myTable.guest.id);
    }
  }

  // Pass 1: Keep all valid prevSeats entries (I3)
  for (const c of onScreen) {
    if (c.state === 'atTable' || c.state === 'queued' || c.state === 'outside' || c.state === 'away') {
      continue;
    }

    const prevSeat = prevSeats.get(c.id);
    if (prevSeat) {
      const seat = spots.seats.find(s => s.id === prevSeat);
      // Check if seat is valid for this character's area(s)
      const validArea = c.area ? seat?.area === c.area : (seat?.area === 'couch' || seat?.area === 'counter');
      if (seat && validArea && !usedSeats.has(seat.id)) {
        seats.set(c.id, seat.id);
        usedSeats.add(seat.id);
        continue;
      }
    }

    needsNewSeat.push(c);
  }

  // Pass 2: Assign new seats to the rest (I3)
  for (const c of needsNewSeat) {
    const seed = fnv1a32(c.id);

    // Find free seats (I1: never use myTable.player)
    // I2: for resting (no area set), use both couch and counter
    let freeSeats: typeof spots.seats;
    if (c.area) {
      freeSeats = spots.seats.filter(s => s.area === c.area && !usedSeats.has(s.id));
    } else {
      // Resting: use both couch and counter
      freeSeats = spots.seats.filter(s => (s.area === 'couch' || s.area === 'counter') && !usedSeats.has(s.id));
    }

    if (freeSeats.length > 0) {
      const seatIndex = seed % freeSeats.length;
      const seat = freeSeats[seatIndex]!;
      seats.set(c.id, seat.id);
      usedSeats.add(seat.id);
    }
    // If no free seat, will use standing cell (handled below in character creation)
  }

  // Helper function for seat/standing lookup (controller's ruling for I5/I6)
  const placeFor = (seatId: string | undefined): { cell: Cell; face: Dir } | null => {
    if (seatId) {
      const seat = [...spots.seats, spots.myTable.player, spots.myTable.guest].find(s => s.id === seatId);
      if (seat) return { cell: seat, face: seat.face };
    }
    // Try standing
    const freeStanding = spots.standing.find(st => !occupiedCells.has(`${st.x},${st.z}`));
    if (freeStanding) return { cell: freeStanding, face: 'north' };
    return null; // Will go to chip.inside
  };

  // Compute face direction toward a target (I8)
  const faceToward = (from: Cell, to: Cell): Dir => {
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    if (Math.abs(dx) > Math.abs(dz)) {
      return dx > 0 ? 'east' : 'west';
    } else {
      return dz > 0 ? 'south' : 'north';
    }
  };

  // Build characters (only the ones on screen, not gone/away)
  const characters: Character[] = [];
  const unplacedInside: Session[] = []; // I5: agents with no place go to chip.inside
  const allStates: Array<{ id: string; state: CharState }> = charStates.map(c => ({ id: c.id, state: c.state }));
  const occupiedCells = new Set<string>(); // I6: track occupied cells for waiters

  // Reserve every cell someone will be drawn on before any waiter is placed: every assigned seat,
  // the guest seat and the player's seat always, the queue cells in use and the outside cells in use.
  const reserve = (c: Cell) => occupiedCells.add(`${c.x},${c.z}`);
  for (const seatId of usedSeats) {
    const seat = spots.seats.find(s => s.id === seatId);
    if (seat) reserve(seat);
  }
  reserve(spots.myTable.guest);
  reserve(spots.myTable.player);
  spots.queue.slice(0, line.length).forEach(reserve);
  spots.outside.slice(0, outsideChars.length).forEach(reserve);

  // Helper: check if cell is free (grid + not occupied by other characters)
  const isCellFree = (cell: Cell): boolean => {
    const key = `${cell.x},${cell.z}`;
    return isFree(grid, cell) && !occupiedCells.has(key);
  };

  // The free cell nearest the blocker's back (5.14): by Manhattan distance from the cell behind it,
  // then cells on the blocker's back side before beside it before in front, then row (z), then column (x).
  const findFreeNearBlocker = (blockerCell: Cell, blockerFace: Dir): Cell | null => {
    const back = step({ x: 0, z: 0 }, OPPOSITE[blockerFace]);
    const behind = step(blockerCell, OPPOSITE[blockerFace]);
    const side = (c: Cell) => -Math.sign((c.x - blockerCell.x) * back.x + (c.z - blockerCell.z) * back.z);
    for (let dist = 0; dist <= 10; dist++) {
      const ring: Cell[] = [];
      for (let dx = -dist; dx <= dist; dx++) {
        const dz = dist - Math.abs(dx);
        ring.push({ x: behind.x + dx, z: behind.z + dz });
        if (dz !== 0) ring.push({ x: behind.x + dx, z: behind.z - dz });
      }
      ring.sort((p, q) => side(p) - side(q) || p.z - q.z || p.x - q.x);
      const free = ring.find(isCellFree);
      if (free) return free;
    }
    return null;
  };

  for (const c of onScreen) {
    if (c.state === 'gone' || c.state === 'away') continue;

    let cell: Cell;
    let face: Dir;
    let anim: 'idle' | 'sit' | 'work';
    let queueIndex: number | undefined;
    let seatId: string | undefined;

    // Handle dependencies
    const blockedBy = deps.get(c.id);
    const isCycle = blockedBy && deps.get(blockedBy) === c.id;
    let waitingOn: Character['waitingOn'];

    if (c.state === 'atTable') {
      cell = spots.myTable.guest;
      face = spots.myTable.guest.face;
      anim = 'sit';
      seatId = spots.myTable.guest.id;
    } else if (c.state === 'queued') {
      const lineIndex = line.findIndex(a => a.id === c.ask?.id);
      queueIndex = lineIndex;

      if (lineIndex >= spots.queue.length) {
        // Past queue capacity - not drawn
        continue;
      }

      cell = spots.queue[lineIndex]!;
      face = faceToward(cell, spots.myTable.guest); // I8: compute direction toward guest
      anim = 'idle';
    } else if (c.state === 'outside') {
      const outsideIndex = outsideChars.findIndex(oc => oc.id === c.id);
      if (outsideIndex < spots.outside.length) {
        cell = spots.outside[outsideIndex]!;
      } else {
        continue; // shouldn't happen, but safety
      }
      face = 'south'; // looking in through the window, as the design's street spots do (cafe-scene.js:30)
      anim = 'idle';
    } else {
      // working or resting - I6: full dependencies implementation
      seatId = seats.get(c.id);

      if (blockedBy && !c.ask && !isCycle) {
        // I6: Dependency - find blocker (might be queued, atTable, seated, or not in sessions)
        const blockerSession = sessions.find(s => s.id === blockedBy);
        const blockerState = charStates.find(cs => cs.id === blockedBy);

        // Ruling (b): drop dependency if blocker isn't in sessions
        if (!blockerSession) {
          // No blocker in sessions - just use waiter's seat, no waitingOn
          const place = placeFor(seatId);
          if (!place) {
            unplacedInside.push(c.session);
            continue;
          }
          cell = place.cell;
          face = place.face;
          anim = c.state === 'working' ? 'work' : 'sit';
        } else {
          const blockerOnScreen = onScreenIds.has(blockedBy);

          if (!blockerOnScreen) {
            // I6: Blocker not on screen → stay at waiter's seat with onScreen:false
            const place = placeFor(seatId);
            if (!place) {
              unplacedInside.push(c.session);
              continue;
            }
            cell = place.cell;
            face = place.face;
            anim = c.state === 'working' ? 'work' : 'sit';
            waitingOn = { id: blockedBy, name: blockerSession.name, onScreen: false, more: childCountByParent.get(c.id) || 0 };
          } else {
          // I6: Blocker is on screen - get its cell from wherever it is
          let blockerCell: Cell | undefined;
          let blockerFace: Dir | undefined;

          if (blockerState?.state === 'queued') {
            const blockerLineIndex = line.findIndex(a => a.id === blockerState.ask?.id);
            if (blockerLineIndex >= 0 && blockerLineIndex < spots.queue.length) {
              blockerCell = spots.queue[blockerLineIndex];
              blockerFace = faceToward(blockerCell, spots.myTable.guest);
            }
          } else if (blockerState?.state === 'atTable') {
            blockerCell = spots.myTable.guest;
            blockerFace = spots.myTable.guest.face;
          } else {
            // I6: Check seats AND standing cells
            const blockerSeatId = seats.get(blockedBy);
            if (blockerSeatId) {
              const blockerSeat = [...spots.seats, spots.myTable.player, spots.myTable.guest].find(s => s.id === blockerSeatId);
              if (blockerSeat) {
                blockerCell = blockerSeat;
                blockerFace = blockerSeat.face;
              }
            } else {
              // Check if blocker is on a standing cell
              const blockerChar = characters.find(ch => ch.id === blockedBy);
              if (blockerChar && !blockerChar.seat) {
                blockerCell = blockerChar.cell;
                blockerFace = blockerChar.face;
              }
            }
          }

          if (blockerCell && blockerFace) {
            // I6: Search outward for nearest free cell behind blocker
            const freeCell = findFreeNearBlocker(blockerCell, blockerFace);

            if (freeCell) {
              cell = freeCell;
              face = faceToward(freeCell, blockerCell);
              anim = 'idle';
              waitingOn = { id: blockedBy, name: blockerSession.name, onScreen: true, more: childCountByParent.get(c.id) || 0 };
            } else {
              // I6: No free cell near blocker - use waiter's own seat
              const place = placeFor(seatId);
              if (!place) {
                unplacedInside.push(c.session);
                continue;
              }
              cell = place.cell;
              face = place.face;
              anim = c.state === 'working' ? 'work' : 'sit';
              waitingOn = { id: blockedBy, name: blockerSession.name, onScreen: true, more: childCountByParent.get(c.id) || 0 };
            }
          } else {
            // Can't find blocker's cell - use waiter's seat
            const place = placeFor(seatId);
            if (!place) {
              unplacedInside.push(c.session);
              continue;
            }
            cell = place.cell;
            face = place.face;
            anim = c.state === 'working' ? 'work' : 'sit';
            waitingOn = { id: blockedBy, name: blockerSession.name, onScreen: true, more: childCountByParent.get(c.id) || 0 };
          }
          }
        }
      } else if (isCycle) {
        // Cycle: stay at seat
        const place = placeFor(seatId);
        if (!place) {
          unplacedInside.push(c.session);
          continue;
        }
        cell = place.cell;
        face = place.face;
        anim = c.state === 'working' ? 'work' : 'sit';
        waitingOn = 'each-other';
      } else {
        // Normal seat
        const place = placeFor(seatId);
        if (!place) {
          // I5: No place available → goes to chip.inside
          unplacedInside.push(c.session);
          continue;
        }
        cell = place.cell;
        face = place.face;
        anim = c.state === 'working' ? 'work' : 'sit';
      }
    }

    // I7: Calculate more (additional open asks beyond the first)
    const sessionAsks = openAsks.filter(a => a.sessionId === c.id);
    const more = Math.max(0, sessionAsks.length - 1);

    // I6: Mark cell as occupied
    occupiedCells.add(`${cell.x},${cell.z}`);

    characters.push({
      id: c.id,
      state: c.state,
      cell,
      face,
      anim,
      seat: seatId,
      queueIndex,
      ask: c.ask,
      more,
      blocked: c.ask?.blocked ?? false,
      offline: !online(c.session),
      thinking: pending(c.session),
      waitingOn
    });
  }

  // I6: Fix waitingOn.onScreen for blockers that went to unplacedInside
  const unplacedIds = new Set(unplacedInside.map(s => s.id));
  for (const char of characters) {
    if (char.waitingOn && typeof char.waitingOn === 'object' && unplacedIds.has(char.waitingOn.id)) {
      char.waitingOn.onScreen = false;
    }
  }

  // I5: Chip calculation after characters are built
  // Chip: inside (past 25 or unplaced), away (archived but not outside, ordered by archivedAt oldest first)
  const awayChars = charStates.filter(c => c.state === 'away')
    .sort((a, b) => (a.session.archivedAt ?? 0) - (b.session.archivedAt ?? 0));
  // insideChars: sessions past the 25 cap, excluding overflow queued (ruling a)
  const insideChars = charStates.filter(c =>
    !onScreenIds.has(c.id) && c.state !== 'away' && c.state !== 'gone' && !overflowQueuedIds.has(c.id)
  );
  const chip = {
    inside: [...insideChars.map(c => c.session), ...unplacedInside],
    away: awayChars.map(c => c.session)
  };

  // Count moreInLine
  const moreInLine = Math.max(0, line.length - spots.queue.length);

  // Count states
  const counts = {
    working: charStates.filter(c => c.state === 'working').length,
    resting: charStates.filter(c => c.state === 'resting').length,
    outside: charStates.filter(c => c.state === 'outside').length
  };

  return {
    characters,
    line,
    quests,
    moreInLine,
    chip,
    notes,
    counts,
    seats,
    states: allStates
  };
}
