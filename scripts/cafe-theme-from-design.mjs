#!/usr/bin/env node
/**
 * Generates src/renderer/cafe/themes/corner-cafe/theme.json from the design files.
 * Run: node scripts/cafe-theme-from-design.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');

// Load characters.js in a VM context to extract CAFE_CAST and IIFE values
const charactersJsRaw = fs.readFileSync(path.join(root, 'docs/designs/cafe/characters.js'), 'utf-8');
// Inject code to expose IIFE values before the closing })();
const injectCode = '\n  window.__cafeInternal = { POOL: POOL, NAMES: NAMES, C: C, SKIN: SKIN, HAIR: HAIR };\n';
const charactersJs = charactersJsRaw.replace(/}\)\(\);[\s]*$/, injectCode + '})();');
const context = { window: {} };
vm.createContext(context);
vm.runInContext(charactersJs, context);
const CAFE_CAST = context.window.CAFE_CAST;
if (!CAFE_CAST) throw new Error('CAFE_CAST not found in characters.js');
const internal = context.window.__cafeInternal;
if (!internal) throw new Error('__cafeInternal not found after injection');
const { POOL, NAMES, C, SKIN, HAIR } = internal;
if (!POOL || !NAMES || !C || !SKIN || !HAIR) {
  throw new Error(`Missing IIFE values: POOL=${!!POOL}, NAMES=${!!NAMES}, C=${!!C}, SKIN=${!!SKIN}, HAIR=${!!HAIR}`);
}

// Helper: convert world coords to cell on 0.5m grid with origin {x:-1, z:-2}
function cellAt(x, z) {
  return {
    x: Math.floor((x - (-1)) / 0.5),
    z: Math.floor((z - (-2)) / 0.5)
  };
}

// Helper: normalize rotation
function norm(rot) {
  const r = ((rot % 360) + 360) % 360;
  if (r >= 315 || r < 45) return 0;
  if (r >= 45 && r < 135) return 90;
  if (r >= 135 && r < 225) return 180;
  return 270;
}

// Helper: rotation to direction
function rotToDir(rot) {
  if (rot === 0) return 'south';
  if (rot === 90) return 'east';
  if (rot === 180) return 'north';
  return 'west';
}

// LAYOUT from cafe-scene.js :24-38
const LAYOUT = {
  room: { w: 9, d: 6, wallH: 1.29, backH: 0.62 },
  camera: { yaw: 27, pitch: 37, followZoom: 0.78 },
  door: { x: 8.5, z: 0.35 },
  queue: [0, 1, 2, 3, 4, 5, 6, 7].map(i => ({ x: 2.32, z: 4.4 - i * 0.5 })),
  myTable: {
    x: 1.65, z: 5.0,
    host: { x: 1.08, z: 5.0, rot: 90, seat: 0.17 },
    guest: { x: 2.22, z: 5.0, rot: 270, seat: 0.17 }
  },
  couch: [
    { x: 0.5, z: 1.95, rot: 90, seat: 0.13 },
    { x: 0.5, z: 2.5, rot: 90, seat: 0.13 },
    { x: 0.5, z: 3.05, rot: 90, seat: 0.13 }
  ],
  counter: [4.75, 5.35, 5.95, 6.55].map(x => ({ x, z: 0.66, rot: 180, seat: 0.3 })),
  window: {
    x0: 1, x1: 4, // the window wall spans tiles 1 to 3 (cafe-scene.js:29)
    spots: [
      { x: 1.3, z: -1.05 }, { x: 2.15, z: -1.35 }, { x: 2.75, z: -1.35 },
      { x: 3.6, z: -1.05 }, { x: 4.35, z: -0.95 }
    ]
  }
};

const TABLES = [
  { x: 3.3, z: 2.55 }, { x: 5.15, z: 2.75 },
  { x: 7.0, z: 2.55 }, { x: 7.85, z: 4.55 }
];
LAYOUT.seats = TABLES.flatMap((t, i) => {
  // F4: table-5 (right of table 3, index 5) moved to (17,9) to avoid table footprint
  const rightOffset = (i === 2) ? 0.93 : 0.43; // table 3: extra offset for right seat
  // `chair`: where the sitter sits, on the chairCushion's centre (cafe-scene.js:45, t.x ∓ 0.47)
  return [
    { x: t.x - 0.43, z: t.z, rot: 90, seat: 0.17, chair: { x: t.x - 0.47, z: t.z } },
    { x: t.x + rightOffset, z: t.z, rot: 270, seat: 0.17, chair: { x: t.x + 0.47, z: t.z } }
  ];
});

// SET from cafe-scene.js :41-59 (no laptops per R18)
// Walls and floor from :271-273
const W = LAYOUT.room.w, Dp = LAYOUT.room.d;
const WALLS_AND_FLOOR = [];
for (let i = 0; i < W; i++) {
  for (let j = 0; j < Dp; j++) {
    WALLS_AND_FLOOR.push(['floorFull', i, j + 1, 0, { y: -0.05, raw: true }]);
  }
}
for (let i = 0; i < W; i++) {
  // cafe-scene.js:279: the window between x0 and x1, the doorway at 8, and the back wall cut down to backH
  const model = i >= LAYOUT.window.x0 && i < LAYOUT.window.x1 ? 'wallWindow' : i === 8 ? 'wallDoorway' : 'wall';
  WALLS_AND_FLOOR.push([model, i, 0, 0, { scale: [1, LAYOUT.room.backH / LAYOUT.room.wallH, 1], raw: true }]);
}
for (let j = 0; j < Dp; j++) {
  WALLS_AND_FLOOR.push(['wall', 0, j + 1, 90, { raw: true }]);
}

// Street props from cafe-scene.js :301
const STREET_PROPS = [
  ['benchCushion', -1.2, 3.55, 90, { solid: false }],
  ['benchCushion', 8.4, 7.2, 0, { solid: false }],
  ['pottedPlant', 9.5, 6.7, 0, { solid: false, s: 1.3 }],
  ['pottedPlant', -0.6, 6.9, 0, { solid: false, s: 1.3 }]
];

// Furniture from :43-59
const FURNITURE = [
  ['rugRectangle', 1.5, 2.5, 90, { solid: false }],
  ['loungeSofaLong', 0.46, 2.0, 90], ['loungeSofaLong', 0.46, 2.98, 90],
  ['tableCoffee', 1.45, 2.5, 90], ['books', 1.45, 2.42, 30, { y: 0.23, solid: false }],
  ['lampRoundFloor', 0.3, 1.2, 0], ['pottedPlant', 0.32, 3.8, 0], ['bookcaseOpenLow', 0.25, 4.4, 90],
  ...TABLES.flatMap(t => [
    ['table', t.x, t.z, 90],
    ['chairCushion', t.x - 0.47, t.z, 90], ['chairCushion', t.x + 0.47, t.z, 270]
  ]),
  ...[0, 1, 2, 3, 4, 5, 6].map(i => ['kitchenBar', 4.45 + i * 0.43, 0.17, 0]),
  ['kitchenBarEnd', 7.5, 0.17, 0],
  ['kitchenCoffeeMachine', 4.6, 0.13, 0, { y: 0.42, solid: false }],
  ['kitchenBlender', 5.4, 0.12, 0, { y: 0.42, solid: false }],
  ['radio', 6.9, 0.12, 0, { y: 0.42, solid: false }],
  ['plantSmall2', 7.35, 0.12, 0, { y: 0.42, solid: false }],
  ...LAYOUT.counter.map(c => ['stoolBar', c.x, c.z, 0]),
  ['coatRackStanding', 7.85, 0.25, 0], ['trashcan', 7.95, 0.75, 0], ['pottedPlant', 0.32, 0.3, 0],
  ['tableCloth', LAYOUT.myTable.x, LAYOUT.myTable.z, 90],
  ['chair', LAYOUT.myTable.host.x - 0.04, LAYOUT.myTable.z, 90],
  ['chair', LAYOUT.myTable.guest.x + 0.04, LAYOUT.myTable.z, 270],
  ['lampRoundTable', LAYOUT.myTable.x, LAYOUT.myTable.z - 0.1, 0, { y: 0.33, s: 0.8, solid: false }],
  ['rugDoormat', 8.5, 0.3, 0, { solid: false }], ['plantSmall1', 0.3, 5.6, 0],
  ['benchCushion', 2.15, -1.5, 0, { solid: false }], ['benchCushion', 2.75, -1.5, 0, { solid: false }]
];

const SET = [...WALLS_AND_FLOOR, ...FURNITURE, ...STREET_PROPS];

// Build scene models from SET
const sceneModels = {};
for (const [model] of SET) {
  sceneModels[model] = `furniture/${model}.glb`;
}
sceneModels.laptop = 'furniture/laptop.glb'; // for work prop

// Build scene.shapes from cafe-scene.js :283-300 (pavement, kerbs, roads, ground, trees, lamps)
const shapes = [
  // The street behind: pavement, kerb, road, and its lamp post (cafe-scene.js:276-282)
  { kind: 'box', size: { w: 11.5, h: 0.05, d: 2.0 }, color: '#cfc8ba', position: { x: 4.9, y: -0.025, z: -1.05 } },
  { kind: 'box', size: { w: 11.5, h: 0.07, d: 0.08 }, color: '#8e8c86', position: { x: 4.9, y: -0.015, z: -2.09 } },
  { kind: 'box', size: { w: 11.5, h: 0.04, d: 1.2 }, color: '#6d6b66', position: { x: 4.9, y: -0.07, z: -2.73 } },
  { kind: 'cylinder', size: { w: 0.06, h: 1.3 }, color: '#3b3f4a', position: { x: 5.6, y: 0.65, z: -1.95 } },
  { kind: 'sphere', size: { w: 0.16 }, color: '#ffe9b8', glow: true, position: { x: 5.6, y: 1.33, z: -1.95 } },
  // The front lip, so the set reads as a set (cafe-scene.js:306-307)
  { kind: 'box', size: { w: LAYOUT.room.w + 0.1, h: 0.22, d: 0.12 }, color: '#5a3622', position: { x: LAYOUT.room.w / 2, y: -0.11, z: LAYOUT.room.d + 0.06 } },
  // The front road's centre line (cafe-scene.js:296)
  // The café's sign over the counter and the chalkboard menu on the left wall, behind the couch lamp (cafe-scene.js:306-318)
  {
    kind: 'sign', style: 'sign', size: { w: 2.3, h: 0.3 }, color: '#7A4A2E', edge: '#5E3720', ink: '#F6E3BF', textFrom: 'copy.place',
    lines: ['C O F F E E  ·  C A K E  ·  G O O D   C O M P A N Y'], position: { x: 6.05, y: 0.62, z: 0.025 }
  },
  {
    kind: 'sign', style: 'chalkboard', size: { w: 0.62, h: 0.62 }, color: '#2D3532', edge: '#6B4129', ink: '#F1ECE0',
    lines: ['Today', 'Flat white lie\t3.50', 'Conflict muffin\t2.75', 'Rubber-duck latte\t4.25', 'Decaf (but why?)\t3.00', 'ask about our refactor scones'],
    position: { x: 0.03, y: 0.75, z: 1.5 }, rotation: { y: 90 }
  },
  ...Array.from({ length: 20 }, (_, n) => ({ kind: 'box', size: { w: 0.5, h: 0.01, d: 0.06 }, color: '#e9e2d0', position: { x: Math.round((-6 + n * 1.1) * 10) / 10, y: -0.035, z: 9.0 } })),
  // Ground under everything
  { kind: 'box', size: { w: 40, h: 0.04, d: 40 }, color: '#c2b9a8', position: { x: 4.5, y: -0.08, z: 3 } },
  // Roads
  { kind: 'box', size: { w: 2.2, h: 0.04, d: 40 }, color: '#6d6b66', position: { x: -3.1, y: -0.06, z: 3 } },
  { kind: 'box', size: { w: 40, h: 0.04, d: 2.2 }, color: '#6d6b66', position: { x: 4.5, y: -0.06, z: 9.0 } },
  // Kerbs
  { kind: 'box', size: { w: 0.08, h: 0.07, d: 40 }, color: '#8e8c86', position: { x: -1.98, y: -0.03, z: 3 } },
  { kind: 'box', size: { w: 40, h: 0.07, d: 0.08 }, color: '#8e8c86', position: { x: 4.5, y: -0.03, z: 7.88 } },
  // Trees: trunks (cylinders) and faceted canopies, the design's 20-face icosahedrons (cafe-scene.js:289-294)
  { kind: 'cylinder', size: { w: 0.1, h: 0.7 }, color: '#6b4a33', position: { x: -1.1, y: 0.35, z: 1.2 } },
  { kind: 'sphere', size: { w: 0.84 }, color: '#6f9a55', facets: true, position: { x: -1.1, y: 0.95, z: 1.2 } },
  { kind: 'cylinder', size: { w: 0.11, h: 0.77 }, color: '#6b4a33', position: { x: -1.15, y: 0.385, z: 4.4 } },
  { kind: 'sphere', size: { w: 0.924 }, color: '#6f9a55', facets: true, position: { x: -1.15, y: 1.045, z: 4.4 } },
  { kind: 'cylinder', size: { w: 0.095, h: 0.665 }, color: '#6b4a33', position: { x: 1.4, y: 0.3325, z: 7.25 } },
  { kind: 'sphere', size: { w: 0.798 }, color: '#6f9a55', facets: true, position: { x: 1.4, y: 0.9025, z: 7.25 } },
  { kind: 'cylinder', size: { w: 0.1, h: 0.7 }, color: '#6b4a33', position: { x: 6.6, y: 0.35, z: 7.3 } },
  { kind: 'sphere', size: { w: 0.84 }, color: '#6f9a55', facets: true, position: { x: 6.6, y: 0.95, z: 7.3 } },
  { kind: 'cylinder', size: { w: 0.105, h: 0.735 }, color: '#6b4a33', position: { x: 10.3, y: 0.3675, z: 5.6 } },
  { kind: 'sphere', size: { w: 0.882 }, color: '#6f9a55', facets: true, position: { x: 10.3, y: 0.9975, z: 5.6 } },
  { kind: 'cylinder', size: { w: 0.09, h: 0.63 }, color: '#6b4a33', position: { x: 10.4, y: 0.315, z: 1.9 } },
  { kind: 'sphere', size: { w: 0.756 }, color: '#6f9a55', facets: true, position: { x: 10.4, y: 0.855, z: 1.9 } },
  // Lamp posts and their round bulbs, unlit so they read as lit globes in dark (cafe-scene.js:296-300, DA13)
  { kind: 'cylinder', size: { w: 0.06, h: 1.3 }, color: '#3b3f4a', position: { x: -1.25, y: 0.65, z: 2.8 } },
  { kind: 'sphere', size: { w: 0.16 }, color: '#ffe9b8', glow: true, position: { x: -1.25, y: 1.33, z: 2.8 } },
  { kind: 'cylinder', size: { w: 0.06, h: 1.3 }, color: '#3b3f4a', position: { x: 4.0, y: 0.65, z: 7.35 } },
  { kind: 'sphere', size: { w: 0.16 }, color: '#ffe9b8', glow: true, position: { x: 4.0, y: 1.33, z: 7.35 } },
  { kind: 'cylinder', size: { w: 0.06, h: 1.3 }, color: '#3b3f4a', position: { x: 10.1, y: 0.65, z: 3.7 } },
  { kind: 'sphere', size: { w: 0.16 }, color: '#ffe9b8', glow: true, position: { x: 10.1, y: 1.33, z: 3.7 } }
];

// Build placements with `at` for exact world positions
const placements = SET.map(([model, x, z, rot, opts = {}]) => {
  const p = {
    model,
    cell: cellAt(x, z),
    rot: norm(rot),
    at: { x, z }
  };
  if (opts.y !== undefined) p.y = opts.y;
  if (opts.s !== undefined) p.scale = opts.s;
  if (opts.scale !== undefined) p.scale = opts.scale;
  if (opts.solid === false) p.footprint = [];
  if (opts.raw) p.anchor = 'origin'; // placeRaw (cafe-scene.js:262): the kit's corner origin at `at`, not the centre
  // Floors are walkable surfaces, not obstacles
  if (model === 'floorFull') {
    p.footprint = [];
  }
  // Stools and chairs are shared spaces, not obstacles
  if (model === 'stoolBar' || model === 'chair' || model === 'chairCushion') {
    p.footprint = [];
  }
  // Walls keep their footprints (blocking)
  // Tables keep their footprints (F4)
  return p;
});

// Build nav.blocked (walls only; footprints added by navGrid)
const blocked = new Array(24 * 16).fill(0);
// Back wall (z=0 in world = z=4 in grid), doorway at x 8-9 open
for (let x = 0; x < 24; x++) {
  if (x < 18 || x >= 20) blocked[4 * 24 + x] = 1; // row z=4, skip x=18,19 (door)
}
// Left wall (x=0 in world = x=2 in grid)
for (let z = 4; z < 16; z++) {
  blocked[z * 24 + 2] = 1;
}
// Right side: block columns 20-23, rows 4-15 (F9: cafe-scene.js:332, x > 9.15)
for (let x = 20; x < 24; x++) {
  for (let z = 4; z < 16; z++) {
    blocked[z * 24 + x] = 1;
  }
}

// Build spots
const r2 = (v) => Math.round(v * 100) / 100;
// Adjust spots for adjacency (4.2 requirement) while staying within 2 of mockup (DA1)
// Mockup: player (4,14), guest (6,14), queue[0] (6,12)
// Adjusted: player (5,13), guest (6,13), queue[0] (5,12)
// All within 2 of mockup and player-guest, player-queue[0] are adjacent
const playerCell = { x: 5, z: 13 };
const guestCell = { x: 6, z: 13 };

// Queue: runs south from (5,12), adjacent to player and within 2 of mockup
const queueSpots = [];
for (let i = 0; i < 8; i++) {
  queueSpots.push({ x: 5, z: 12 - i });
}

const spots = {
  door: {
    inside: cellAt(LAYOUT.door.x, LAYOUT.door.z),
    outside: cellAt(LAYOUT.door.x + 1.7, LAYOUT.door.z - 1.65)
  },
  queue: queueSpots,
  // Each seat's `at` is where its sitter sits, in world metres (ruling [T2.7]), so they sit ON the chair, not on the
  // 0.5 m cell's centre: your table's chairs (cafe-scene.js:55, host.x - 0.04 and guest.x + 0.04), the couch's
  // places (:35), the bar stools (:53, at the counter spots) and the tables' chairCushions (:45)
  myTable: {
    player: { ...playerCell, id: 'player', area: 'table', face: 'east', y: 0.17, at: { x: r2(LAYOUT.myTable.host.x - 0.04), z: LAYOUT.myTable.z } },
    guest: { ...guestCell, id: 'guest', area: 'table', face: 'west', y: 0.17, at: { x: r2(LAYOUT.myTable.guest.x + 0.04), z: LAYOUT.myTable.z } }
  },
  seats: [
    ...LAYOUT.couch.map((s, i) => ({ ...cellAt(s.x, s.z), id: `couch-${i}`, area: 'couch', face: rotToDir(s.rot), y: s.seat, at: { x: s.x, z: s.z } })),
    ...LAYOUT.counter.map((s, i) => ({ ...cellAt(s.x, s.z), id: `counter-${i}`, area: 'counter', face: rotToDir(s.rot), y: s.seat, at: { x: s.x, z: s.z } })),
    ...LAYOUT.seats.map((s, i) => ({ ...cellAt(s.x, s.z), id: `table-${i}`, area: 'table', face: rotToDir(s.rot), y: s.seat, at: { x: r2(s.chair.x), z: s.chair.z } }))
  ],
  // F5: Standing spots inside the room, row 5+ (not on street)
  standing: [
    { x: 4, z: 6 }, { x: 4, z: 7 }, { x: 7, z: 6 }, { x: 8, z: 7 }
  ],
  outside: LAYOUT.window.spots.slice(0, 5).map(s => cellAt(s.x, s.z)),
  noticeboard: { x: 19, z: 5 } // Near door but not same cell
};

// Camera from LAYOUT.camera and cafe-scene.js :208-217
// F6: Frame computed from fitCamera (review finding states: about 11.81 × 6.81)
const tgtX = LAYOUT.room.w / 2, tgtY = 0, tgtZ = LAYOUT.room.d / 2;
const frameW = 11.81;
const frameH = 6.81;
// The fitted frame's centre isn't the look-at point: fitCamera centres on the projected bounds, which sit
// (0.3296, 0.4612) m right of and above it in view space. The theme's target is that centre, moved along the
// camera's right and up axes, so the scene can fit `frame` around `target` (orthographic: the same view).
const D2R = Math.PI / 180, cy = Math.cos(LAYOUT.camera.yaw * D2R), sy = Math.sin(LAYOUT.camera.yaw * D2R);
const cp = Math.cos(LAYOUT.camera.pitch * D2R), sp = Math.sin(LAYOUT.camera.pitch * D2R);
const VIEW_CX = 0.3296, VIEW_CY = 0.4612;
const r3 = (v) => Math.round(v * 1000) / 1000;
const centre = {
  x: r3(tgtX + cy * VIEW_CX - sp * sy * VIEW_CY),
  y: r3(tgtY + cp * VIEW_CY),
  z: r3(tgtZ - sy * VIEW_CX - sp * cy * VIEW_CY)
};

const camera = {
  kind: 'orthographic',
  yaw: LAYOUT.camera.yaw,
  pitch: LAYOUT.camera.pitch,
  target: centre,
  frame: { w: frameW, h: frameH },
  follow: {
    frame: { w: frameW * LAYOUT.camera.followZoom, h: frameH * LAYOUT.camera.followZoom },
    deadZone: 0.5
  }
};

// Lighting from cafe-scene.js :176-198 (DA13)
// Sun direction: normalized FROM target TO light position
const sunPos = { x: -3, y: 9, z: 6 };
const sunDx = sunPos.x - tgtX, sunDy = sunPos.y - tgtY, sunDz = sunPos.z - tgtZ;
const sunLen = Math.sqrt(sunDx * sunDx + sunDy * sunDy + sunDz * sunDz);
const sunDir = { x: sunDx / sunLen, y: sunDy / sunLen, z: sunDz / sunLen };

const lighting = {
  ambient: { color: '#fff3e0', intensity: 2.0, ground: '#7a5a42' },
  sun: { color: '#ffe9c8', intensity: 1.8, dir: sunDir },
  blobShadows: true,
  lamps: [
    { pos: { x: 0.35, y: 0.95, z: 1.2 }, color: '#ffb066', intensity: 0.25 },
    { pos: { x: LAYOUT.myTable.x, y: 0.95, z: LAYOUT.myTable.z }, color: '#ffb066', intensity: 0.25 },
    { pos: { x: 5.2, y: 0.95, z: 2.6 }, color: '#ffb066', intensity: 0.25 },
    { pos: { x: 7.6, y: 0.95, z: 1.2 }, color: '#ffb066', intensity: 0.25 },
    { pos: { x: 5.6, y: 1.3, z: -1.8 }, color: '#ffd28a', intensity: 0 }
  ],
  glass: { color: '#bfe3f2', opacity: 0.18 },
  dark: {
    ambient: { color: '#8f8fb8', intensity: 0.55, ground: '#3a2a20' },
    sun: { color: '#9fb0ff', intensity: 0.35 },
    lamps: [
      { pos: { x: 0.35, y: 0.95, z: 1.2 }, color: '#ffb066', intensity: 2.6 },
      { pos: { x: LAYOUT.myTable.x, y: 0.95, z: LAYOUT.myTable.z }, color: '#ffb066', intensity: 2.6 },
      { pos: { x: 5.2, y: 0.95, z: 2.6 }, color: '#ffb066', intensity: 2.6 },
      { pos: { x: 7.6, y: 0.95, z: 1.2 }, color: '#ffb066', intensity: 2.6 },
      { pos: { x: 5.6, y: 1.3, z: -1.8 }, color: '#ffd28a', intensity: 2.2 }
    ],
    glass: { color: '#22305a', opacity: 0.18 }
  }
};

// Cast from CAFE_CAST - transform to spec format
const basesList = CAFE_CAST.playerOptions.bases; // [['female-a', 'Bun, purple top'], ...]
const names = ['Hazel', 'Mei', 'Lena', 'Ines', 'Clara', 'Ruby', 'Felix', 'Bruno', 'Sal', 'Kenji', 'Otis', 'Milo', 'Jo'];
const models = {};
basesList.forEach(([base, label], i) => {
  models[base] = {
    file: `characters/character-${base}.glb`,
    label: `${names[i]}: ${label.toLowerCase()}`
  };
});

const palettes = CAFE_CAST.playerOptions.palettes;
// F8: Use all 15 colors from C for bottom and shoes (not just the patron subset)
const allClothes = Object.keys(C).filter(k => k !== 'host').map(k => ({ name: k, hex: C[k] }));

const swatches = {
  skin: palettes.skin.map((hex, i) => ({
    name: i === 0 ? 'tone 1 (lightest)' : i === 8 ? 'tone 9 (deepest)' : `tone ${i + 1}`,
    hex
  })),
  hair: [
    { name: 'black', hex: '#2A1D18' },
    { name: 'dark brown', hex: '#4A3024' },
    { name: 'brown', hex: '#7A4A2A' },
    { name: 'copper', hex: '#A8642F' },
    { name: 'blonde', hex: '#D9A35B' },
    { name: 'grey', hex: '#BDB6AE' },
    { name: 'auburn', hex: '#8C3B2E' },
    { name: 'silver', hex: '#C9C3BC' }
  ],
  // The theme player's own top (C.host, characters.js:77), named so the form names it (ruling [T2.7]). "deep teal", as
  // C already has a "teal" (#2F8A82), and two radios both named "Top: teal" couldn't be told apart
  top: [...allClothes, { name: 'deep teal', hex: C.host }],
  bottom: allClothes,
  shoes: allClothes,
  sleeves: allClothes,
  hat: allClothes
};

// F7: Add wheelchair to accessories
const accessories = {
  glasses: { file: 'characters/aid-glasses.glb', pos: [0, 0.112, 0.13] },
  sunglasses: { file: 'characters/aid-sunglasses.glb', pos: [0, 0.112, 0.13] },
  hearing: { file: 'characters/aid_hearing.glb', pos: [-0.215, 0.07, 0.0] },
  wheelchair: { file: 'characters/wheelchair.glb', pos: [0, 0, 0] }
};

// Helper to strip "./cafe/assets/" prefix from model paths
function stripPrefix(path) {
  return path.replace(/^\.\/cafe\/assets\//, '');
}

// Transform regulars to match CastMember type
// F3: model should be the base key (look.base), not the file path
const regulars = CAFE_CAST.regulars.map(r => {
  // Extract base from model path: './cafe/assets/characters/character-{base}.glb' -> '{base}'
  const modelPath = r.model || '';
  const match = modelPath.match(/character-([^.]+)\.glb$/);
  const base = match ? match[1] : stripPrefix(modelPath);

  return {
    id: r.id,
    name: r.name,
    personality: r.personality,
    voice: r.voice,
    model: base,
    variant: {
      swaps: r.variant.swaps,
      ...(r.variant.accessories && { accessories: r.variant.accessories }),
      ...(r.variant.wheelchair && { wheelchair: true })
    },
    scale: r.scale,
    ...(r.role && { role: r.role }),
    ...(r.habit && { habit: r.habit }),
    ...(r.clips && { clips: r.clips }),
    ...(r.samples && { samples: r.samples })
  };
});

// Transform player
const playerModelPath = CAFE_CAST.player.model || '';
const playerMatch = playerModelPath.match(/character-([^.]+)\.glb$/);
const playerBase = playerMatch ? playerMatch[1] : stripPrefix(playerModelPath);

const player = {
  id: CAFE_CAST.player.id,
  name: CAFE_CAST.player.name,
  model: playerBase,
  variant: {
    swaps: CAFE_CAST.player.variant.swaps,
    ...(CAFE_CAST.player.variant.accessories && { accessories: CAFE_CAST.player.variant.accessories }),
    ...(CAFE_CAST.player.variant.wheelchair && { wheelchair: true })
  },
  scale: CAFE_CAST.player.scale,
  ...(CAFE_CAST.player.role && { role: CAFE_CAST.player.role }),
  ...(CAFE_CAST.player.habit && { habit: CAFE_CAST.player.habit })
};

// Get patron data from characters.js (already extracted above with IIFE injection)
// F1: These are now guaranteed to exist and be non-empty
const patrons = {
  models: POOL,
  names: NAMES,
  scale: [0.94, 1.04],
  colours: {
    skin: SKIN,
    hair: HAIR.filter((h, i, arr) => arr.indexOf(h) === i), // unique
    top: Object.keys(C).filter(k => k !== 'host').map(k => C[k]),
    bottom: Object.keys(C).filter(k => k !== 'host').map(k => C[k]),
    shoes: Object.keys(C).filter(k => k !== 'host').map(k => C[k]),
    sleeves: Object.keys(C).filter(k => k !== 'host').map(k => C[k]),
    hat: Object.keys(C).filter(k => k !== 'host').map(k => C[k])
  }
};

const clips = {
  idle: 'idle',
  walk: 'walk',
  sit: 'sit',
  work: { clip: 'sit', prop: 'laptop' },
  wave: 'emote-yes'
};

const wheelchairClips = {
  idle: 'wheelchair-sit',
  walk: 'wheelchair-move-forward',
  sit: 'wheelchair-sit',
  work: { clip: 'wheelchair-sit', prop: 'laptop' },
  wave: 'wheelchair-look-right'
};

const cast = {
  models,
  slots: CAFE_CAST.slots,
  swatches,
  accessories,
  regulars,
  player,
  patrons,
  clips,
  wheelchairClips
};

// Credits from assets/ files
const assetsDir = path.join(root, 'src/renderer/cafe/themes/corner-cafe/assets');
function walkAssets(dir, prefix = '') {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...walkAssets(path.join(dir, entry.name), rel));
    } else if (!entry.name.endsWith('License.txt')) {
      files.push(rel);
    }
  }
  return files;
}

const characterFiles = walkAssets(path.join(assetsDir, 'characters'), 'characters');
const furnitureFiles = walkAssets(path.join(assetsDir, 'furniture'), 'furniture');
const soundFiles = walkAssets(path.join(assetsDir, 'sounds'), 'sounds').filter(f => f.endsWith('.ogg'));

const credits = [
  {
    title: 'Mini Characters (2.0)',
    author: 'Kenney',
    source: 'https://kenney.nl/assets/mini-characters',
    licence: 'CC0-1.0',
    version: '2.0',
    files: characterFiles.sort()
  },
  {
    title: 'Furniture Kit (2.0)',
    author: 'Kenney',
    source: 'https://kenney.nl/assets/furniture-kit',
    licence: 'CC0-1.0',
    version: '2.0',
    files: furnitureFiles.sort()
  },
  {
    title: 'Switchboard Café Sounds',
    author: 'Switchboard',
    source: 'scripts/cafe-sounds.sh',
    licence: 'CC0-1.0',
    files: soundFiles.sort()
  }
];

// Build theme
const theme = {
  manifest: {
    id: 'corner-cafe',
    name: 'Corner Café',
    version: '1.0.0',
    api: 1
  },
  scene: {
    models: sceneModels,
    place: placements,
    background: { light: '#E9D2B4', dark: '#1A1612' },
    shapes
  },
  nav: {
    cols: 24,
    rows: 16,
    cell: 0.5,
    origin: { x: -1, z: -2 },
    blocked
  },
  spots,
  camera,
  lighting,
  cast,
  copy: {
    place: 'Corner Café',
    line: 'the line',
    table: 'your table',
    outside: 'outside',
    moreInside: '+{n} more inside',
    moreInLine: '+{n} more in line',
    thanks: ["Cheers!", "You're a star."],
    bye: 'See you in a bit'
  },
  credits,
  sounds: {
    door: 'sounds/door.ogg',
    bell: 'sounds/bell.ogg',
    blip: 'sounds/blip.ogg',
    thanks: 'sounds/thanks.ogg'
  },
  reducedMotion: {
    still: []
  }
};

// Write theme.json
const outPath = path.join(root, 'src/renderer/cafe/themes/corner-cafe/theme.json');
fs.writeFileSync(outPath, JSON.stringify(theme, null, 2) + '\n');
console.log(`Generated ${outPath}`);
