/** A nav grid cell: x is the column, z the row, on the floor plane. Every spot is one. */
export interface Cell { x: number; z: number }
export type Dir = 'north' | 'east' | 'south' | 'west';
export type Rot = 0 | 90 | 180 | 270;
type V3 = { x: number; y: number; z: number };

// ---------- The scene ----------

export interface Shape {
  kind: 'box' | 'cylinder';
  size: { w: number; h: number; d?: number };
  color: string;
  position: V3;
  rotation?: { y: number };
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
  follow: { frame: { w: number; h: number }; deadZone: number };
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
