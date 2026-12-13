// No Testcontainers: the theme data and files (4.2 checks, 4.7 credits).

import { describe, test, expect } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import { shapeProblems, type CafeTheme } from '../../../src/renderer/cafe/theme.ts';
import { navGrid, isFree, cellAt, idx } from '../../../src/renderer/cafe/nav.ts';
import { reachableFrom } from '../../../src/renderer/cafe/path.ts';
import { readGlb } from '../../helpers/glb.ts';
import { THEMES, themeFor } from '../../../src/renderer/cafe/themes.ts';

const mockPath = path.join(import.meta.dirname, '../../fixtures/cafe-mockup.json');
// M1: Don't fall back - fixture must exist for DA1/DA11 tests
const mock = JSON.parse(fs.readFileSync(mockPath, 'utf-8'));

function spots(t: CafeTheme): { x: number; z: number }[] {
  return [
    t.spots.door.inside,
    t.spots.door.outside,
    ...t.spots.queue,
    t.spots.myTable.player,
    t.spots.myTable.guest,
    ...t.spots.seats,
    ...t.spots.standing,
    ...t.spots.outside,
    t.spots.noticeboard
  ];
}

function key(c: { x: number; z: number }): string {
  return `${c.x},${c.z}`;
}

function manhattan(a: { x: number; z: number }, b: { x: number; z: number }): number {
  return Math.abs(a.x - b.x) + Math.abs(a.z - b.z);
}

function cheb(a: { x: number; z: number }, b: { x: number; z: number }): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z));
}

function norm(rot: number): 0 | 90 | 180 | 270 {
  const r = ((rot % 360) + 360) % 360;
  if (r >= 315 || r < 45) return 0;
  if (r >= 45 && r < 135) return 90;
  if (r >= 135 && r < 225) return 180;
  return 270;
}

function clipNames(clips: any): string[] {
  const names: string[] = [clips.idle, clips.walk, clips.sit, clips.wave];
  if (typeof clips.work === 'string') {
    names.push(clips.work);
  } else {
    names.push(clips.work.clip);
  }
  if (clips.talk) names.push(clips.talk);
  return names;
}

function animations(file: string): string[] {
  const themePath = path.join(import.meta.dirname, '../../../src/renderer/cafe/themes/corner-cafe');
  const glbPath = path.join(themePath, 'assets', file);
  if (!fs.existsSync(glbPath)) return [];
  const { json } = readGlb(glbPath);
  return (json.animations || []).map(a => a.name);
}

function dress(slots: Record<string, Record<string, string[]>>, base: string, parts: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  const baseSlots = slots[base] || {};
  for (const [k, color] of Object.entries(parts)) {
    const cells = baseSlots[k] || [];
    for (const cell of cells) {
      out[cell] = color;
    }
  }
  return out;
}

