#!/usr/bin/env node
// npm run test:impact [-- --base <ref> | --files a b ...] [--dry-run] [--full]
// Runs the tests a change can break, not the whole gate. Changed files are `git diff <base>...HEAD` (base: the
// merge-base with main) plus uncommitted ones, or --files. Unit and integration tests come from `vitest related`;
// e2e and acceptance specs from tests/impact-map.json. A risky or unmapped file escalates to the full suites;
// docs only run the typecheck. --dry-run prints the plan; --full (npm run test:full) runs everything.
// A full run that passes is recorded in .superpowers/last-full-gate of the main checkout, for scripts/ship.sh.
// A failing integration, e2e or acceptance test gets one retry (never unit tests, the typecheck or the build): a busy
// Mac fails a few on load alone. A pass on the retry counts, but is listed under FLAKY: at the end, and a full pass
// writes that list to .superpowers/last-full-gate-flaky beside the record.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
// The shared gate lock; re-entrant, so a run that already holds a slot (SB_GATE_HELD) passes straight through.
const LOCK = path.join(ROOT, 'scripts/gate-lock.sh');
const SUITES = ['unit', 'int', 'e2e', 'accept'];
const FLAKY = path.join(ROOT, 'scripts/flaky-reporter.mjs');
const VITEST_RETRY = ['--retry=1', '--reporter=default', `--reporter=${FLAKY}`];
const PW_RETRY = ['--retries=1', `--reporter=line,${FLAKY}`];
// The integration files that run a model in Docker: their own step after the rest, so nothing else runs beside them.
const MODEL_INT = ['tests/integration/openai-gateway.int.test.ts', 'tests/integration/insights-ollama.int.test.ts', 'tests/integration/classifier-ollama.int.test.ts', 'tests/integration/titles-ollama.int.test.ts', 'tests/integration/summary-ollama.int.test.ts'];
const INT_MODEL = ['env', 'SB_INT=model', 'npx', 'vitest', 'run', '--config', 'vitest.int.config.ts', ...VITEST_RETRY];
// Where each suite's test files live; a changed one always runs.
const TEST_FILE = {
  unit: /^tests\/unit\/.*\.test\.ts$/,
  int: /^tests\/integration\/.*\.test\.ts$/,
  e2e: /^tests\/e2e\/(?!.*\.accept\.spec\.ts$).*\.spec\.ts$/,
  accept: /^tests\/acceptance\/.*\.accept\.spec\.ts$/,
};

const matches = (file, globs) => globs.some((g) => path.matchesGlob(file, g));

// The pure part: which tests a list of changed files needs. `tests` lists every test file per suite.
export function plan(changed, map, tests) {
  const p = { changed, skipped: [], escalate: [], related: [], full: false, build: false };
  for (const s of SUITES) p[s] = new Map(); // test file -> the reasons it runs
  const add = (suite, file, why) => (p[suite].get(file) ?? p[suite].set(file, new Set()).get(file)).add(why);
  for (const f of changed) {
    if (matches(f, map.skip)) { p.skipped.push(f); continue; }
    const esc = map.escalate.find((e) => matches(f, e.files));
    if (esc) { p.escalate.push(`${f}: ${esc.why}`); continue; }
    const suite = SUITES.find((s) => TEST_FILE[s].test(f));
    if (suite) { add(suite, f, 'changed'); continue; }
    if (/\.(ts|mts|mjs|js)$/.test(f)) p.related.push(f);
    const rules = map.rules.filter((r) => matches(f, r.files));
    if (!rules.length) { p.escalate.push(`${f}: no rule in tests/impact-map.json covers it`); continue; }
    for (const r of rules) {
      const src = r.files.find((g) => path.matchesGlob(f, g));
      for (const s of SUITES) {
        const want = r[s];
        if (!want) continue;
        const label = want === 'all' ? 'all' : want.join(', ');
        for (const t of tests[s]) if (want === 'all' || matches(t, want)) add(s, t, `${label} (map: ${src})`);
      }
    }
  }
  p.full = p.escalate.length > 0;
  p.build = p.full || p.e2e.size > 0 || p.accept.size > 0;
  return p;
}

const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);

