// Checks the built renderer (npm run build): Monaco's two workers are bundled as files, and Monaco itself is
// a lazy chunk, not part of the entry. Skipped, saying why, when there is no build or it is older than the renderer's
// sources (see tests/helpers/build-fresh.ts).
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildCheck } from '../helpers/build-fresh';

const ASSETS = path.resolve(import.meta.dirname, '../../out/renderer/assets');
const build = buildCheck('out/renderer/index.html', ['src/renderer', 'src/shared']);
const files = build.run && fs.existsSync(ASSETS) ? fs.readdirSync(ASSETS) : [];

describe.skipIf(!build.run)(`the built renderer${build.note}`, () => {
  it('holds json.worker and editor.worker files', () => {
    expect(build.problem).toBe('');
    expect(files.some((f) => /^json\.worker-.*\.js$/.test(f))).toBe(true);
    expect(files.some((f) => /^editor\.worker-.*\.js$/.test(f))).toBe(true);
  });

  it('keeps Monaco out of the entry chunk', () => {
    const entry = files.filter((f) => /^index-.*\.js$/.test(f));
    expect(entry.length).toBeGreaterThan(0);
    for (const f of entry) expect(fs.readFileSync(path.join(ASSETS, f), 'utf8')).not.toContain('monaco-editor');
  });
});
