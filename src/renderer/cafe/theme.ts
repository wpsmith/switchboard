/** A nav grid cell: x is the column, z the row, on the floor plane. Every spot is one. */
export interface Cell { x: number; z: number }
export type Dir = 'north' | 'east' | 'south' | 'west';
export type Rot = 0 | 90 | 180 | 270;
type V3 = { x: number; y: number; z: number };

// ---------- The scene ----------

/**
 * A plain piece of the set the app builds itself (the street, the trees, the signs): sizes in metres, centred on
 * `position`. A cylinder's, cone's or sphere's `w` is its diameter. Checked by shapeProblems.
 */
export type Shape = { position: V3; rotation?: { y: number } } & (
  | { kind: 'box'; size: { w: number; h: number; d?: number }; color: string; glow?: boolean }
  | { kind: 'cylinder'; size: { w: number; h: number }; color: string; glow?: boolean }
  /** facets: low-poly, flat-shaded (a cone of 6 sides, a sphere of 20 faces: a tree's canopy). glow: unlit, so it reads as lit in dark too (a bulb, DA13). */
  | { kind: 'cone'; size: { w: number; h: number }; color: string; facets?: boolean; glow?: boolean }
  | { kind: 'sphere'; size: { w: number }; color: string; facets?: boolean; glow?: boolean }
  /**
   * A flat board whose text the app draws on a CanvasTexture (text is data): `textFrom` names a copy entry, which comes
   * first, then `lines`. 'sign': a title and a subtitle on a `color`→`edge` gradient. 'chalkboard': a heading, rows
   * ("Item\tprice" sets the price right) and a footer, on `color` framed in `edge`. Either way `ink` is the text.
   */
  | { kind: 'sign'; style: 'sign' | 'chalkboard'; size: { w: number; h: number }; color: string; edge: string; ink: string; textFrom?: 'copy.place'; lines?: string[] }
);

/** A sign's CanvasTexture is 256 px a metre, so 4 m keeps it within M1's 1024 px a side. */
export const SIGN_MAX_M = 4;
const SIGN_TEXTS = { sign: [1, 2], chalkboard: [3, 6] } as const;
const SHAPE_KEYS: Record<string, string[]> = {
  box: ['glow'], cylinder: ['glow'], cone: ['facets', 'glow'], sphere: ['facets', 'glow'],
  sign: ['style', 'edge', 'ink', 'textFrom', 'lines']
};

/** What's wrong with one scene shape, as data from a theme: [] when it's fine. */
export function shapeProblems(s: unknown): string[] {
  const o = (s ?? {}) as Record<string, unknown>, p: string[] = [];
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  const hex = (v: unknown) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
  const kind = String(o.kind);
  if (!Object.hasOwn(SHAPE_KEYS, kind)) return [`unknown kind ${kind}`];
  const extra = Object.keys(o).filter((k) => !['kind', 'size', 'color', 'position', 'rotation', ...SHAPE_KEYS[kind]].includes(k));
  if (extra.length) p.push(`${kind} has no ${extra.join(', ')}`);
  const pos = (o.position ?? {}) as Record<string, unknown>;
  if (![pos.x, pos.y, pos.z].every(num)) p.push('position needs finite x, y and z');
  if (o.rotation !== undefined && !num((o.rotation as Record<string, unknown>)?.y)) p.push('rotation.y must be a number');
  const size = (o.size ?? {}) as Record<string, unknown>;
  const dims = kind === 'sphere' ? ['w'] : kind === 'box' ? ['w', 'h', ...(size.d === undefined ? [] : ['d'])] : ['w', 'h'];
  if (!dims.every((k) => num(size[k]) && (size[k] as number) > 0)) p.push(`size needs ${dims.join(', ')} above 0`);
  const extraSize = Object.keys(size).filter((k) => !(kind === 'box' ? ['w', 'h', 'd'] : dims).includes(k));
  if (extraSize.length) p.push(`a ${kind}'s size has no ${extraSize.join(', ')}`);
  for (const k of ['color', ...(kind === 'sign' ? ['edge', 'ink'] : [])]) if (!hex(o[k])) p.push(`${k} must be #rrggbb`);
  for (const k of ['facets', 'glow']) if (o[k] !== undefined && typeof o[k] !== 'boolean') p.push(`${k} must be true or false`);
  if (kind !== 'sign') return p;
  if (!(dims.every((k) => (size[k] as number) <= SIGN_MAX_M))) p.push(`a sign is at most ${SIGN_MAX_M} m a side (1024 px, M1)`);
  if (o.textFrom !== undefined && o.textFrom !== 'copy.place') p.push('textFrom must be copy.place');
  const lines = o.lines ?? [];
  if (!Array.isArray(lines) || !lines.every((l) => typeof l === 'string' && l.trim() && l.length <= 60)) p.push('lines must be non-empty strings of at most 60 characters');
  const style = o.style as keyof typeof SIGN_TEXTS;
  if (!Object.hasOwn(SIGN_TEXTS, String(style))) return [...p, 'style must be sign or chalkboard'];
  const n = (o.textFrom ? 1 : 0) + (Array.isArray(lines) ? lines.length : 0), [lo, hi] = SIGN_TEXTS[style];
  if (n < lo || n > hi) p.push(`a ${style} draws ${lo} to ${hi} texts, not ${n}`);
  return p;
}