function changedFiles(base) {
  // --no-renames: a moved file shows as its old path and its new one, so both are mapped.
  const files = [
    ...git('diff', '--name-only', '--no-renames', `${base}...HEAD`),
    ...git('diff', '--name-only', '--no-renames', 'HEAD'),
    ...git('ls-files', '--others', '--exclude-standard'),
  ];
  return [...new Set(files)].sort();
}

function testFiles() {
  const all = [...git('ls-files', 'tests'), ...git('ls-files', '--others', '--exclude-standard', 'tests')];
  return Object.fromEntries(SUITES.map((s) => [s, all.filter((f) => TEST_FILE[s].test(f)).sort()]));
}

// `vitest related`, without running anything: the test files that import a changed file, under one config.
async function related(config, files) {
  const existing = files.filter((f) => fs.existsSync(path.join(ROOT, f)));
  if (!existing.length) return [];
  const { createVitest } = await import('vitest/node');
  const v = await createVitest('test', { config, related: existing, watch: false, run: true, root: ROOT }, {}, {});
  try {
    return (await v.getRelevantTestSpecifications()).map((s) => path.relative(ROOT, s.moduleId)).sort();
  } finally {
    await v.close();
  }
}

// The globs that picked a suite's files, each with its map sources: "home-*.spec.ts (map: src/renderer/home/**)".
function summarize(m) {
  if (!m.size) return 'none';
  const changed = [...m].filter(([, w]) => w.has('changed')).map(([f]) => `${path.basename(f)} (changed)`);
  const byGlob = new Map();
  for (const [, why] of m) for (const w of why) {
    const g = /^(.*) \(map: (.*)\)$/.exec(w);
    if (g) (byGlob.get(g[1]) ?? byGlob.set(g[1], new Set()).get(g[1])).add(g[2]);
  }
  const rel = [...m].filter(([, w]) => w.has('related') && !w.has('changed')).map(([f]) => path.basename(f));
  const related = rel.length ? [`related (${rel.length > 6 ? `${rel.slice(0, 6).join(', ')}, …` : rel.join(', ')})`] : [];
  // With the whole suite picked, the narrower globs say nothing more.
  if (byGlob.has('all')) return `all ${m.size} files (map: ${[...byGlob.get('all')].join(', ')})`;
  const globs = [...byGlob].map(([g, src]) => `${g.split(', ').map((x) => path.basename(x)).join(', ')} (map: ${[...src].join(', ')})`);
  return `${m.size} file${m.size === 1 ? '' : 's'}: ${[...changed, ...related, ...globs].join('; ')}`;
}

// The order steps run in, whatever order they're added in: the build first after the typecheck, because some unit
// and int tests read what it makes (NEEDS_BUILD), and a previous build's out/ is stale; a model-only int step right
// after int.
export const ORDER = ['typecheck', 'build', 'unit', 'int', 'int-model', 'e2e', 'accept'];
// Unit and integration files that read what `npm run build` makes, so selecting one adds the build.
export const NEEDS_BUILD = ['tests/unit/build-monaco.test.ts', 'tests/unit/build-scan-worker.test.ts', 'tests/unit/build-cafe.test.ts', 'tests/integration/cli.int.test.ts'];
const ordered = (list) => list.sort((a, b) => ORDER.indexOf(a[0]) - ORDER.indexOf(b[0]));

