// Checks the built renderer (npm run build): Monaco's two workers are bundled as files, and Monaco itself is
// a lazy chunk, not part of the entry. Skipped when out/ hasn't been built.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ASSETS = path.resolve(import.meta.dirname, '../../out/renderer/assets');
const files = fs.existsSync(ASSETS) ? fs.readdirSync(ASSETS) : [];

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