export interface Placement {
  model: string;
  cell: Cell;
  rot: Rot;
  at?: { x: number; z: number };
  /** By default the model's footprint is centred on `at` (or the cell); 'origin' puts the model's own origin there (walls, floor tiles). */
  anchor?: 'origin';
  scale?: number | [number, number, number];
  y?: number;
  footprint?: [number, number][];
}

export interface Scene {
  models: Record<string, string>;
  place: Placement[];
  background: { light: string; dark: string };
  shapes?: Shape[];
}

export interface Nav {
  cols: number;
  rows: number;
  cell: number;
  origin: { x: number; z: number };
  blocked: (0 | 1)[];
}

export interface Seat extends Cell {
  id: string;
  area: 'table' | 'couch' | 'counter';
  face: Dir;
  y: number;
  /** Where the sitter sits, in world metres (like Placement.at): on the chair, which the 0.5 m cell's centre misses. */
  at?: { x: number; z: number };
}

export interface Spots {
  door: { inside: Cell; outside: Cell };
  queue: Cell[];
  myTable: { player: Seat; guest: Seat };
  seats: Seat[];
  standing: Cell[];
  outside: Cell[];
  noticeboard: Cell;
}

export interface Camera {
  kind: 'orthographic';
  yaw: number;
  pitch: number;
  target: V3;
  frame: { w: number; h: number };
  follow: { frame: { w: number; h: number } };
}

export interface Light { color: string; intensity: number }
export interface Lighting {
  ambient: Light & { ground?: string };
  /** sun.dir: normalized direction FROM target TO light position */
  sun: Light & { dir: V3 };
  blobShadows: boolean;
  lamps?: { pos: V3; color: string; intensity: number }[];
  glass?: { color: string; opacity: number };
  dark?: Partial<Omit<Lighting, 'dark'>>;
}

// ---------- The cast ----------

export interface Clips {
  idle: string;
  walk: string;
  sit: string;
  work: string | { clip: string; prop: string };
  wave: string;
  talk?: string;
}

export interface CastMember {
  id: string;
  name: string;
  personality: string;
  voice: string;
  model: string;
  variant: Variant;
  scale: number;
  role?: string;
  habit?: string;
  clips?: Partial<Clips>;
  samples?: [string, string, string];
}

export interface Variant {
  swaps?: Record<string, string>;
  accessories?: string[];
  wheelchair?: boolean;
}

export interface PatronPool {
  models: string[];
  colours: Record<string, string[]>;
  names: string[];
  scale: [min: number, max: number];
}

export interface Cast {
  models: Record<string, { file: string; label: string }>;
  slots: Record<string, Record<string, string[]>>;
  swatches: Record<string, { name: string; hex: string }[]>;
  accessories: Record<string, { file: string; pos: [number, number, number] }>;
  regulars: CastMember[];
  player: Omit<CastMember, 'personality' | 'voice'>;
  patrons: PatronPool;
  clips: Clips;
  wheelchairClips?: Partial<Clips>;
}

// ---------- The rest ----------

export interface Copy {
  place: string;
  line: string;
  table: string;
  outside: string;
  moreInside: string;
  moreInLine: string;
  thanks: string[];
  bye: string;
}

export interface Credit {
  title: string;
  author: string;
  source: string;
  licence: 'CC0-1.0';
  version?: string;
  files: string[];
}

export interface CafeTheme {
  manifest: { id: string; name: string; version: string; description?: string; api: 1 };
  scene: Scene;
  nav: Nav;
  spots: Spots;
  camera: Camera;
  lighting: Lighting;
  cast: Cast;
  copy: Copy;
  credits: Credit[];
  sounds?: Partial<Record<'door' | 'bell' | 'thanks' | 'blip', string>>;
  reducedMotion?: { still: number[] };
}

// ---------- Rigs ----------

export interface Rig {
  readonly cell: Cell;
  readonly box: { x: number; y: number; w: number; h: number };
  readonly head: { x: number; y: number };
  pose(anim: 'idle' | 'sit' | 'work', face: Dir, o: { animate: boolean; seat?: Seat }): void;
  walk(path: Cell[], o: { animate: boolean }): Promise<void>;
  beat(b: 'thank', o: { animate: boolean }): Promise<void>;
  talking(on: boolean): void;
  faded(on: boolean): void;
  awake(): boolean;
  update(dt: number): void;
  /** Jumps whatever it's doing to its end, with no catch-up: a walk, a turn, a beat, a fade (5.12). Talking goes on. */
  finish(): void;
  destroy(): void;
}

export interface RigHost {
  world(c: Cell): { x: number; z: number };
  project(x: number, y: number, z: number): { x: number; y: number };
  wake(): void;
  reduced(): boolean;
  player(): { x: number; z: number };
}
