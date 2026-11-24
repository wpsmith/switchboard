// Checks the built main process (npm run build): the transcript scan's worker chunk, and every chunk it imports,
// never imports out/main/index.js, which would start a whole second main process inside the worker. Rollup may hoist
// code the worker shares with main into the entry chunk; this catches that. Skipped until out/main holds a
// scan-worker chunk, which it does once main imports scan.ts (the insights IPC, plan Task 12).
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const MAIN = path.resolve(import.meta.dirname, '../../out/main');
const CHUNKS = path.join(MAIN, 'chunks');
const worker = fs.existsSync(CHUNKS) ? fs.readdirSync(CHUNKS).find((f) => /^scan-worker-.*\.js$/.test(f)) : undefined;

/** Every file `file` imports through relative specifiers, transitively. */
function reachable(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  const src = fs.readFileSync(file, 'utf8');
  for (const m of src.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) reachable(path.resolve(path.dirname(file), m[1]), seen);
  return seen;
}

describe.skipIf(!worker)('the built scan worker', () => {
  it('never imports index.js', () => {
    const files = reachable(path.join(CHUNKS, worker!));
    expect(files.size).toBeGreaterThan(1); // it imports scanProject from a chunk, so the walk did run
    expect([...files]).not.toContain(path.join(MAIN, 'index.js'));
  });
});
