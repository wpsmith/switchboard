// Pure: storage passed in for testing.
import type { Ask, Session } from '../../shared/types';
import type { Cast, CastMember, Cell, Dir, Clips } from './theme';
import type { Grid } from './nav';
import type { Spots } from './theme';
import { mulberry32 } from './seed';
import { isFree } from './nav';
import { reachableFrom } from './path';
import { PATRON_QUIRKS, PATRON_VOICES } from './copy';

export type CastMap = Record<string, string>; // session id → regular id

export interface Place {
  cell: Cell;
  face: Dir;
  whole: boolean;
}

export const castKey = (themeId: string): string => `cafe.cast.${themeId}`;
export const placeKey = (themeId: string): string => `cafe.player.${themeId}`;

export function holdsRegular(s: Session): boolean {
  return s.trashedAt == null && s.historyGone == null;
}

export function readStored(store: Pick<Storage, 'getItem'>, key: string): unknown {
  try {
    const raw = store.getItem(key);
    if (raw === null) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function assignCast(
  sessions: Session[],
  cast: Cast,
  stored: CastMap
): { members: Map<string, CastMember>; stored: CastMap } {
  const members = new Map<string, CastMember>();
  const newStored: CastMap = {};
  const held = new Set<string>(); // regular ids currently held

  // Build seed map
  const seedMap = new Map<string, number>();
  for (const s of sessions) {
    seedMap.set(s.id, fnv1a32Local(s.id));
  }

  // Sort sessions by ID for deterministic order
  const sortedSessions = [...sessions].sort((a, b) => a.id.localeCompare(b.id));

  // First pass: honor stored claims for holding sessions
  for (const s of sortedSessions) {
    if (holdsRegular(s)) {
      const remembered = stored[s.id];
      if (remembered && cast.regulars.some(r => r.id === remembered) && !held.has(remembered)) {
        held.add(remembered);
        newStored[s.id] = remembered;
      }
    }
  }

  // Second pass: assign regulars to holding sessions without stored claims
  // Process in seed order for determinism
  const needsRegular = sortedSessions
    .filter(s => holdsRegular(s) && !newStored[s.id])
    .sort((a, b) => seedMap.get(a.id)! - seedMap.get(b.id)!);

  for (const s of needsRegular) {
    const seed = seedMap.get(s.id)!;
    const regularId = tryClaimRegular(seed, cast.regulars, held);
    if (regularId) {
      held.add(regularId);
      newStored[s.id] = regularId;
    }
  }

  // Third pass: assign members (regulars or patrons)
  // Build a deterministic name list
  const takenNames = new Set<string>();
  takenNames.add('You');

  // Process in original session order for name assignment
  for (const s of sortedSessions) {
    let member: CastMember;

    if (s.trashedAt != null) {
      // Trashed: get a patron, but keep the stored entry if it exists
      const seed = seedMap.get(s.id)!;
      member = patronOf(cast, seed, Array.from(takenNames));
      if (stored[s.id]) {
        newStored[s.id] = stored[s.id]; // Keep entry for restore
      }
    } else {
      const regularId = newStored[s.id];
      if (regularId) {
        // Got a regular
        member = cast.regulars.find(r => r.id === regularId)!;
      } else {
        // All regulars taken, get a patron
        const seed = seedMap.get(s.id)!;
        member = patronOf(cast, seed, Array.from(takenNames));
      }
    }

    takenNames.add(member.name);
    members.set(s.id, member);
  }

  return { members, stored: newStored };
}

function tryClaimRegular(
  seed: number,
  regulars: CastMember[],
  held: Set<string>
): string | null {
  const n = regulars.length;
  const start = seed % n;

  for (let i = 0; i < n; i++) {
    const idx = (start + i) % n;
    const regular = regulars[idx];
    if (!held.has(regular.id)) {
      return regular.id;
    }
  }

  return null;
}

function fnv1a32Local(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function patronOf(cast: Cast, seed: number, takenNames: readonly string[]): CastMember {
  const r = mulberry32(seed);
  const pool = cast.patrons;

  let model: string;
  let swaps: Record<string, string>;
  let colours: Record<string, string>;
  let accessories: string[];
  let wheelchair: boolean;
  let scale: number;
  let attempts = 0;

  do {
    // Pick model
    model = pool.models[Math.floor(r() * pool.models.length)];

    // Pick colours for each slot
    // swaps maps palette cells (like "5,1") to hex colors
    swaps = {};
    const slots = cast.slots[model] ?? {};
    for (const [slotName, swatchKeys] of Object.entries(slots)) {
      const colourPool = pool.colours[slotName];
      if (colourPool && colourPool.length > 0 && swatchKeys.length > 0) {
        const chosenColour = colourPool[Math.floor(r() * colourPool.length)];
        const swatchKey = swatchKeys[0]; // Use first valid swatch key for this slot
        swaps[swatchKey] = chosenColour;
      }
    }

    // Accessories and wheelchair (R8's odds)
    accessories = [];
    if (r() < 0.15) { // 15% chance for glasses
      accessories.push('glasses');
    } else if (r() < 0.05) { // 5% for sunglasses
      accessories.push('sunglasses');
    }
    if (r() < 0.05) { // 5% for hearing aid
      accessories.push('hearing-aid');
    }
    wheelchair = r() < 0.03; // 3% chance

    scale = pool.scale[0] + r() * (pool.scale[1] - pool.scale[0]);

    // Convert swaps to colours for comparison
    colours = {};
    for (const [slotName, swatchKeys] of Object.entries(slots)) {
      for (const key of swatchKeys) {
        if (swaps[key]) {
          colours[slotName] = swaps[key];
          break;
        }
      }
    }

    attempts++;
  } while (lookClashInternal(cast, model, colours, accessories, wheelchair) !== null && attempts < 8);

  // Pick name
  const names = pool.names;
  const taken = new Set([...takenNames, ...cast.regulars.map(r => r.name)]);
  let nameIdx = seed % names.length;
  while (taken.has(names[nameIdx])) {
    nameIdx = (nameIdx + 1) % names.length;
  }
  const name = names[nameIdx];

  // Pick personality and voice
  const personalityIdx = Math.floor(r() * PATRON_QUIRKS.length);
  const voiceIdx = Math.floor(r() * PATRON_VOICES.length);
  const [voice, samples] = PATRON_VOICES[voiceIdx];

  return {
    id: `patron-${seed.toString(16)}`,
    name,
    personality: PATRON_QUIRKS[personalityIdx],
    voice,
    model,
    variant: { swaps, accessories, wheelchair },
    scale,
    samples: samples as [string, string, string]
  };
}

export function playerOf(cast: Cast, saved: unknown): CastMember {
  const player = cast.player;

  // Default to player's model and swaps
  let model = player.model;
  let swaps: Record<string, string> = { ...player.variant.swaps };
  let accessories: string[] = [];
  let wheelchair = false;

  // Parse saved data safely
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
    const s = saved as any;

    // Model
    if (typeof s.model === 'string' && cast.models[s.model]) {
      model = s.model;
      // Reset swaps for the new model
      swaps = {};
    }

    // Colours (saved as slot name → hex color, need to convert to palette cell → hex)
    if (s.colours && typeof s.colours === 'object') {
      const slots = cast.slots[model] ?? {};
      for (const [slotName, value] of Object.entries(s.colours)) {
        if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) {
          const swatchKeys = slots[slotName];
          if (swatchKeys && swatchKeys.length > 0) {
            // Use the first valid swatch key for this slot
            swaps[swatchKeys[0]] = value;
          }
        }
      }
    }

    // Fill in missing slots with defaults from player
    const slots = cast.slots[model] ?? {};
    for (const [slotName, swatchKeys] of Object.entries(slots)) {
      if (swatchKeys.length > 0) {
        const key = swatchKeys[0];
        if (!swaps[key] && player.variant.swaps?.[key]) {
          swaps[key] = player.variant.swaps[key];
        }
      }
    }

    // Accessories
    if (Array.isArray(s.accessories)) {
      const seen = new Set<string>();
      for (const acc of s.accessories) {
        if (typeof acc === 'string' && acc !== 'wheelchair' && cast.accessories[acc] && !seen.has(acc)) {
          accessories.push(acc);
          seen.add(acc);
        }
      }
    }

    // Wheelchair
    if (s.wheelchair === true && cast.wheelchairClips) {
      const clips = cast.wheelchairClips;
      if (clips.idle && clips.walk && clips.sit) {
        wheelchair = true;
      }
    }
  }

  const result: CastMember = {
    id: 'player',
    name: 'You',
    personality: '',
    voice: '',
    model,
    variant: { swaps, accessories, wheelchair },
    scale: player.scale
  };

  if (wheelchair && cast.wheelchairClips) {
    result.clips = cast.wheelchairClips;
  }

  return result;
}

export function lookClash(
  cast: Cast,
  look: { model: string; colours: Record<string, string>; accessories: string[]; wheelchair: boolean }
): string | null {
  return lookClashInternal(cast, look.model, look.colours, look.accessories, look.wheelchair);
}

function lookClashInternal(
  cast: Cast,
  model: string,
  colours: Record<string, string>,
  accessories: string[],
  wheelchair: boolean
): string | null {
  for (const regular of cast.regulars) {
    if (regular.model !== model) continue;

    // Compare colors by slot
    const regularSwaps = regular.variant.swaps ?? {};
    const slots = cast.slots[model] ?? {};

    let coloursMatch = true;
    for (const [slotName, swatchKeys] of Object.entries(slots)) {
      // Get the regular's color for this slot
      let regularColour: string | undefined;
      for (const key of swatchKeys) {
        if (regularSwaps[key]) {
          regularColour = regularSwaps[key];
          break;
        }
      }

      // Get the look's color for this slot
      const lookColour = colours[slotName];

      if (regularColour !== lookColour) {
        coloursMatch = false;
        break;
      }
    }

    if (!coloursMatch) continue;

    // Compare accessories (must be exact match, same set)
    const regularAccessories = regular.variant.accessories ?? [];
    const sortedRegular = [...regularAccessories].sort();
    const sortedLook = [...accessories].sort();
    if (sortedRegular.length !== sortedLook.length) continue;
    if (!sortedRegular.every((a, i) => a === sortedLook[i])) continue;

    // Compare wheelchair
    const regularWheelchair = regular.variant.wheelchair ?? false;
    if (regularWheelchair !== wheelchair) continue;

    return regular.name;
  }

  return null;
}

export function openerFor(m: CastMember, ask: Ask | null): string | null {
  if (!m.samples || !ask) return null;

  if (ask.kind === 'failure') {
    return m.samples[2];
  } else if (ask.blocked) {
    return m.samples[1];
  } else {
    return m.samples[0];
  }
}

export function restorePlace(stored: unknown, g: Grid, spots: Spots): Place {
  const fallback: Place = {
    cell: { x: spots.myTable.player.x, z: spots.myTable.player.z },
    face: spots.myTable.player.face,
    whole: false
  };

  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    return fallback;
  }

  const s = stored as any;

  if (!s.cell || typeof s.cell !== 'object' || typeof s.cell.x !== 'number' || typeof s.cell.z !== 'number') {
    return fallback;
  }

  const cell: Cell = { x: s.cell.x, z: s.cell.z };

  // Check bounds
  if (cell.x < 0 || cell.x >= g.cols || cell.z < 0 || cell.z >= g.rows) {
    return fallback;
  }

  // Check if free
  if (!isFree(g, cell)) {
    return fallback;
  }

  // Check if reachable from door.inside
  const reachable = reachableFrom(g, spots.door.inside);
  const cellIdx = cell.z * g.cols + cell.x;
  if (!reachable.has(cellIdx)) {
    return fallback;
  }

  const face: Dir = typeof s.face === 'string' && ['north', 'south', 'east', 'west'].includes(s.face)
    ? s.face as Dir
    : spots.myTable.player.face;

  const whole = typeof s.whole === 'boolean' ? s.whole : false;

  return { cell, face, whole };
}