export function steps(p) {
  const files = (s) => [...p[s].keys()].filter((f) => fs.existsSync(path.join(ROOT, f)));
  if (p.full) return ordered([
    ['typecheck', ['npm', 'run', 'typecheck']],
    ['unit', ['npm', 'test'], true],
    ['int', ['npx', 'vitest', 'run', '--config', 'vitest.int.config.ts', ...VITEST_RETRY], true],
    ['int-model', INT_MODEL, true],
    ['build', ['npm', 'run', 'build'], true],
    ['e2e', ['npx', 'playwright', 'test', '--project=e2e', ...PW_RETRY], true],
    ['accept', ['npx', 'playwright', 'test', '--project=accept', ...PW_RETRY], true],
  ]);
  const out = [['typecheck', ['npm', 'run', 'typecheck']]];
  // ponytail: a small unit selection skips the gate lock; only the whole unit suite counts as heavy.
  if (files('unit').length) out.push(['unit', ['npx', 'vitest', 'run', ...files('unit')]]);
  const int = files('int').filter((f) => !MODEL_INT.includes(f));
  if (int.length) out.push(['int', ['npx', 'vitest', 'run', '--config', 'vitest.int.config.ts', ...VITEST_RETRY, ...int], true]);
  if (files('int').some((f) => MODEL_INT.includes(f))) out.push(['int-model', INT_MODEL, true]);
  if (p.build || [...files('unit'), ...files('int')].some((f) => NEEDS_BUILD.includes(f))) out.push(['build', ['npm', 'run', 'build'], true]);
  if (files('e2e').length) out.push(['e2e', ['npx', 'playwright', 'test', '--project=e2e', ...PW_RETRY, ...files('e2e')], true]);
  if (files('accept').length) out.push(['accept', ['npx', 'playwright', 'test', '--project=accept', ...PW_RETRY, ...files('accept')], true]);
  return ordered(out);
}

// The FLAKY: lines for what the flaky reporter wrote: each test once, in the order it passed on a retry.
export function flakyReport(text) {
  const tests = [...new Set(text.split('\n').filter(Boolean))];
  return tests.length ? [`FLAKY: ${tests.length} test${tests.length === 1 ? '' : 's'} passed only on a retry`, ...tests.map((t) => `  - ${t}`)] : [];
}

// A Playwright step that exited non-zero passes anyway when every test passed (or passed on its retry) and every error
// outside a test was a teardown timeout: Electron closing slowly on a loaded Mac, after its tests were done. Playwright
// words it "Worker teardown timeout …", or "Fixture "x" timeout … during teardown" for a worker fixture.
// Each such error becomes a FLAKY line naming the spec its worker ran last, so a real leak still shows, run after run.
// `report` is what scripts/flaky-reporter.mjs wrote to SB_GATE_REPORT_FILE.
const TEARDOWN = /^(Worker teardown timeout of \d+ms exceeded|Fixture "[^"]+" timeout of \d+ms exceeded during teardown)/;
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, ''); // the reporter's messages can carry terminal colours
export function teardownOnly(report) {
  const entries = report.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const end = entries.find((e) => e.end);
  const errors = entries.filter((e) => 'error' in e).map((e) => plain(e.error));
  if (!end || end.failed > 0 || !errors.length || !errors.every((e) => TEARDOWN.test(e))) return { ok: false, flaky: [] };
  const flaky = errors.map((e) => {
    const specs = [...e.matchAll(/(\S+\.spec\.[cm]?[jt]s):\d+:\d+/g)];
    return `${specs.length ? specs.at(-1)[1] : 'unknown spec'}: worker teardown timeout (${e.split('\n')[0]})`;
  });
  return { ok: true, flaky };
}

// Whether a full pass in the checkout at `cwd` may be recorded: only one of main's own history, a commit on main's
// first-parent line (not a branch's, even one merged since), tested with no uncommitted changes outside docs/. The
// record lands in the main checkout whichever worktree ran, so a branch's pass must not count as main's.
export function recordable(cwd) {
  const g = (...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
  const head = g('rev-parse', 'HEAD');
  let line;
  try { line = g('rev-list', '--first-parent', 'main').split('\n'); } catch { return { ok: false, why: 'there is no main branch' }; }
  if (!line.includes(head)) return { ok: false, why: `HEAD ${head.slice(0, 7)} is not on main's own history (a branch's run counts only once it is main)` };
  if (g('status', '--porcelain', '--untracked-files=no', '--', '.', ':(exclude)docs/')) return { ok: false, why: 'the tree has uncommitted changes, so the run tested something that is not a commit' };
  return { ok: true, head };
}

// Writes the record ship.sh checks and, beside it, the flaky list of the same run (empty when none was).
export function recordFullGate(dir, version, sha, flaky, now = new Date()) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'last-full-gate'), `${version} ${sha} ${now.toISOString()}\n`);
  fs.writeFileSync(path.join(dir, 'last-full-gate-flaky'), flaky.map((l) => `${l}\n`).join(''));
  return path.join(dir, 'last-full-gate');
}

