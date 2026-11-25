// Checks the built renderer (npm run build): Monaco's two workers are bundled as files, and Monaco itself is
// a lazy chunk, not part of the entry. Skipped when out/ hasn't been built since the editor's source changed
// (the gates build before the unit step, so there it is fresh).
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ASSETS = path.resolve(import.meta.dirname, '../../out/renderer/assets');
const SRC = path.resolve(import.meta.dirname, '../../src/renderer/claude/monaco.ts');
const fresh = fs.existsSync(ASSETS) && fs.statSync(ASSETS).mtimeMs >= fs.statSync(SRC).mtimeMs;
const files = fresh ? fs.readdirSync(ASSETS) : [];

describe.skipIf(!files.length)('the built renderer', () => {
  it('holds json.worker and editor.worker files', () => {
    expect(files.some((f) => /^json\.worker-.*\.js$/.test(f))).toBe(true);
    expect(files.some((f) => /^editor\.worker-.*\.js$/.test(f))).toBe(true);
  });

  it('keeps Monaco out of the entry chunk', () => {
    const entry = files.filter((f) => /^index-.*\.js$/.test(f));
    expect(entry.length).toBeGreaterThan(0);
    for (const f of entry) expect(fs.readFileSync(path.join(ASSETS, f), 'utf8')).not.toContain('monaco-editor');
  });
});
