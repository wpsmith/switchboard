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
  /** For testing: all determined states including gone/away */
  _allStates?: Array<{ id: string; state: CharState }>;
}

export function dependencies(snap: Snapshot): Map<string, string> {
  // Empty until T3.11 (5.14)
  return new Map();
}

export function cafeModel(i: ModelInput): CafeModel {
  const { sessions, asks, sortOrder, archivedShown, seated, visit, dependencies: deps, prevSeats, online, pending, spots, grid } = i;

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

    // 7. Idle → resting
    charStates.push({ id: s.id, session: s, state: 'resting', area: 'couch' });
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

  // Queued in line order (up to queue capacity)
  const queued = charStates.filter(c => c.state === 'queued');
  const queuedInOrder = line
    .map(a => queued.find(c => c.ask?.id === a.id))
    .filter((c): c is SessionState => c !== undefined);
  priority.push(...queuedInOrder);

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

  // Chip: inside (past 25), away (archived but not outside, ordered by archivedAt oldest first)
  const awayChars = charStates.filter(c => c.state === 'away')
    .sort((a, b) => (a.session.archivedAt ?? 0) - (b.session.archivedAt ?? 0));
  const insideChars = charStates.filter(c => !onScreenIds.has(c.id) && c.state !== 'away' && c.state !== 'gone');
  const chip = {
    inside: insideChars.map(c => c.session),
    away: awayChars.map(c => c.session)
  };

  // Seat assignment (5.6)
  const seats = new Map<string, string>();
  const usedSeats = new Set<string>();

  for (const c of onScreen) {
    if (c.state === 'atTable') {
      seats.set(c.id, spots.myTable.guest.id);
      continue;
    }

    if (c.state === 'queued' || c.state === 'outside' || c.state === 'away') {
      // No seat
      continue;
    }

    const area = c.area!;
    const seed = fnv1a32(c.id);

    // Try to keep previous seat if it's still valid
    const prevSeat = prevSeats.get(c.id);
    if (prevSeat) {
      const seat = spots.seats.find(s => s.id === prevSeat);
      if (seat && seat.area === area && !usedSeats.has(seat.id)) {
        seats.set(c.id, seat.id);
        usedSeats.add(seat.id);
        continue;
      }
    }

    // Find free seats of the right area
    let freeSeats = spots.seats.filter(s => s.area === area && !usedSeats.has(s.id));

    // Include myTable.player for working (table area)
    if (area === 'table' && !usedSeats.has(spots.myTable.player.id)) {
      freeSeats = [...freeSeats, spots.myTable.player];
    }

    if (freeSeats.length > 0) {
      const seatIndex = seed % freeSeats.length;
      const seat = freeSeats[seatIndex]!;
      seats.set(c.id, seat.id);
      usedSeats.add(seat.id);
    }
    // If no free seat, will use standing cell (handled below in character creation)
  }

  // Build characters (only the ones on screen, not gone/away)
  const characters: Character[] = [];
  const allStates: Array<{ id: string; state: CharState }> = charStates.map(c => ({ id: c.id, state: c.state }));

  for (const c of onScreen) {
    if (c.state === 'gone' || c.state === 'away') continue;

    let cell: Cell;
    let face: Dir;
    let anim: 'idle' | 'sit' | 'work';
    let queueIndex: number | undefined;
    let seatId: string | undefined;

    // Handle dependencies
    const blockedBy = deps.get(c.id);
    const blocksAnother = Array.from(deps.values()).includes(c.id);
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

      if (lineIndex < spots.queue.length) {
        cell = spots.queue[lineIndex]!;
      } else {
        // Past queue capacity - not drawn, but counted in moreInLine
        continue;
      }

      face = 'south'; // facing myTable (which is at higher z in our coord system, so facing down/south)
      anim = 'idle';
    } else if (c.state === 'outside') {
      const outsideIndex = outsideChars.findIndex(oc => oc.id === c.id);
      if (outsideIndex < spots.outside.length) {
        cell = spots.outside[outsideIndex]!;
      } else {
        continue; // shouldn't happen, but safety
      }
      face = 'north';
      anim = 'idle';
    } else {
      // working or resting
      seatId = seats.get(c.id);

      if (blockedBy && !c.ask && !isCycle) {
        // Dependency: stand behind blocker
        const blocker = onScreen.find(o => o.id === blockedBy);
        if (blocker) {
          const blockerSeatId = seats.get(blockedBy);
          if (blockerSeatId) {
            const blockerSeat = [...spots.seats, spots.myTable.player, spots.myTable.guest]
              .find(s => s.id === blockerSeatId);
            if (blockerSeat && onScreenIds.has(blockedBy)) {
              // Find free cell behind blocker (opposite of blocker's face)
              const oppositeFace: Record<Dir, Dir> = { north: 'south', south: 'north', east: 'west', west: 'east' };
              const behind = step(blockerSeat, oppositeFace[blockerSeat.face]);
              if (isFree(grid, behind)) {
                cell = behind;
                face = blockerSeat.face; // face the blocker
                anim = 'idle';
                waitingOn = { id: blockedBy, name: blocker.session.name, onScreen: true, more: 0 };
              } else {
                // Fallback to seat
                cell = blockerSeat;
                face = blockerSeat.face;
                anim = c.state === 'working' ? 'work' : 'sit';
              }
            } else {
              // Blocker not on screen
              const seat = seatId ? [...spots.seats, spots.myTable.player].find(s => s.id === seatId) : undefined;
              if (seat) {
                cell = seat;
                face = seat.face;
                anim = c.state === 'working' ? 'work' : 'sit';
                waitingOn = { id: blockedBy, name: blocker.session.name, onScreen: false, more: 0 };
              } else {
                continue;
              }
            }
          } else {
            // Blocker has no seat, fall back to our seat
            const seat = seatId ? [...spots.seats, spots.myTable.player].find(s => s.id === seatId) : undefined;
            if (!seat) {
              // Use standing
              const freeStanding = spots.standing.find(st => !characters.some(ch => ch.cell.x === st.x && ch.cell.z === st.z));
              if (freeStanding) {
                cell = freeStanding;
                face = 'north';
                anim = 'idle';
              } else {
                continue;
              }
            } else {
              cell = seat;
              face = seat.face;
              anim = c.state === 'working' ? 'work' : 'sit';
            }
          }
        } else {
          // No blocker found, use seat
          const seat = seatId ? [...spots.seats, spots.myTable.player].find(s => s.id === seatId) : undefined;
          if (!seat) {
            const freeStanding = spots.standing.find(st => !characters.some(ch => ch.cell.x === st.x && ch.cell.z === st.z));
            if (freeStanding) {
              cell = freeStanding;
              face = 'north';
              anim = 'idle';
            } else {
              continue;
            }
          } else {
            cell = seat;
            face = seat.face;
            anim = c.state === 'working' ? 'work' : 'sit';
          }
        }
      } else if (isCycle) {
        // Cycle: stay at seat
        const seat = seatId ? [...spots.seats, spots.myTable.player].find(s => s.id === seatId) : undefined;
        if (!seat) {
          const freeStanding = spots.standing.find(st => !characters.some(ch => ch.cell.x === st.x && ch.cell.z === st.z));
          if (!freeStanding) continue;
          cell = freeStanding;
          face = 'north';
        } else {
          cell = seat;
          face = seat.face;
        }
        anim = c.state === 'working' ? 'work' : 'sit';
        waitingOn = 'each-other';
      } else {
        // Normal seat
        const seat = seatId ? [...spots.seats, spots.myTable.player].find(s => s.id === seatId) : undefined;
        if (!seat) {
          // Use standing
          const freeStanding = spots.standing.find(st => !characters.some(ch => ch.cell.x === st.x && ch.cell.z === st.z));
          if (!freeStanding) continue; // past standing capacity
          cell = freeStanding;
          face = 'north';
        } else {
          cell = seat;
          face = seat.face;
        }
        anim = c.state === 'working' ? 'work' : 'sit';
      }
    }

    characters.push({
      id: c.id,
      state: c.state,
      cell,
      face,
      anim,
      seat: seatId,
      queueIndex,
      ask: c.ask,
      more: 0, // TODO: count additional asks
      blocked: c.ask?.blocked ?? false,
      offline: !online(c.session),
      thinking: pending(c.session),
      waitingOn
    });
  }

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
    _allStates: allStates
  };
}
