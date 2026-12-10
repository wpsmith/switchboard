// Checks the built renderer (npm run build): three.js is bundled as a separate chunk from the entry, the Café is a
// lazy chunk, and every theme asset is emitted as its own file. Skipped, saying why, when there is no build or it is
// older than the renderer's sources (see tests/helpers/build-fresh.ts).
// MOCK: none. No Testcontainers.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildCheck } from '../helpers/build-fresh';

const ASSETS = path.resolve(import.meta.dirname, '../../out/renderer/assets');
const build = buildCheck('out/renderer/index.html', ['src/renderer', 'src/shared']);
const files = build.run && fs.existsSync(ASSETS) ? fs.readdirSync(ASSETS) : [];

function read(f: string): string {
  return fs.readFileSync(path.join(ASSETS, f), 'utf8');
}

function size(f: string): number {
  return fs.statSync(path.join(ASSETS, f)).size;
}

function themeAssets(): string[] {
  const themesPath = path.resolve(import.meta.dirname, '../../src/renderer/cafe/themes');
  const assets: string[] = [];
  for (const themeDir of fs.readdirSync(themesPath)) {
    const assetsPath = path.join(themesPath, themeDir, 'assets');
    if (fs.existsSync(assetsPath)) {
      for (const item of fs.readdirSync(assetsPath, { recursive: true, withFileTypes: true })) {
        if (item.isFile() && (item.name.endsWith('.glb') || item.name.endsWith('.png') || item.name.endsWith('.ogg'))) {
          assets.push(item.name);
        }
      }
    }
  }
  return assets;
}

describe.skipIf(!build.run)(`the built renderer${build.note}`, () => {
  it('keeps three out of the entry chunk', () => {
    expect(build.problem).toBe('');
    const entry = files.filter((f) => /^index-.*\.js$/.test(f));
    expect(entry.length).toBeGreaterThan(0);
    for (const f of entry) expect(read(f)).not.toMatch(/REVISION\s*=\s*"187"|three\.module/);
    expect(files.some((f) => /^three-.*\.js$/.test(f))).toBe(true);
  });

  it('the entry never statically imports the Café chunks', () => {
    const entry = files.filter((f) => /^index-.*\.js$/.test(f));
    for (const f of entry) expect(read(f)).not.toMatch(/from\s*"\.\/(cafe|three|themes)-[^"]+\.js"/);
  });

  it('the three chunk is at most 800 000 bytes raw', () => {
    const threeChunk = files.find((f) => /^three-.*\.js$/.test(f));
    expect(threeChunk).toBeDefined();
    expect(size(threeChunk!)).toBeLessThanOrEqual(800_000);
  });

  it('every theme asset is emitted as its own file, none inlined (R22)', () => {
    for (const a of themeAssets()) {
      const name = path.parse(a).name;
      const ext = path.extname(a);
      expect(files.some((f) => f.startsWith(name + '-') && f.endsWith(ext))).toBe(true);
    }
    for (const f of files.filter((x) => /^cafe-.*\.js$/.test(x))) {
      expect(read(f)).not.toMatch(/data:model\/gltf-binary|data:application\/octet-stream/);
    }
  });

  it('the notices name three.js and Monaco', () => {
    const n = fs.readFileSync(path.resolve(import.meta.dirname, '../../resources/THIRD-PARTY-NOTICES.md'), 'utf8');
    expect(n).toContain('three.js');
    expect(n).toContain('monaco-editor');
  });
});
