// The gate's FLAKY reporter, teardown and record checks that run real vitest, Playwright and git (scripts/test-impact.mjs,
// scripts/flaky-reporter.mjs). In int, since they start processes; the pure checks are in tests/unit/flaky-gate.test.ts.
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

describe('teardown-only errors, real Playwright runs', () => {
  test('a real Playwright run: a worker fixture that outlasts the timeout gives a teardown-only report', () => {
    const dir = scratch();
    fs.writeFileSync(path.join(dir, 'pw.config.mjs'), 'export default { testDir: ".", outputDir: "./out", timeout: 2000 };\n');
    fs.writeFileSync(path.join(dir, 'a.spec.mjs'), [
      "import { test as base } from '@playwright/test';",
      'const test = base.extend({ slow: [async ({}, use) => { await use(1); await new Promise((r) => setTimeout(r, 6000)); }, { scope: "worker" }] });',
      "test('passes', async ({ slow }) => {});",
    ].join('\n'));
    const report = path.join(dir, 'report');
    const r = spawnSync('npx', ['playwright', 'test', '--config', path.join(dir, 'pw.config.mjs'), `--reporter=line,${REPORTER}`], { cwd: ROOT, env: { ...process.env, SB_GATE_REPORT_FILE: report }, encoding: 'utf8', timeout: 120_000 });
    expect(r.status, r.stdout + r.stderr).not.toBe(0); // Playwright itself fails the run
    const t = teardownOnly(fs.readFileSync(report, 'utf8'));
    expect(t.ok, fs.readFileSync(report, 'utf8')).toBe(true);
    expect(t.flaky).toHaveLength(1);
    expect(t.flaky[0]).toMatch(/a\.spec\.mjs: worker teardown timeout \(Fixture "slow" timeout of 2000ms exceeded during teardown/);
  });

  test('a real Playwright run with a failing test reports it, so the step fails', () => {
    const dir = scratch();
    fs.writeFileSync(path.join(dir, 'pw.config.mjs'), 'export default { testDir: ".", outputDir: "./out" };\n');
    fs.writeFileSync(path.join(dir, 'a.spec.mjs'), "import { test, expect } from '@playwright/test';\ntest('fails', () => { expect(1).toBe(2); });\ntest('passes', () => {});\n");
    const report = path.join(dir, 'report');
    const r = spawnSync('npx', ['playwright', 'test', '--config', path.join(dir, 'pw.config.mjs'), `--reporter=line,${REPORTER}`], { cwd: ROOT, env: { ...process.env, SB_GATE_REPORT_FILE: report }, encoding: 'utf8', timeout: 120_000 });
    expect(r.status).not.toBe(0);
    expect(fs.readFileSync(report, 'utf8')).toBe('{"end":true,"failed":1}\n');
    expect(teardownOnly(fs.readFileSync(report, 'utf8')).ok).toBe(false);
  });
});

describe('the flaky reporter', () => {
  test('under vitest, lists a test that passed on the retry, and not a steady one', () => {
    const dir = scratch();
    fs.writeFileSync(path.join(dir, 'a.test.mjs'), `import { test } from 'vitest';\nimport fs from 'node:fs';\ntest('needs a retry', () => {\n  ${ONCE}\n});\ntest('steady', () => {});\n`);
    const out = path.join(dir, 'flaky');
    const r = spawnSync('npx', ['vitest', 'run', '--root', dir, '--retry=1', '--reporter=default', `--reporter=${REPORTER}`], { cwd: ROOT, env: { ...process.env, SB_FLAKY_FILE: out }, encoding: 'utf8' });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(fs.readFileSync(out, 'utf8')).toMatch(/^.*a\.test\.mjs: needs a retry\n$/);
  });

  test('under Playwright, lists a test that passed on the retry, and not a steady one', () => {
    const dir = scratch();
    fs.writeFileSync(path.join(dir, 'pw.config.mjs'), 'export default { testDir: ".", outputDir: "./out" };\n');
    fs.writeFileSync(path.join(dir, 'a.spec.mjs'), `import { test } from '@playwright/test';\nimport fs from 'node:fs';\ntest.describe('group', () => {\n  test('needs a retry', () => {\n  ${ONCE}\n  });\n  test('steady', () => {});\n});\n`);
    const out = path.join(dir, 'flaky');
    const r = spawnSync('npx', ['playwright', 'test', '--config', path.join(dir, 'pw.config.mjs'), '--retries=1', `--reporter=line,${REPORTER}`], { cwd: ROOT, env: { ...process.env, SB_FLAKY_FILE: out }, encoding: 'utf8' });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(fs.readFileSync(out, 'utf8')).toMatch(/^.*a\.spec\.mjs: group > needs a retry\n$/);
  });

  test('without SB_FLAKY_FILE it writes nothing', () => {
    const dir = scratch();
    fs.writeFileSync(path.join(dir, 'a.test.mjs'), `import { test } from 'vitest';\nimport fs from 'node:fs';\ntest('needs a retry', () => {\n  ${ONCE}\n});\n`);
    const env = { ...process.env };
    delete env.SB_FLAKY_FILE;
    const r = spawnSync('npx', ['vitest', 'run', '--root', dir, '--retry=1', `--reporter=${REPORTER}`], { cwd: ROOT, env, encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(dir, 'flaky'))).toBe(false);
  });
});

describe("a full pass is recorded only for main's own history (recordable)", () => {
  // A throwaway repo with real git; nothing reads the user's git config.
  const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const repo = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-recordable-'));
    dirs.push(dir);
    const git = (...a: string[]) => {
      const r = spawnSync('git', a, { cwd: dir, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8', timeout: 60_000 });
      expect(r.status, `git ${a.join(' ')}: ${r.stderr}`).toBe(0);
      return r.stdout.trim();
    };
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-q', '-m', 'init');
    return { dir, git };
  };
  const withEnv = <T>(f: () => T): T => {
    const saved = { ...process.env };
    Object.assign(process.env, GIT_ENV);
    try { return f(); } finally { for (const k of Object.keys(GIT_ENV)) if (!(k in saved)) delete process.env[k]; }
  };

  test('a clean main checkout: recordable, at its HEAD', () => {
    const { dir, git } = repo();
    expect(withEnv(() => recordable(dir))).toEqual({ ok: true, head: git('rev-parse', 'HEAD') });
  });

  test("a branch's run (a worktree on a branch from an older main) is not", () => {
    const { dir, git } = repo();
    git('checkout', '-q', '-b', 'feature');
    git('commit', '-q', '--allow-empty', '-m', 'work');
    const r = withEnv(() => recordable(dir));
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/is not on main's own history/);
  });

  test("a branch commit merged into main since is still not: only main's first-parent line counts", () => {
    const { dir, git } = repo();
    git('checkout', '-q', '-b', 'feature');
    git('commit', '-q', '--allow-empty', '-m', 'work');
    git('checkout', '-q', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'main moves on');
    git('merge', '-q', '--no-ff', '--no-edit', 'feature');
    git('checkout', '-q', 'feature');
    expect(withEnv(() => recordable(dir)).ok).toBe(false);
    git('checkout', '-q', 'main');
    expect(withEnv(() => recordable(dir)).ok).toBe(true);
  });

  test('main with an uncommitted change is not; a change under docs/ is fine', () => {
    const { dir, git } = repo();
    fs.mkdirSync(path.join(dir, 'docs'));
    fs.writeFileSync(path.join(dir, 'docs/d.md'), 'd');
    git('add', '.');
    git('commit', '-q', '-m', 'docs');
    fs.writeFileSync(path.join(dir, 'docs/d.md'), 'changed');
    expect(withEnv(() => recordable(dir)).ok).toBe(true);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'changed');
    expect(withEnv(() => recordable(dir))).toMatchObject({ ok: false, why: expect.stringMatching(/uncommitted changes/) });
  });
});