async function main(argv) {
  let base, files, dry = false, full = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') dry = true;
    else if (a === '--full') full = true;
    else if (a === '--base') base = argv[++i];
    else if (a === '--files') { files = argv.slice(i + 1); break; }
    else { console.error('usage: npm run test:impact -- [--dry-run] [--full] [--base <ref> | --files a b ...]'); return 2; }
  }
  if (!base && !files) base = git('merge-base', 'main', 'HEAD')[0];
  const changed = files ?? changedFiles(base);
  const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/impact-map.json'), 'utf8'));
  const p = plan(changed, map, testFiles());
  if (full) { p.full = true; p.escalate.unshift('--full'); }

  if (!p.full) {
    const [unit, int] = await Promise.all([related('vitest.config.ts', p.related), related('vitest.int.config.ts', p.related)]);
    for (const [s, list] of [['unit', unit], ['int', int]]) for (const f of list) (p[s].get(f) ?? p[s].set(f, new Set()).get(f)).add('related');
  }

  const n = changed.length;
  console.log(`changed: ${n} file${n === 1 ? '' : 's'}${files ? ' (--files)' : ` since ${base.slice(0, 7)}`}`);
  if (p.full) {
    console.log('FULL: every suite runs, because');
    for (const why of p.escalate) console.log(`  - ${why}`);
  } else if (n === p.skipped.length) {
    console.log(`→ ${n ? 'docs only' : 'nothing changed'}: typecheck only`);
  } else {
    console.log(`→ unit: ${summarize(p.unit)}\n· int: ${summarize(p.int)}\n· e2e: ${summarize(p.e2e)}\n· accept: ${summarize(p.accept)}`);
  }
  const todo = steps(p);
  const held = process.env.SB_GATE_HELD ? ', already held' : '';
  console.log(`steps: ${todo.map(([name, , heavy]) => (heavy ? `${name} (gate lock${held})` : name)).join(' → ')}`);
  if (dry) return 0;

  const flakyFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-flaky-')), 'flaky');
  fs.writeFileSync(flakyFile, '');
  const env = { ...process.env, SB_FLAKY_FILE: flakyFile };
  let failed;
  for (const [name, cmd, heavy] of todo) {
    const run = heavy ? ['sh', LOCK, ...cmd] : cmd;
    console.log(`\ntest-impact: ${name}: ${run.join(' ')}`);
    const reportFile = path.join(path.dirname(flakyFile), `${name}.report`);
    fs.writeFileSync(reportFile, '');
    const r = spawnSync(run[0], run.slice(1), { cwd: ROOT, stdio: 'inherit', env: { ...env, SB_GATE_REPORT_FILE: reportFile } });
    if (r.status !== 0) {
      const t = teardownOnly(fs.readFileSync(reportFile, 'utf8'));
      if (!t.ok) { failed = { name, code: r.status || 1 }; break; }
      console.log(`test-impact: ${name} passed; its only errors were ${t.flaky.length} worker teardown timeout(s), listed under FLAKY`);
      fs.appendFileSync(flakyFile, t.flaky.map((l) => `${l}\n`).join(''));
    }
    // From here on out/ is this run's own: tests that read it must not skip it as stale (tests/helpers/build-fresh.ts).
    if (name === 'build') env.SB_BUILD_FRESH = '1';
  }
  const flaky = flakyReport(fs.readFileSync(flakyFile, 'utf8'));
  if (flaky.length) console.log(`\n${flaky.join('\n')}`);
  if (failed) { console.error(`test-impact: ${failed.name} failed`); return failed.code; }
  if (p.full) {
    const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    const r = recordable(ROOT);
    if (r.ok) {
      const main = path.dirname(git('rev-parse', '--path-format=absolute', '--git-common-dir')[0]);
      const file = recordFullGate(path.join(main, '.superpowers'), version, r.head, flaky);
      console.log(`test-impact: recorded a full pass at ${version} (${r.head.slice(0, 7)}) in ${file}${flaky.length ? ' (flaky list beside it)' : ''}`);
    } else {
      console.log(`test-impact: a full pass, but not recorded for ship: ${r.why}`);
    }
  }
  console.log(`test-impact: passed${flaky.length ? ', with flaky tests (above)' : ''}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
