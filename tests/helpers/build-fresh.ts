// Whether a test may check what `npm run build` left in out/. It may when the build is newer than every source file it
// was made from. A missing or stale build is skipped, with why in the suite's name, so a plain `npm test` never judges
// an old out/; but right after the gate's own build step (scripts/test-impact.mjs sets SB_BUILD_FRESH=1) the suite
// always runs, and a missing or stale build fails it.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');

function newest(p: string): number {
  const st = fs.statSync(p);
  if (!st.isDirectory()) return st.mtimeMs;
  return Math.max(0, ...fs.readdirSync(p).map((f) => newest(path.join(p, f))));
}

/** `built`: a file every build rewrites (under out/); `sources`: what it's built from (paths under the repo). */
export function buildCheck(built: string, sources: string[]): { run: boolean; problem: string; note: string } {
  const out = path.join(ROOT, built);
  const problem = !fs.existsSync(out)
    ? `no build: ${built} is missing; run npm run build`
    : fs.statSync(out).mtimeMs < Math.max(...sources.map((s) => newest(path.join(ROOT, s))))
      ? `the build is stale: ${built} is older than ${sources.join(', ')}; run npm run build`
      : '';
  const run = !problem || !!process.env.SB_BUILD_FRESH;
  return { run, problem, note: run ? '' : ` (skipped: ${problem})` };
}
