// tests/helpers/build-fresh.ts on a scratch "build" in test-results/ (git-ignored), with set mtimes.
import { afterEach, describe, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildCheck } from '../helpers/build-fresh';

const DIR = 'test-results/build-fresh-test';
const abs = (p: string) => path.resolve(import.meta.dirname, '../..', p);
const at = (p: string, s: number) => fs.utimesSync(abs(p), s, s);
afterEach(() => {
  fs.rmSync(abs(DIR), { recursive: true, force: true });
  vi.unstubAllEnvs();
});
function scratch(builtAt: number | null, srcAt: number) {
  fs.mkdirSync(abs(`${DIR}/src/deep`), { recursive: true });
  fs.writeFileSync(abs(`${DIR}/src/deep/a.ts`), '');
  at(`${DIR}/src/deep/a.ts`, srcAt);
  if (builtAt !== null) {
    fs.writeFileSync(abs(`${DIR}/out.js`), '');
    at(`${DIR}/out.js`, builtAt);
  }
}
const check = () => buildCheck(`${DIR}/out.js`, [`${DIR}/src`]);

describe('buildCheck', () => {
  test('a build newer than every source runs', () => {
    vi.stubEnv('SB_BUILD_FRESH', '');
    scratch(2_000, 1_000);
    expect(check()).toEqual({ run: true, problem: '', note: '' });
  });

  test('a source newer than the build (in a nested folder) skips, saying it is stale', () => {
    vi.stubEnv('SB_BUILD_FRESH', '');
    scratch(1_000, 2_000);
    const c = check();
    expect(c.run).toBe(false);
    expect(c.note).toBe(` (skipped: the build is stale: ${DIR}/out.js is older than ${DIR}/src; run npm run build)`);
  });

  test('no build skips, saying so', () => {
    vi.stubEnv('SB_BUILD_FRESH', '');
    scratch(null, 1_000);
    expect(check()).toMatchObject({ run: false, problem: `no build: ${DIR}/out.js is missing; run npm run build` });
  });

  test("right after the gate's build (SB_BUILD_FRESH) a stale build runs, with its problem, so the test fails", () => {
    vi.stubEnv('SB_BUILD_FRESH', '1');
    scratch(1_000, 2_000);
    expect(check()).toMatchObject({ run: true, note: '', problem: expect.stringMatching(/^the build is stale/) });
  });
});
