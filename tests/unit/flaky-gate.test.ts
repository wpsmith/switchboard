// The gate's one retry, step order and FLAKY: report (scripts/test-impact.mjs), the parts that start no process. The
// reporter and record checks that run real vitest, Playwright and git are in tests/integration/flaky-gate.int.test.ts.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { flakyReport, NEEDS_BUILD, ORDER, recordable, recordFullGate, steps, teardownOnly } from '../../scripts/test-impact.mjs';

vi.setConfig({ testTimeout: 90_000 });

const ROOT = path.resolve(import.meta.dirname, '../..');
const REPORTER = path.join(ROOT, 'scripts/flaky-reporter.mjs');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
// Inside the repo (test-results/ is git-ignored) so the throwaway tests resolve vitest and @playwright/test. The
// Playwright config names its own outputDir: without one, Playwright cleared the scratch folder itself.
function scratch(): string {
  fs.mkdirSync(path.join(ROOT, 'test-results'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(ROOT, 'test-results/flaky-'));
  dirs.push(dir);
  return dir;
}
// A test body that fails on its first run and passes on the next, counting runs in a file beside it.
const ONCE = `const f = new URL('./count', import.meta.url);
  const n = fs.existsSync(f) ? +fs.readFileSync(f, 'utf8') : 0;
  fs.writeFileSync(f, String(n + 1));
  if (n === 0) throw new Error('load');`;

describe('the retry goes only to integration, e2e and acceptance', () => {
  test('a full run', () => {
    const s = Object.fromEntries(steps({ full: true }).map(([name, cmd]: [string, string[]]) => [name, cmd.join(' ')]));
    expect(s.int).toContain('--retry=1');
    expect(s['int-model']).toBe(`env SB_INT=model ${s.int}`); // the model files, alone, after the rest, retried too
    expect(Object.keys(s).indexOf('int-model')).toBe(Object.keys(s).indexOf('int') + 1);
    expect(s.e2e).toContain('--retries=1');
    expect(s.accept).toContain('--retries=1');
    for (const k of ['typecheck', 'unit', 'build']) expect(s[k]).not.toMatch(/--retr/);
  });

  test('a selected run', () => {
    const one = (f: string) => new Map([[f, new Set(['changed'])]]);
    const p = { full: false, build: true, unit: one('tests/unit/shared/when.test.ts'), int: one('tests/integration/tunnel.int.test.ts'), e2e: one('tests/e2e/launch.spec.ts'), accept: one('tests/acceptance/stage1.accept.spec.ts') };
    const s = Object.fromEntries(steps(p).map(([name, cmd]: [string, string[]]) => [name, cmd]));
    expect(s.unit.join(' ')).not.toMatch(/--retr/);
    expect(s.int).toEqual(expect.arrayContaining(['--retry=1', `--reporter=${REPORTER}`, 'tests/integration/tunnel.int.test.ts']));
    expect(s.e2e).toEqual(expect.arrayContaining(['--retries=1', `--reporter=line,${REPORTER}`, 'tests/e2e/launch.spec.ts']));
    expect(s.accept).toEqual(expect.arrayContaining(['--retries=1', 'tests/acceptance/stage1.accept.spec.ts']));
    expect(s['int-model']).toBeUndefined();
  });

  test('a selected model file gets its own step after the other integration files', () => {
    const p = { full: false, unit: new Map(), e2e: new Map(), accept: new Map(), int: new Map([['tests/integration/openai-gateway.int.test.ts', new Set(['changed'])], ['tests/integration/tunnel.int.test.ts', new Set(['changed'])]]) };
    const s = steps(p).map(([name, cmd]: [string, string[]]) => [name, cmd.join(' ')]);
    expect(s.map(([n]: string[]) => n)).toEqual(['typecheck', 'int', 'int-model']);
    expect(s[1][1]).toMatch(/--retry=1 .*tunnel\.int\.test\.ts$/);
    expect(s[1][1]).not.toContain('openai-gateway');
    expect(s[2][1]).toMatch(/^env SB_INT=model npx vitest run --config vitest\.int\.config\.ts --retry=1/);
  });
});

describe('step order', () => {
  const names = (p: unknown) => steps(p).map(([name]: [string]) => name);
  const one = (f: string) => new Map([[f, new Set(['changed'])]]);
  const none = () => new Map();

  test('a full run builds before unit and int (tests in both read out/), and keeps every step in ORDER', () => {
    const s = names({ full: true });
    expect(s.indexOf('build')).toBeGreaterThan(-1);
    expect(s.indexOf('build')).toBeLessThan(s.indexOf('unit'));
    expect(s.indexOf('build')).toBeLessThan(s.indexOf('int'));
    expect(s.every((n: string) => ORDER.includes(n))).toBe(true);
    expect(s).toEqual([...s].sort((a: string, b: string) => ORDER.indexOf(a) - ORDER.indexOf(b)));
  });

  test('ORDER: typecheck, then build, then unit and int, a model int step right after int, then e2e and accept', () => {
    expect(ORDER).toEqual(['typecheck', 'build', 'unit', 'int', 'int-model', 'e2e', 'accept']);
  });

  test('selecting an int test that needs the build adds it, before int', () => {
    expect(NEEDS_BUILD).toContain('tests/integration/cli.int.test.ts');
    const p = { full: false, build: false, unit: none(), int: one('tests/integration/cli.int.test.ts'), e2e: none(), accept: none() };
    expect(names(p)).toEqual(['typecheck', 'build', 'int']);
  });

  test('any other int test alone needs no build', () => {
    const p = { full: false, build: false, unit: none(), int: one('tests/integration/tunnel.int.test.ts'), e2e: none(), accept: none() };
    expect(names(p)).toEqual(['typecheck', 'int']);
  });

  test('with specs selected too, the build still comes before int', () => {
    const p = { full: false, build: true, unit: one('tests/unit/shared/when.test.ts'), int: one('tests/integration/tunnel.int.test.ts'), e2e: one('tests/e2e/launch.spec.ts'), accept: none() };
    expect(names(p)).toEqual(['typecheck', 'build', 'unit', 'int', 'e2e']);
  });

  test('selecting a unit test that reads the build adds it, before unit', () => {
    for (const f of ['tests/unit/build-scan-worker.test.ts', 'tests/unit/build-monaco.test.ts']) {
      expect(NEEDS_BUILD).toContain(f);
      const p = { full: false, build: false, unit: one(f), int: none(), e2e: none(), accept: none() };
      expect(names(p)).toEqual(['typecheck', 'build', 'unit']);
    }
  });

  test('any other unit test alone needs no build', () => {
    const p = { full: false, build: false, unit: one('tests/unit/shared/when.test.ts'), int: none(), e2e: none(), accept: none() };
    expect(names(p)).toEqual(['typecheck', 'unit']);
  });

  test('every NEEDS_BUILD file exists', () => {
    for (const f of NEEDS_BUILD) expect(fs.existsSync(path.join(ROOT, f)), f).toBe(true);
  });
});

describe('teardown-only errors (teardownOnly)', () => {
  // The message Playwright gave in a real gate (0.65.0, load ~140), with the tests its worker ran last.
  const REAL = fs.readFileSync(path.join(ROOT, 'tests/fixtures/playwright-teardown-error.txt'), 'utf8').trim();
  const lines = (...e: object[]) => e.map((x) => JSON.stringify(x)).join('\n') + '\n';

  test('every test passed and the only errors are teardown timeouts: passes, one FLAKY line per error, naming the last spec', () => {
    const t = teardownOnly(lines({ error: REAL }, { error: 'Worker teardown timeout of 30000ms exceeded.' }, { end: true, failed: 0 }));
    expect(t.ok).toBe(true);
    expect(t.flaky).toEqual([
      'tests/e2e/claude-versions.spec.ts: worker teardown timeout (Worker teardown timeout of 30000ms exceeded.)',
      'unknown spec: worker teardown timeout (Worker teardown timeout of 30000ms exceeded.)',
    ]);
  });

  test('the "while tearing down" form, a worker fixture\'s teardown timeout, and coloured text count too', () => {
    for (const e of [
      'Worker teardown timeout of 90000ms exceeded while tearing down "app".',
      'Fixture "app" timeout of 90000ms exceeded during teardown.',
      '\u001b[31mWorker teardown timeout of 30000ms exceeded.\u001b[39m',
    ]) expect(teardownOnly(lines({ error: e }, { end: true, failed: 0 })).ok, e).toBe(true);
  });

  test('a test that failed for good fails the step, teardown errors or not', () => {
    expect(teardownOnly(lines({ error: REAL }, { end: true, failed: 1 }))).toEqual({ ok: false, flaky: [] });
  });

  test('any other error outside a test fails the step', () => {
    expect(teardownOnly(lines({ error: REAL }, { error: 'Error: Cannot find module x' }, { end: true, failed: 0 })).ok).toBe(false);
  });

  test('no errors at all, or no end record (a crash, or not Playwright), fails the step', () => {
    expect(teardownOnly(lines({ end: true, failed: 0 })).ok).toBe(false);
    expect(teardownOnly(lines({ error: REAL })).ok).toBe(false);
    expect(teardownOnly('').ok).toBe(false);
  });

});

describe('the FLAKY: report', () => {
  test('nothing flaky: no lines', () => {
    expect(flakyReport('')).toEqual([]);
  });

  test('each test once, in order, with a count', () => {
    expect(flakyReport('tests/e2e/a.spec.ts: one\ntests/integration/b.int.test.ts: two\ntests/e2e/a.spec.ts: one\n')).toEqual([
      'FLAKY: 2 tests passed only on a retry',
      '  - tests/e2e/a.spec.ts: one',
      '  - tests/integration/b.int.test.ts: two',
    ]);
    expect(flakyReport('x: y\n')[0]).toBe('FLAKY: 1 test passed only on a retry');
  });

  test('a full pass writes the record ship.sh reads and the flaky list beside it', () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-gate-')), '.superpowers');
    dirs.push(path.dirname(dir));
    const flaky = flakyReport('tests/e2e/a.spec.ts: one\n');
    recordFullGate(dir, '0.35.0', 'abc1234', flaky, new Date('2026-11-24T10:00:00Z'));
    expect(fs.readFileSync(path.join(dir, 'last-full-gate'), 'utf8')).toBe('0.35.0 abc1234 2026-11-24T10:00:00.000Z\n');
    expect(fs.readFileSync(path.join(dir, 'last-full-gate-flaky'), 'utf8')).toBe('FLAKY: 1 test passed only on a retry\n  - tests/e2e/a.spec.ts: one\n');
    // A later clean pass empties the list, so an old flake isn't left looking current.
    recordFullGate(dir, '0.36.0', 'def5678', []);
    expect(fs.readFileSync(path.join(dir, 'last-full-gate-flaky'), 'utf8')).toBe('');
  });
});
