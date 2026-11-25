// Checks the built main process (npm run build): each worker chunk (the transcript scan's, and the search's from
// src/main/search/search-worker.ts), and every chunk it imports, never imports out/main/index.js, which would start a whole
// second main process inside the worker. Rollup may hoist code a worker shares with main into the entry chunk; this
// catches that. Skipped, saying why, when there is no build or it is older than src/ (see tests/helpers/build-fresh.ts).
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildCheck } from '../helpers/build-fresh';

const MAIN = path.resolve(import.meta.dirname, '../../out/main');
const CHUNKS = path.join(MAIN, 'chunks');
const chunk = (re: RegExp) => (fs.existsSync(CHUNKS) ? fs.readdirSync(CHUNKS).find((f) => re.test(f)) : undefined);

/** Every file `file` imports through relative specifiers, transitively. */
function reachable(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  const src = fs.readFileSync(file, 'utf8');
  for (const m of src.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) reachable(path.resolve(path.dirname(file), m[1]), seen);
  return seen;
}

const build = buildCheck('out/main/index.js', ['src/main', 'src/shared']);

describe.skipIf(!build.run).each([
  ['scan', chunk(/^scan-worker-.*\.js$/)],
  ['search', chunk(/^search-worker-.*\.js$/)]
])(`the built %s worker${build.note}`, (_name, worker) => {
  it('never imports index.js', () => {
    expect(build.problem).toBe('');
    expect(worker, 'its chunk is in out/main/chunks').toBeDefined();
    const files = reachable(path.join(CHUNKS, worker!));
    expect(files.size).toBeGreaterThan(1); // it imports shared code from a chunk, so the walk did run
    expect([...files]).not.toContain(path.join(MAIN, 'index.js'));
  });
});
