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

// Load characters.js in a VM context to extract CAFE_CAST
const charactersJs = fs.readFileSync(path.join(root, 'docs/designs/cafe/characters.js'), 'utf-8');
const context = { window: {} };
vm.createContext(context);
vm.runInContext(charactersJs, context);
const CAFE_CAST = context.window.CAFE_CAST;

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
LAYOUT.seats = TABLES.flatMap(t => [
  { x: t.x - 0.43, z: t.z, rot: 90, seat: 0.17 },
  { x: t.x + 0.43, z: t.z, rot: 270, seat: 0.17 }
]);

// SET from cafe-scene.js :43-59 (no laptops per R18)
const SET = [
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

// Build scene models from SET
const sceneModels = {};
for (const [model] of SET) {
  sceneModels[model] = `furniture/${model}.glb`;
}
sceneModels.laptop = 'furniture/laptop.glb'; // for work prop

// Build placements
const placements = SET.map(([model, x, z, rot, opts = {}]) => {
  const p = {
    model,
    cell: cellAt(x, z),
    rot: norm(rot)
  };
  if (opts.y !== undefined) p.y = opts.y;
  if (opts.s !== undefined) p.scale = opts.s;
  if (opts.solid === false) p.footprint = [];
  // Stools, chairs, and tables are shared spaces, not obstacles
  // Tables are like rugs - people sit at them, not blocked by them
  if (model === 'stoolBar' || model === 'chair' || model === 'chairCushion' || model === 'table' || model === 'tableCloth' || model === 'tableCoffee') {
    p.footprint = [];
  }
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

// Build spots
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
  myTable: {
    player: { ...playerCell, id: 'player', area: 'table', face: 'east', y: 0.17 },
    guest: { ...guestCell, id: 'guest', area: 'table', face: 'west', y: 0.17 }
  },
  seats: [
    ...LAYOUT.couch.map((s, i) => ({ ...cellAt(s.x, s.z), id: `couch-${i}`, area: 'couch', face: rotToDir(s.rot), y: s.seat })),
    ...LAYOUT.counter.map((s, i) => ({ ...cellAt(s.x, s.z), id: `counter-${i}`, area: 'counter', face: rotToDir(s.rot), y: s.seat })),
    ...LAYOUT.seats.map((s, i) => ({ ...cellAt(s.x, s.z), id: `table-${i}`, area: 'table', face: rotToDir(s.rot), y: s.seat }))
  ],
  standing: [
    { x: 3, z: 2 }, { x: 4, z: 2 }, { x: 3, z: 3 }, { x: 4, z: 3 }
  ],
  outside: LAYOUT.window.spots.slice(0, 5).map(s => cellAt(s.x, s.z)),
  noticeboard: { x: 19, z: 5 } // Near door but not same cell
};

// Camera from LAYOUT.camera and cafe-scene.js :208-217
const camera = {
  kind: 'orthographic',
  yaw: LAYOUT.camera.yaw,
  pitch: LAYOUT.camera.pitch,
  target: { x: LAYOUT.room.w / 2, y: 0, z: LAYOUT.room.d / 2 },
  frame: { w: 12.3, h: 8.5 },
  follow: {
    frame: { w: 12.3 * LAYOUT.camera.followZoom, h: 8.5 * LAYOUT.camera.followZoom },
    deadZone: 0.5
  }
};

// Lighting from cafe-scene.js :176-198 (DA13)
const lighting = {
  ambient: { color: '#fff3e0', intensity: 2.0 },
  sun: { color: '#ffe9c8', intensity: 1.8, dir: { x: -3, y: 9, z: 6 } },
  blobShadows: true,
  lamps: [
    { pos: { x: 0.35, y: 0.95, z: 1.2 }, color: '#ffb066', intensity: 0.25 },
    { pos: { x: LAYOUT.myTable.x, y: 0.95, z: LAYOUT.myTable.z }, color: '#ffb066', intensity: 0.25 },
    { pos: { x: 5.2, y: 0.95, z: 2.6 }, color: '#ffb066', intensity: 0.25 },
    { pos: { x: 7.6, y: 0.95, z: 1.2 }, color: '#ffb066', intensity: 0.25 },
    { pos: { x: 5.6, y: 1.3, z: -1.8 }, color: '#ffd28a', intensity: 0 }
  ],
  glass: { color: '#bfe3f2', opacity: 0.18 }
};

// Cast from CAFE_CAST - transform to spec format
const basesList = CAFE_CAST.playerOptions.bases; // [['female-a', 'Bun, purple top'], ...]
const models = {};
basesList.forEach(([base, label], i) => {
  models[base] = {
    file: `characters/character-${base}.glb`,
    label: `Model ${i + 1}: ${label.toLowerCase()}`
  };
});

const palettes = CAFE_CAST.playerOptions.palettes;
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
  top: [
    { name: 'terracotta', hex: '#C8553D' }, { name: 'mustard', hex: '#E0A43A' },
    { name: 'teal', hex: '#2F8A82' }, { name: 'cream', hex: '#F3E7D3' },
    { name: 'espresso', hex: '#5A3E2E' }, { name: 'sage', hex: '#8FAE7E' },
    { name: 'plum', hex: '#7A4B6B' }, { name: 'denim', hex: '#4F6D8F' },
    { name: 'rose', hex: '#E39A8E' }, { name: 'camel', hex: '#C68A4E' },
    { name: 'charcoal', hex: '#45403F' }, { name: 'sky', hex: '#8DB7CF' },
    { name: 'berry', hex: '#A63D5A' }, { name: 'olive', hex: '#7C8640' },
    { name: 'café teal', hex: '#0E7C74' }
  ],
  bottom: [
    { name: 'denim', hex: '#4F6D8F' }, { name: 'espresso', hex: '#5A3E2E' },
    { name: 'charcoal', hex: '#45403F' }, { name: 'olive', hex: '#7C8640' },
    { name: 'camel', hex: '#C68A4E' }, { name: 'plum', hex: '#7A4B6B' }
  ],
  shoes: [
    { name: 'espresso', hex: '#5A3E2E' }, { name: 'cream', hex: '#F3E7D3' },
    { name: 'terracotta', hex: '#C8553D' }, { name: 'charcoal', hex: '#45403F' }
  ],
  sleeves: [
    { name: 'terracotta', hex: '#C8553D' }, { name: 'mustard', hex: '#E0A43A' },
    { name: 'teal', hex: '#2F8A82' }, { name: 'cream', hex: '#F3E7D3' },
    { name: 'espresso', hex: '#5A3E2E' }, { name: 'sage', hex: '#8FAE7E' },
    { name: 'plum', hex: '#7A4B6B' }, { name: 'denim', hex: '#4F6D8F' },
    { name: 'rose', hex: '#E39A8E' }, { name: 'camel', hex: '#C68A4E' },
    { name: 'charcoal', hex: '#45403F' }, { name: 'sky', hex: '#8DB7CF' },
    { name: 'berry', hex: '#A63D5A' }, { name: 'olive', hex: '#7C8640' },
    { name: 'café teal', hex: '#0E7C74' }
  ],
  hat: [
    { name: 'terracotta', hex: '#C8553D' }, { name: 'mustard', hex: '#E0A43A' },
    { name: 'teal', hex: '#2F8A82' }, { name: 'cream', hex: '#F3E7D3' },
    { name: 'espresso', hex: '#5A3E2E' }, { name: 'sage', hex: '#8FAE7E' },
    { name: 'plum', hex: '#7A4B6B' }, { name: 'denim', hex: '#4F6D8F' },
    { name: 'rose', hex: '#E39A8E' }, { name: 'camel', hex: '#C68A4E' },
    { name: 'charcoal', hex: '#45403F' }, { name: 'sky', hex: '#8DB7CF' },
    { name: 'berry', hex: '#A63D5A' }, { name: 'olive', hex: '#7C8640' },
    { name: 'café teal', hex: '#0E7C74' }
  ]
};

const accessories = {
  glasses: { file: 'characters/aid-glasses.glb', pos: [0, 0.112, 0.13] },
  sunglasses: { file: 'characters/aid-sunglasses.glb', pos: [0, 0.112, 0.13] },
  hearing: { file: 'characters/aid_hearing.glb', pos: [-0.215, 0.07, 0.0] }
};

// Helper to strip "./cafe/assets/" prefix from model paths
function stripPrefix(path) {
  return path.replace(/^\.\/cafe\/assets\//, '');
}

// Transform regulars to match CastMember type
const regulars = CAFE_CAST.regulars.map(r => ({
  id: r.id,
  name: r.name,
  personality: r.personality,
  voice: r.voice,
  model: stripPrefix(r.model),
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
}));

// Transform player
const player = {
  id: CAFE_CAST.player.id,
  name: CAFE_CAST.player.name,
  model: stripPrefix(CAFE_CAST.player.model),
  variant: {
    swaps: CAFE_CAST.player.variant.swaps,
    ...(CAFE_CAST.player.variant.accessories && { accessories: CAFE_CAST.player.variant.accessories }),
    ...(CAFE_CAST.player.variant.wheelchair && { wheelchair: true })
  },
  scale: CAFE_CAST.player.scale
};

// Get patron data from characters.js context (POOL, NAMES, etc.)
const patronModels = context.POOL || [
  'female-a', 'female-b', 'female-c', 'female-d', 'female-e', 'female-f',
  'male-a', 'male-b', 'male-c', 'male-e', 'male-f', 'worker'
];
const patronNames = context.NAMES || [];
const C = context.C || {};
const SKIN = context.SKIN || [];
const HAIR = context.HAIR || [];

const patrons = {
  models: patronModels,
  names: patronNames,
  scale: [0.94, 1.04],
  colours: {
    skin: SKIN,
    hair: HAIR.filter((h, i, arr) => arr.indexOf(h) === i), // unique
    top: Object.keys(C).filter(k => k !== 'host').map(k => C[k]),
    bottom: [C.denim, C.espresso, C.charcoal, C.olive, C.camel, C.plum],
    shoes: [C.espresso, C.cream, C.terracotta, C.charcoal],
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
    background: { light: '#E9D2B4', dark: '#1A1612' }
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
  }
};

// Write theme.json
const outPath = path.join(root, 'src/renderer/cafe/themes/corner-cafe/theme.json');
fs.writeFileSync(outPath, JSON.stringify(theme, null, 2) + '\n');
console.log(`Generated ${outPath}`);
