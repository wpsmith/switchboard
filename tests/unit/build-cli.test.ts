// Checks the built terminal command (npm run build): out/cli/switchboard.js runs alone with the app's Node, moved out of
// out/main, so it must import nothing but node: modules. Importing a src/cli file from main too would split that file
// into a chunk it can't load (why builtins.ts keeps its own copy of reply-ms.ts's --timeout rule). Skipped, saying why,
// when there is no build or it is older than src/ (see tests/helpers/build-fresh.ts).
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildCheck } from '../helpers/build-fresh';

const CLI = path.resolve(import.meta.dirname, '../../out/cli/switchboard.js');
const build = buildCheck('out/cli/switchboard.js', ['src/cli', 'src/main', 'src/shared']);

describe.skipIf(!build.run)(`the built terminal command${build.note}`, () => {
  it('imports only node: modules', () => {
    expect(build.problem).toBe('');
    const specs = [...fs.readFileSync(CLI, 'utf8').matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
    expect(specs.length).toBeGreaterThan(0);
    expect(specs.filter((s) => !s!.startsWith('node:'))).toEqual([]);
  });
});
