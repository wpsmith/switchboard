// The test selector (scripts/test-impact.mjs) and its map (tests/impact-map.json), on made-up changed-file lists.
// The test files it picks from are the real ones from git, so a map glob that matches nothing shows up here.
import { describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { plan } from '../../scripts/test-impact.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const MAP = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/impact-map.json'), 'utf8'));
const tracked = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
const TESTS = {
  unit: tracked.filter((f) => /^tests\/unit\/.*\.test\.ts$/.test(f)),
  int: tracked.filter((f) => /^tests\/integration\/.*\.test\.ts$/.test(f)),
  e2e: tracked.filter((f) => /^tests\/e2e\/.*\.spec\.ts$/.test(f)),
  accept: tracked.filter((f) => /^tests\/acceptance\/.*\.accept\.spec\.ts$/.test(f)),
};
const run = (...changed: string[]) => plan(changed, MAP, TESTS);
const names = (m: Map<string, unknown>) => [...m.keys()].map((f) => path.basename(f)).sort();
// A path a glob matches: src/renderer/home/** -> src/renderer/home/a, build/logo-*.svg -> build/logo-x.svg.
const sample = (glob: string) => glob.replace('**', 'a').replace('*', 'x');

describe('map rules', () => {
  test.each(MAP.rules.flatMap((r: { files: string[] }) => r.files.map((g) => [g])))('%s selects without escalating', (glob) => {
    const p = run(sample(glob));
    expect(p.escalate).toEqual([]);
    expect(p.full).toBe(false);
  });

  test('every glob in a rule matches at least one test file', () => {
    for (const r of MAP.rules) for (const s of ['unit', 'int', 'e2e', 'accept'] as const) {
      if (!Array.isArray(r[s])) continue;
      for (const g of r[s]) expect(TESTS[s].some((t) => path.matchesGlob(t, g)), `${s} ${g}`).toBe(true);
    }
  });

  test('home: the home specs and the home feed acceptance', () => {
    for (const f of ['src/renderer/home/cards.ts', 'src/renderer/views/home.ts']) {
      const p = run(f);
      const ask = f === 'src/renderer/home/cards.ts' ? ['ask-status-all.spec.ts', 'ask-status-home.spec.ts'] : []; // the feed's Ask for status, and Ask all running's running agents
      const cafe = f === 'src/renderer/views/home.ts' ? ['cafe-beta.spec.ts', 'cafe-flag.spec.ts', 'cafe-modes.spec.ts', 'cafe-motion.spec.ts', 'cafe-moves.spec.ts', 'cafe-pause.spec.ts', 'cafe-points.spec.ts', 'cafe-room.spec.ts', 'cafe-sounds.spec.ts', 'cafe-state.spec.ts', 'cafe-talk.spec.ts', 'cafe-walk.spec.ts'] : []; // the Café's specs (their own rule, tests/e2e/cafe*.spec.ts)
      expect(names(p.e2e)).toEqual([...ask, ...cafe, 'home-card-markdown.spec.ts', 'home-feed.spec.ts', 'home-focus.spec.ts', 'home-overview.spec.ts', 'home-parity.spec.ts', 'home-permission-outcome.spec.ts', 'home-shell.spec.ts', 'idle-redraw.spec.ts']); // the last: no redraw for the same Snapshot
      expect(names(p.accept)).toEqual(['home-feed.accept.spec.ts']);
      expect(p.build).toBe(true);
    }
  });

  test('sidebar: core-ui, sidebar-*, trash among them', () => {
    expect(names(run('src/renderer/views/sidebar.ts').e2e)).toEqual(expect.arrayContaining(['core-ui.spec.ts', 'sidebar-collapse.spec.ts', 'trash.spec.ts']));
  });

  test('cli: cli-* and commands, and the stage5-cli acceptance', () => {
    for (const f of ['src/main/cli/install.ts', 'src/cli/argv.ts']) {
      const p = run(f);
      expect(names(p.e2e)).toEqual(['cli-install.spec.ts', 'commands.spec.ts']);
      expect(names(p.accept)).toEqual(['stage5-cli.accept.spec.ts']);
    }
  });

  test('setup: its screen, the settings modal and the hook offer', () => {
    for (const f of ['src/main/setup/checklist.ts', 'src/renderer/views/setup.ts']) {
      expect(names(run(f).e2e)).toEqual(expect.arrayContaining(['hook-setup.spec.ts', 'settings-modal.spec.ts', 'setup.spec.ts']));
    }
  });

  test('claude settings: claude-* e2e', () => {
    for (const f of ['src/main/claude-settings/service.ts', 'src/renderer/claude/monaco.ts']) {
      expect(names(run(f).e2e)).toContain('claude-monaco.spec.ts');
    }
    expect(names(run('src/renderer/claude/monaco.ts').unit)).toEqual(['build-monaco.test.ts']);
  });

  test('"all" picks the whole suite', () => {
    expect(run('src/renderer/styles.css').e2e.size).toBe(TESTS.e2e.length);
    expect(run('src/main/sessions/panes.ts').accept.size).toBe(TESTS.accept.length);
  });

  test('main-process code with no UI runs acceptance only, and no e2e', () => {
    const p = run('src/main/asks/rules.ts');
    expect(p.e2e.size).toBe(0);
    expect(p.accept.size).toBeGreaterThan(0);
    expect(p.related).toEqual(['src/main/asks/rules.ts']);
  });

  test('a script a test reads (not imports) picks that test', () => {
    expect(names(run('scripts/ship.sh').int)).toEqual(['release.int.test.ts', 'ship.int.test.ts']);
    expect(run('scripts/ship.sh').build).toBe(false);
  });

  test('the reason names the map glob', () => {
    const why = run('src/renderer/home/cards.ts').e2e.get('tests/e2e/home-feed.spec.ts')!;
    expect([...why]).toEqual(['tests/e2e/home-*.spec.ts (map: src/renderer/home/**)']);
  });
});