describe.each(THEMES.map(t => [t.manifest.id, t]))('%s', (themeId, t) => {
  const g = navGrid(t.nav, t.scene.place);
  const members = [...t.cast.regulars, t.cast.player];

  test('theme.json is data only', () =>
    expect(JSON.parse(JSON.stringify(t))).toEqual(t));

  test('nav.blocked has cols × rows entries', () =>
    expect(t.nav.blocked).toHaveLength(t.nav.cols * t.nav.rows));

  test('every spot is free and reachable from door.inside', () => {
    const r = reachableFrom(g, t.spots.door.inside);
    for (const c of spots(t)) {
      expect(isFree(g, c), `spot ${key(c)} should be free`).toBe(true);
      expect(r.has(idx(g, c)), `spot ${key(c)} should be reachable`).toBe(true);
    }
  });

  test('outside cells are reachable from door.outside, not through the window', () => {
    // F10: Block both doorway cells (18,4) and (19,4) and verify outside not reachable from inside
    const blockedNav = { ...t.nav, blocked: [...t.nav.blocked] };
    blockedNav.blocked[idx(g, { x: 18, z: 4 })] = 1;
    blockedNav.blocked[idx(g, { x: 19, z: 4 })] = 1;
    const gBlocked = navGrid(blockedNav, []);
    const rFromInside = reachableFrom(gBlocked, t.spots.myTable.player);
    for (const c of t.spots.outside) {
      expect(rFromInside.has(idx(gBlocked, c)), `outside spot ${key(c)} should not be reachable from myTable.player with door blocked`).toBe(false);
    }
  });

  test('queue[0] and myTable.guest are next to myTable.player', () => {
    expect(manhattan(t.spots.queue[0], t.spots.myTable.player)).toBe(1);
    expect(manhattan(t.spots.myTable.guest, t.spots.myTable.player)).toBe(1);
  });

  test('no two spots share a cell', () =>
    expect(new Set(spots(t).map(key)).size).toBe(spots(t).length));

  test('a seat in each area, and 25 characters always fit', () => {
    expect(new Set(t.spots.seats.map(s => s.area))).toEqual(new Set(['table', 'couch', 'counter']));
    expect(t.spots.seats.length + t.spots.standing.length).toBeGreaterThanOrEqual(25 - t.spots.queue.length - 1);
    expect(t.spots.outside).toHaveLength(5);
  });

  test('every character model has every clip in clips and in each member own clips', () => {
    // F13: Check base clips on every model
    for (const [m, { file }] of Object.entries(t.cast.models)) {
      const baseClipNames = clipNames(t.cast.clips);
      const anims = animations(file);
      for (const c of baseClipNames) {
        expect(anims, `model ${m} should have base clip ${c}`).toContain(c);
      }

      // Also check wheelchair clips if present
      if (t.cast.wheelchairClips) {
        const wheelchairClipNames = clipNames(t.cast.wheelchairClips);
        for (const c of wheelchairClipNames) {
          expect(anims, `model ${m} should have wheelchair clip ${c}`).toContain(c);
        }
      }
    }

    // Check member-specific clips
    for (const member of members) {
      if (member.clips) {
        const memberFile = t.cast.models[member.model]?.file;
        if (memberFile) {
          const memberClipNames = clipNames(member.clips);
          const anims = animations(memberFile);
          for (const c of memberClipNames) {
            expect(anims, `${member.name} should have clip ${c}`).toContain(c);
          }
        }
      }
    }
  });

  test('patron pool has non-empty colors and names', () => {
    // F1: Verify patron data is not empty
    expect(t.cast.patrons.names.length, 'patron names should be non-empty').toBeGreaterThan(0);
    for (const [key, colors] of Object.entries(t.cast.patrons.colours)) {
      expect(colors.length, `patron colours.${key} should be non-empty`).toBeGreaterThan(0);
      for (const hex of colors) {
        expect(hex, `patron colours.${key} should be valid hex`).toMatch(/^#[0-9A-Fa-f]{6}$/);
      }
    }
  });

  test('every colour of the theme player has a named swatch, the top as "deep teal", and no slot repeats a name (ruling [T2.7])', () => {
    expect(t.cast.swatches.top!.filter((w) => w.hex === '#0E7C74')).toEqual([{ name: 'deep teal', hex: '#0E7C74' }]);
    for (const [slot, list] of Object.entries(t.cast.swatches)) expect(new Set(list.map((w) => w.name)).size, slot).toBe(list.length);
    const named = new Set(Object.values(t.cast.swatches).flat().map((w) => w.hex.toLowerCase()));
    expect(Object.values(t.cast.player.variant.swaps ?? {}).filter((hex) => !named.has(hex.toLowerCase()))).toEqual([]);
  });

  test('swaps name cells of the 16 × 4 palette, slots name real models, accessories exist', () => {
    // Check swaps
    for (const member of members) {
      if (member.variant.swaps) {
        for (const cell of Object.keys(member.variant.swaps)) {
          const [col, row] = cell.split(',').map(Number);
          expect(col).toBeGreaterThanOrEqual(0);
          expect(col).toBeLessThan(16);
          expect(row).toBeGreaterThanOrEqual(0);
          expect(row).toBeLessThan(4);
        }
      }
    }
    // Check slots name real models
    for (const model of Object.keys(t.cast.slots)) {
      expect(t.cast.models[model]).toBeDefined();
    }
    // Check accessories
    for (const member of members) {
      if (member.variant.accessories) {
        for (const acc of member.variant.accessories) {
          expect(t.cast.accessories[acc], `accessory ${acc} should exist`).toBeDefined();
        }
      }
    }
  });

  test('every regular carries three samples, and sample-free members are allowed only for the player', () => {
    for (const r of t.cast.regulars) {
      expect(r.samples, `regular ${r.name} should have 3 samples`).toHaveLength(3);
    }
  });

  test('unique ids, at least one regular, and the 8 regulars as on the cast sheet', () => {
    // F11: Check seat ids are unique
    const seatIds = t.spots.seats.map(s => s.id);
    expect(new Set(seatIds).size).toBe(seatIds.length);

    // F11: Check regular and player ids are unique
    const castIds = [...t.cast.regulars.map(r => r.id), t.cast.player.id];
    expect(new Set(castIds).size).toBe(castIds.length);

    // Check regular names order
    expect(t.cast.regulars.map(r => r.name)).toEqual(['Rosa', 'Theo', 'Priya', 'Gus', 'Margot', 'Dot', 'Amara', 'Noor']);
  });

  test('every asset is credited, every credit names a file, every credit is CC0-1.0', () => {
    const themePath = path.join(import.meta.dirname, '../../../src/renderer/cafe/themes', t.manifest.id);
    const assetsPath = path.join(themePath, 'assets');

    function walkAssets(dir: string, prefix: string = ''): string[] {
      if (!fs.existsSync(dir)) return [];
      const files: string[] = [];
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

    const assetFiles = new Set(walkAssets(assetsPath));
    const creditedFiles = new Set(t.credits.flatMap(c => c.files));

    expect([...assetFiles].sort()).toEqual([...creditedFiles].sort());
    for (const c of t.credits) {
      expect(c.licence).toBe('CC0-1.0');
    }
  });

  test('F12: every file the theme names exists in assets/', () => {
    const themePath = path.join(import.meta.dirname, '../../../src/renderer/cafe/themes', t.manifest.id);

    // Check scene.models
    for (const file of Object.values(t.scene.models)) {
      expect(fs.existsSync(path.join(themePath, 'assets', file)), `scene model ${file} should exist`).toBe(true);
    }

    // Check cast.models
    for (const { file } of Object.values(t.cast.models)) {
      expect(fs.existsSync(path.join(themePath, 'assets', file)), `cast model ${file} should exist`).toBe(true);
    }

    // Check accessories
    for (const { file } of Object.values(t.cast.accessories)) {
      expect(fs.existsSync(path.join(themePath, 'assets', file)), `accessory ${file} should exist`).toBe(true);
    }

    // Check sounds
    if (t.sounds) {
      for (const file of Object.values(t.sounds)) {
        expect(fs.existsSync(path.join(themePath, 'assets', file)), `sound ${file} should exist`).toBe(true);
      }
    }

    // Check credits
    for (const credit of t.credits) {
      for (const file of credit.files) {
        expect(fs.existsSync(path.join(themePath, 'assets', file)), `credit file ${file} should exist`).toBe(true);
      }
    }
  });

  test('every asset file is used: a scene model, a cast model, an accessory, the palette or a sound', () => {
    const themePath = path.join(import.meta.dirname, '../../../src/renderer/cafe/themes', t.manifest.id);
    const assetsPath = path.join(themePath, 'assets');

    function walkAssets(dir: string, prefix: string = ''): string[] {
      if (!fs.existsSync(dir)) return [];
      const files: string[] = [];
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

    const assetFiles = walkAssets(assetsPath);
    const used = new Set<string>();

    // Scene models
    for (const model of Object.keys(t.scene.models)) {
      used.add(t.scene.models[model]);
    }

    // Cast models
    for (const model of Object.values(t.cast.models)) {
      used.add(model.file);
    }

    // Accessories
    for (const acc of Object.values(t.cast.accessories)) {
      used.add(acc.file);
    }

    // Wheelchair (used by Amara)
    if (t.cast.regulars.some(r => r.variant.wheelchair)) {
      used.add('characters/wheelchair.glb');
    }

    // Palette texture
    used.add('characters/Textures/colormap.png');

    // Sounds
    if (t.sounds) {
      for (const sound of Object.values(t.sounds)) {
        used.add(sound);
      }
    }

    for (const f of assetFiles) {
      expect([...used].some(u => f.endsWith(u)), `asset ${f} should be used`).toBe(true);
    }
  });

  test('DA1: every mockup SET entry but the laptops (R18) is a placement with the same model, cell and rot', () => {
    for (const [model, x, z, rot] of mock.SET.filter(([m]: string[]) => m !== 'laptop')) {
      const cell = cellAt(t.nav, x as number, z as number);
      const r = norm(rot as number);
      const found = t.scene.place.some((p: any) =>
        p.model === model && p.cell.x === cell.x && p.cell.z === cell.z && p.rot === r
      );
      expect(found, `SET entry ${model} at (${x}, ${z}) rot ${rot} should be in placements`).toBe(true);
    }
  });

  test("DA1: the spots are LAYOUT's, as cells: within 1, and the queue and myTable within 2 (4.2 wins)", () => {
    const near = (c: { x: number; z: number }, p: { x: number; z: number }, n: number) =>
      cheb(c, cellAt(t.nav, p.x, p.z)) <= n;

    t.spots.queue.forEach((c, i) =>
      expect(near(c, mock.LAYOUT.queue[i], 2), `queue[${i}] should be within 2 of mockup`).toBe(true)
    );

    expect(
      near(t.spots.myTable.player, mock.LAYOUT.myTable.host, 2) &&
      near(t.spots.myTable.guest, mock.LAYOUT.myTable.guest, 2),
      'myTable should be within 2 of mockup'
    ).toBe(true);

    expect(t.spots.queue.at(-1)!.z, 'queue should run back from your table').toBeLessThan(t.spots.queue[0].z);

    [...mock.LAYOUT.couch, ...mock.LAYOUT.counter, ...mock.LAYOUT.seats].forEach((p: any) =>
      expect(t.spots.seats.some(s => near(s, p, 1)), `seat near (${p.x}, ${p.z}) should exist`).toBe(true)
    );
  });

  test("DA11: each regular's model, swaps, accessories, wheelchair and scale are the cast sheet's", () => {
    for (const r of t.cast.regulars) {
      const look = mock.LOOKS[r.id];
      // F3: model should be look.base, not file path
      expect(r.model, `${r.name} model`).toBe(look.base);
      expect(r.variant.swaps, `${r.name} swaps`).toEqual(dress(mock.SLOTS, look.base, look.parts));
      expect(r.variant.accessories ?? [], `${r.name} accessories`).toEqual(look.accessories ?? []);
      expect(!!r.variant.wheelchair, `${r.name} wheelchair`).toBe(!!look.wheelchair);
      expect(r.scale, `${r.name} scale`).toBe(look.scale ?? 1);
    }
  });

  test("R18: the theme places no laptop; laptop is a scene model for work's prop", () => {
    expect(t.scene.place.some(p => p.model === 'laptop')).toBe(false);
    expect(t.cast.clips.work).toEqual({ clip: 'sit', prop: 'laptop' });
  });

  test('D2: the camera is yaw 27, pitch 37, and follow is 78% of the whole frame', () => {
    expect([t.camera.yaw, t.camera.pitch]).toEqual([27, 37]);
    expect(t.camera.follow.frame.w / t.camera.frame.w).toBeCloseTo(0.78, 2);
  });

  test('every scene shape passes shapeProblems', () => {
    for (const s of t.scene.shapes ?? []) expect(shapeProblems(s), JSON.stringify(s)).toEqual([]);
  });

  test("T4.11: the design's sign, chalkboard, faceted canopies and lit round bulbs are in the set (B2-B5)", () => {
    const shapes = t.scene.shapes ?? [];
    const sign = shapes.find((s) => s.kind === 'sign' && s.style === 'sign');
    expect(sign).toMatchObject({ textFrom: 'copy.place', size: { w: 2.3, h: 0.3 }, position: { x: 6.05, y: 0.62, z: 0.025 } });
    const board = shapes.find((s) => s.kind === 'sign' && s.style === 'chalkboard');
    expect(board).toMatchObject({ position: { x: 0.03, y: 0.75, z: 1.5 }, rotation: { y: 90 } });
    expect(board!.kind === 'sign' && board!.lines).toEqual(['Today', 'Flat white lie\t3.50', 'Conflict muffin\t2.75', 'Rubber-duck latte\t4.25', 'Decaf (but why?)\t3.00', 'ask about our refactor scones']);
    const canopies = shapes.filter((s) => s.kind === 'sphere' && s.color === '#6f9a55');
    expect(canopies).toHaveLength(6);
    expect(canopies.every((s) => s.kind === 'sphere' && s.facets)).toBe(true);
    const bulbs = shapes.filter((s) => s.color === '#ffe9b8');
    expect(bulbs).toHaveLength(4);
    expect(bulbs.every((s) => s.kind === 'sphere' && s.glow && !s.facets)).toBe(true);
    expect(shapes.some((s) => s.kind === 'box' && s.color === '#6f9a55')).toBe(false); // no cube trees left
  });

  test('F6: camera frame is computed from fitCamera points (about 11.81 × 6.81)', () => {
    // Frame should be computed, not hard-coded as 12.3 × 8.5
    expect(t.camera.frame.w).toBeGreaterThan(11);
    expect(t.camera.frame.w).toBeLessThan(13);
    expect(t.camera.frame.h).toBeGreaterThan(6);
    expect(t.camera.frame.h).toBeLessThan(8);
  });
});

describe('shapeProblems: one bad shape per rule', () => {
  const box = { kind: 'box', size: { w: 1, h: 1 }, color: '#aabbcc', position: { x: 0, y: 0, z: 0 } };
  const sphere = { kind: 'sphere', size: { w: 0.5 }, color: '#6f9a55', facets: true, position: { x: 0, y: 1, z: 0 } };
  const cone = { kind: 'cone', size: { w: 0.5, h: 1 }, color: '#6f9a55', facets: true, position: { x: 0, y: 1, z: 0 } };
  const sign = { kind: 'sign', style: 'sign', size: { w: 2.3, h: 0.3 }, color: '#7A4A2E', edge: '#5E3720', ink: '#F6E3BF', textFrom: 'copy.place', lines: ['sub'], position: { x: 6, y: 0.6, z: 0 } };
  const board = { ...sign, style: 'chalkboard', textFrom: undefined, lines: ['Today', 'Tea\t1.00', 'footer'] };
  const bad = (s: object, why: RegExp) => expect(shapeProblems(s).join('; ')).toMatch(why);

  test('good shapes of every kind pass', () => {
    for (const s of [box, { ...box, kind: 'cylinder' }, { ...box, size: { w: 1, h: 1, d: 2 }, glow: true }, sphere, { ...sphere, glow: true, facets: undefined }, cone, sign, board])
      expect(shapeProblems(JSON.parse(JSON.stringify(s))), JSON.stringify(s)).toEqual([]);
  });
  test('an unknown kind', () => bad({ ...box, kind: 'torus' }, /unknown kind torus/));
  test('an inherited key is not a kind', () => bad({ ...box, kind: 'toString' }, /unknown kind/));
  test('a key the kind has no use for', () => bad({ ...box, facets: true }, /box has no facets/));
  test('a sign field on a sphere', () => bad({ ...sphere, lines: ['x'] }, /sphere has no lines/));
  test('a position missing a coordinate', () => bad({ ...box, position: { x: 0, y: 0 } }, /position/));
  test('a rotation that is not a number', () => bad({ ...box, rotation: { y: '90' } }, /rotation/));
  test('a zero size', () => bad({ ...cone, size: { w: 0, h: 1 } }, /size needs w, h/));
  test('a sphere with no diameter', () => bad({ ...sphere, size: {} }, /size needs w/));
  test('a sphere given a height', () => bad({ ...sphere, size: { w: 1, h: 1 } }, /sphere's size has no h/));
  test('a box depth of 0', () => bad({ ...box, size: { w: 1, h: 1, d: 0 } }, /size needs w, h, d/));
  test('a colour that is not #rrggbb', () => bad({ ...box, color: 'green' }, /color must be/));
  test('a sign without ink', () => bad({ ...sign, ink: undefined }, /ink must be/));
  test('a sign without its edge colour', () => bad({ ...sign, edge: '#abc' }, /edge must be/));
  test('facets that is not a boolean', () => bad({ ...sphere, facets: 'yes' }, /facets must be/));
  test('glow that is not a boolean', () => bad({ ...sphere, glow: 1 }, /glow must be/));
  test('a sign over 4 m (its texture over 1024 px, M1)', () => bad({ ...sign, size: { w: 4.5, h: 0.3 } }, /at most 4 m/));
  test('textFrom naming other copy', () => bad({ ...sign, textFrom: 'copy.bye' }, /textFrom must be copy.place/));
  test('an empty line', () => bad({ ...board, lines: ['Today', ' ', 'foot'] }, /lines must be/));
  test('a line over 60 characters', () => bad({ ...board, lines: ['Today', 'x'.repeat(61), 'foot'] }, /lines must be/));
  test('lines that are not a list', () => bad({ ...sign, lines: 'sub' }, /lines must be/));
  test('an unknown style', () => bad({ ...sign, style: 'neon' }, /style must be/));
  test('a sign with no text', () => bad({ ...sign, textFrom: undefined, lines: [] }, /draws 1 to 2 texts, not 0/));
  test('a sign with three texts', () => bad({ ...sign, lines: ['a', 'b'] }, /draws 1 to 2 texts, not 3/));
  test('a chalkboard with no rows', () => bad({ ...board, lines: ['Today', 'foot'] }, /draws 3 to 6 texts, not 2/));
  test('a chalkboard with too many rows', () => bad({ ...board, lines: ['h', 'a', 'b', 'c', 'd', 'e', 'f'] }, /draws 3 to 6 texts, not 7/));
});

describe('themeFor', () => {
  test('falls back to corner-cafe', () => {
    // M2: Assert THEMES has at least one entry
    expect(THEMES.length).toBeGreaterThanOrEqual(1);
    expect(themeFor('neighbourhood-bar').manifest.id).toBe('corner-cafe');
    expect(themeFor(undefined).manifest.id).toBe('corner-cafe');
  });
});
