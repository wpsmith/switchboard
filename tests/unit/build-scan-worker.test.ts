// Checks the built main process (npm run build): each worker chunk (the transcript scan's, and the search's from
// src/main/search/worker.ts), and every chunk it imports, never imports out/main/index.js, which would start a whole
// second main process inside the worker. Rollup may hoist code a worker shares with main into the entry chunk; this
// catches that. Each check is skipped until out/main holds its chunk.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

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

describe.each([
  ['scan', chunk(/^scan-worker-.*\.js$/)],
  ['search', chunk(/^worker-.*\.js$/)] // src/main/search/worker.ts
])('the built %s worker', (_name, worker) => {
  it.skipIf(!worker)('never imports index.js', () => {
    const files = reachable(path.join(CHUNKS, worker!));
    expect(files.size).toBeGreaterThan(1); // it imports shared code from a chunk, so the walk did run
    expect([...files]).not.toContain(path.join(MAIN, 'index.js'));
  });
});
