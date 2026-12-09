// No Testcontainers: files only. The file rule, the GLB rules (4.5) and the size budget (M3), for every built-in theme.

import { describe, test, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { readGlb, glbProblems, fakeGlb } from '../../helpers/glb.ts';

const THEMES_DIR = path.join(import.meta.dirname, '../../../src/renderer/cafe/themes');

// The exact files that characters.js uses
const CHARACTER_FILES = [
  'assets/characters/Kenney-Mini-Characters-License.txt',
  'assets/characters/Textures/colormap.png',
  'assets/characters/aid-glasses.glb',
  'assets/characters/aid-sunglasses.glb',
  'assets/characters/aid_hearing.glb',
  'assets/characters/character-female-a.glb',
  'assets/characters/character-female-b.glb',
  'assets/characters/character-female-c.glb',
  'assets/characters/character-female-d.glb',
  'assets/characters/character-female-e.glb',
  'assets/characters/character-female-f.glb',
  'assets/characters/character-male-a.glb',
  'assets/characters/character-male-b.glb',
  'assets/characters/character-male-c.glb',
  'assets/characters/character-male-d.glb',
  'assets/characters/character-male-e.glb',
  'assets/characters/character-male-f.glb',
  'assets/characters/character-worker.glb',
  'assets/characters/wheelchair.glb'
].sort();

function files(themeDir: string): string[] {
  const result: string[] = [];
  function walk(dir: string, prefix: string) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(path.join(dir, entry.name), relativePath);
      } else {
        result.push(relativePath);
      }
    }
  }
  walk(themeDir, '');
  return result.sort();
}

function total(themeDir: string, subdir: string): number {
  const targetDir = path.join(themeDir, subdir);
  let sum = 0;
  function walk(dir: string) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else {
        sum += fs.statSync(fullPath).size;
      }
    }
  }
  walk(targetDir);
  return sum;
}

function pngSize(pngPath: string): [number, number] {
  const buf = fs.readFileSync(pngPath);
  // PNG IHDR chunk: bytes 16-23 are width (4 bytes) and height (4 bytes)
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return [width, height];
}

describe.each(fs.existsSync(THEMES_DIR) ? fs.readdirSync(THEMES_DIR).map(name => [name, path.join(THEMES_DIR, name)]) : [])('%s theme', (themeName, theme) => {
  const themeFiles = files(theme);
  const glbs = themeFiles.filter(f => f.endsWith('.glb')).map(f => path.join(theme, f));
  const pngs = themeFiles.filter(f => f.endsWith('.png')).map(f => path.join(theme, f));
  const oggs = themeFiles.filter(f => f.endsWith('.ogg')).map(f => path.join(theme, f));

  test('a theme folder holds only theme.json, assets/**/*.{glb,png,ogg} and licence text', () =>
    expect(themeFiles.filter((f) => !/^theme\.json$|^assets\/.+\.(glb|png|ogg)$|License\.txt$/.test(f))).toEqual([]));

  test('no source art anywhere', () =>
    expect(themeFiles.filter((f) => /\.(blend|fbx|obj|max|psd)$/i.test(f))).toEqual([]));

  test('every pack keeps its own licence file', () =>
    expect(themeFiles).toEqual(expect.arrayContaining([
      'assets/characters/Kenney-Mini-Characters-License.txt',
      'assets/furniture/Kenney-Furniture-Kit-License.txt'
    ])));

  test('the sounds folder has a licence too', () =>
    expect(themeFiles.some((f) => /^assets\/sounds\/.+License\.txt$/.test(f))).toBe(true));

  test.each(glbs)('%s is glTF 2.0 binary with only relative, in-tree, existing URIs', (f) => {
    const { version, json } = readGlb(f);
    expect(version).toBe(2);
    for (const u of [...(json.images ?? []), ...(json.buffers ?? [])].map((x) => x.uri).filter(Boolean)) {
      expect(u).toSatisfy((x: string) => !/^[a-z]+:|^\/|(^|\/)\.\.(\/|$)/i.test(x) && fs.existsSync(path.join(path.dirname(f), x)));
    }
  });

  test.each(glbs)('%s uses no Draco or meshopt: they need WebAssembly, which the CSP keeps out (Q9)', (f) => {
    const { json } = readGlb(f);
    for (const x of ['KHR_draco_mesh_compression', 'EXT_meshopt_compression']) {
      expect(json.extensionsUsed ?? []).not.toContain(x);
      expect(json.extensionsRequired ?? []).not.toContain(x);
    }
  });

  test('the validator rejects a Draco GLB and a meshopt GLB', () => {
    for (const x of ['KHR_draco_mesh_compression', 'EXT_meshopt_compression']) {
      expect(glbProblems(fakeGlb({ extensionsUsed: [x] }))).toContain(x);
    }
  });

  test.each(glbs)('%s uses no material variants, and has no cameras or lights', (f) => {
    const { json } = readGlb(f);
    for (const x of ['KHR_materials_variants', 'KHR_lights_punctual']) {
      expect(json.extensionsUsed ?? []).not.toContain(x);
    }
    expect(json.cameras ?? []).toEqual([]);
  });

  test('PNGs are at most 1024 px a side', () => {
    for (const p of pngs) {
      expect(Math.max(...pngSize(p))).toBeLessThanOrEqual(1024);
    }
  });

  test('each sound is under 50 KB', () => {
    for (const s of oggs) {
      expect(fs.statSync(s).size).toBeLessThan(50 * 1024);
    }
  });

  test('assets/ is at most 8 000 000 bytes raw', () =>
    expect(total(theme, 'assets')).toBeLessThanOrEqual(8_000_000));

  test('characters/ holds exactly the files characters.js uses', () =>
    expect(themeFiles.filter((f) => f.startsWith('assets/characters/') && !f.endsWith('License.txt')).sort()).toEqual(
      CHARACTER_FILES.filter(f => !f.endsWith('License.txt')).map(f => f.replace('assets/characters/', 'assets/characters/'))
    ));
});