describe('escalation', () => {
  const RISKY = [
    'src/shared/types.ts', 'src/shared/ipc.ts', 'src/preload/index.ts', 'src/preload/panel.ts', 'src/main/index.ts',
    'src/main/core.ts', 'src/main/fake-core.ts', 'src/main/store/db.ts', 'src/main/send/sender.ts', 'src/main/send/keys.ts',
    'src/main/transcript/parse.ts', 'package.json', 'package-lock.json', 'electron.vite.config.ts', 'electron-builder.yml',
    'tests/e2e/app.ts', 'tests/acceptance/harness.ts', 'tests/stubs/claude', 'playwright.config.ts',
  ];
  test.each(RISKY)('%s runs everything and says why', (f) => {
    const p = run('src/renderer/home/cards.ts', f);
    expect(p.full).toBe(true);
    expect(p.build).toBe(true);
    expect(p.escalate).toHaveLength(1);
    expect(p.escalate[0]).toMatch(new RegExp(`^${f.replace(/\./g, '\\.')}: \\w`));
  });

  test.each(MAP.escalate.map((e: { files: string[]; why: string }) => [e.files[0], e.why]))('map entry %s escalates', (glob, why) => {
    expect(run(sample(glob)).escalate).toEqual([`${sample(glob)}: ${why}`]);
  });

  test('a source file no rule covers escalates', () => {
    const p = run('src/main/brand-new.ts');
    expect(p.full).toBe(true);
    expect(p.escalate).toEqual(['src/main/brand-new.ts: no rule in tests/impact-map.json covers it']);
  });
});

describe('docs and tests', () => {
  test('docs only: nothing but the typecheck', () => {
    const p = run('docs/designs/home-feed.html', 'README.md', 'docs/plans/x.md');
    expect(p.skipped).toHaveLength(3);
    expect(p.full).toBe(false);
    expect(p.build).toBe(false);
    for (const s of ['unit', 'int', 'e2e', 'accept'] as const) expect(p[s].size).toBe(0);
    expect(p.related).toEqual([]);
  });

  test('nothing changed: nothing runs', () => {
    const p = run();
    expect(p.full).toBe(false);
    expect(p.build).toBe(false);
  });

  test('changed test files run themselves, and a spec needs a build', () => {
    const p = run('tests/e2e/trash.spec.ts', 'tests/unit/shared/when.test.ts', 'tests/integration/tunnel.int.test.ts', 'tests/acceptance/stage3.accept.spec.ts');
    expect(names(p.e2e)).toEqual(['trash.spec.ts']);
    expect(names(p.unit)).toEqual(['when.test.ts']);
    expect(names(p.int)).toEqual(['tunnel.int.test.ts']);
    expect(names(p.accept)).toEqual(['stage3.accept.spec.ts']);
    expect(p.build).toBe(true);
    expect(p.full).toBe(false);
  });

  test('a unit test only: no build', () => {
    expect(run('tests/unit/shared/when.test.ts').build).toBe(false);
  });

  test('a test helper goes to vitest related, not to escalation', () => {
    const p = run('tests/helpers/settings.ts');
    expect(p.full).toBe(false);
    expect(p.related).toEqual(['tests/helpers/settings.ts']);
  });
});

describe('completeness', () => {
  // A catch-all ("all") doesn't count: each spec must be named by a rule of its own, so a new spec can't
  // quietly run only on full gates.
  test.each([...TESTS.e2e, ...TESTS.accept])('%s is in a map rule', (spec) => {
    const suite = spec.startsWith('tests/acceptance/') ? 'accept' : 'e2e';
    const named = MAP.rules.some((r: Record<string, unknown>) => Array.isArray(r[suite]) && (r[suite] as string[]).some((g) => path.matchesGlob(spec, g)));
    expect(named).toBe(true);
  });

  test('every tracked src/ file is covered by a rule or an escalation', () => {
    const missing = tracked.filter((f) => f.startsWith('src/')).filter((f) => run(f).escalate.some((w: string) => w.endsWith('no rule in tests/impact-map.json covers it')));
    expect(missing).toEqual([]);
  });
});
