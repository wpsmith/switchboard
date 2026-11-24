import { describe, it, expect } from 'vitest';
import { projectInsights, userInsights, lineOfRule, UNUSED_DAYS } from '../../../src/main/claude-settings/insights';
import { prefixGroup, type Proposal } from '../../../src/main/claude-settings/grouping';
import type { Lists, ToolUseRecord } from '../../../src/main/claude-settings/rules';
import type { Suggestion } from '../../../src/shared/claude-settings';

const P = '/Users/me/Projects/demo/api-7a';
const ctx = { project: P, home: '/Users/me' };
const DAY = 86_400_000;
const NOW = new Date(2026, 10, 22, 12).getTime();
const EMPTY: Lists = { allow: [], deny: [], ask: [] };
const L = (l: Partial<Lists> = {}): Lists => ({ ...EMPTY, ...l });
const file = (l: Partial<Lists> = {}) => JSON.stringify({ permissions: L(l) }, null, 2);

const use = (tool: string, more: Partial<ToolUseRecord> = {}): ToolUseRecord => ({ tool, outcome: 'ran', sessionId: 's0', ts: NOW - DAY, ...more });
const bash = (command: string, more: Partial<ToolUseRecord> = {}) => use('Bash', { command, ...more });
const rejected = (command: string, sessionId = 's0') => bash(command, { outcome: 'rejected', sessionId });
const times = (k: number, f: (i: number) => ToolUseRecord) => Array.from({ length: k }, (_, i) => f(i));

interface Opts {
  kind?: 'claude-project' | 'claude-local';
  own?: Partial<Lists>;
  managed?: Partial<Lists> | null;
  managedOnly?: boolean;
  user?: Partial<Lists>;
  project?: Partial<Lists>;
  uses?: ToolUseRecord[];
  proposals?: Proposal[];
  since?: number | null;
  lastMatched?: Record<string, number>;
}
function run(o: Opts = {}) {
  const uses = o.uses ?? [];
  return projectInsights({
    kind: o.kind ?? 'claude-project',
    text: file(o.own),
    layers: { managed: o.managed ? L(o.managed) : null, managedOnly: o.managedOnly ?? false, user: L(o.user), project: L(o.project), local: L() },
    uses,
    proposals: o.proposals ?? prefixGroup(uses, ':*', ctx),
    history: { since: o.since === undefined ? NOW - 200 * DAY : o.since, lastMatched: o.lastMatched ?? {} },
    ctx,
    now: NOW
  });
}
const section = (s: Suggestion[], name: Suggestion['section']) => s.filter((x) => x.section === name);
const byRule = (s: Suggestion[], rule: string) => s.find((x) => x.rule === rule);

describe('projectInsights: allow', () => {
  const npmTest = times(41, (i) => bash(i % 2 ? 'npm test' : `npm test -- t${i}`, { sessionId: `s${i % 6}` }));

  it('groups approved uses into a ranked suggestion with its counts and risk', () => {
    const r = run({ uses: [...npmTest, bash('git status'), bash('git status')] });
    const allow = section(r.suggestions, 'allow');
    expect(allow.map((s) => s.rule)).toEqual(['Bash(npm test:*)', 'Bash(git status:*)']);
    expect(allow[0]).toMatchObject({
      key: 'allow:allow:Bash(npm test:*)', action: 'add', list: 'allow', uses: 41, sessions: 6, promptsSaved: 41, risk: 'medium', wide: true,
      what: 'Lets Claude run any command starting with npm test.'
    });
  });

  it("leaves out what the user file already allows, and counts it toward current", () => {
    const r = run({ uses: npmTest, user: { allow: ['Bash(npm test:*)'] } });
    expect(section(r.suggestions, 'allow')).toEqual([]);
    expect(r.coverage).toEqual({ rules: 0, pct: 100, current: 100 });
  });

  it('works out coverage now and with the suggestions', () => {
    const uses = [...times(4, () => bash('git status')), ...times(5, () => bash('npm test')), bash('make')];
    const r = run({ own: { allow: ['Bash(git status)'] }, uses, proposals: [{ rule: 'Bash(npm test:*)', list: 'allow', covers: [4, 5, 6, 7, 8] }] });
    expect(r.coverage).toEqual({ rules: 1, pct: 90, current: 40 });
    expect(run({}).coverage).toEqual({ rules: 0, pct: 0, current: 0 });
  });

  it('counts a read outside the project, never one inside', () => {
    const r = run({ uses: [use('Read', { path: `${P}/src/a.ts` }), use('Read', { path: '/etc/hosts' })] });
    expect(section(r.suggestions, 'allow').map((s) => s.rule)).toEqual(['Read(//etc/**)']);
  });

  it('never produces a rule wider than what was observed: one that would let a rejected use through goes', () => {
    const uses = [bash('npm test'), bash('npm run lint'), rejected('npm publish')];
    const r = run({ uses, proposals: [{ rule: 'Bash(npm:*)', list: 'allow', covers: [0, 1] }] });
    expect(section(r.suggestions, 'allow')).toEqual([]);
  });

  it('drops a claimed use the rule does not match, and a rule left with none', () => {
    const uses = [bash('npm test'), bash('git status')];
    const r = run({ uses, proposals: [{ rule: 'Bash(npm test:*)', list: 'allow', covers: [0, 1] }, { rule: 'Bash(make:*)', list: 'allow', covers: [1] }] });
    expect(section(r.suggestions, 'allow').map((s) => [s.rule, s.uses])).toEqual([['Bash(npm test:*)', 1]]);
  });

  it('never suggests the never-suggested list: a bare Bash, a whole MCP server', () => {
    const uses = [bash('npm test'), use('mcp__tracker__create_issue')];
    const proposals: Proposal[] = [
      { rule: 'Bash', list: 'allow', covers: [0] },
      { rule: 'Bash(*)', list: 'allow', covers: [0] },
      { rule: 'mcp__tracker', list: 'allow', covers: [1] },
      { rule: 'mcp__tracker__*', list: 'allow', covers: [1] }
    ];
    expect(section(run({ uses, proposals }).suggestions, 'allow')).toEqual([]);
  });

  it('never lowers the risk floor', () => {
    const r = run({ uses: [bash('curl -s https://example.com')], proposals: [{ rule: 'Bash(curl:*)', list: 'allow', covers: [0], risk: 'low', what: 'Fetch a page.' }] });
    expect(byRule(r.suggestions, 'Bash(curl:*)')).toMatchObject({ risk: 'high', what: 'Fetch a page.' });
    const higher = run({ uses: [bash('npm test')], proposals: [{ rule: 'Bash(npm test)', list: 'allow', covers: [0], risk: 'high' }] });
    expect(byRule(higher.suggestions, 'Bash(npm test)')?.risk).toBe('high');
  });

  it('drops a suggestion that overlaps a managed deny', () => {
    const r = run({ uses: [bash('npm test')], managed: { deny: ['Bash(npm test --watch:*)'] } });
    expect(section(r.suggestions, 'allow')).toEqual([]);
  });

  it('drops a suggestion a managed deny blocks, and flags an allow it overrides', () => {
    const r = run({ uses: [bash('npm test')], own: { allow: ['Bash(npm run:*)'] }, managed: { deny: ['Bash(npm:*)'] } });
    expect(section(r.suggestions, 'allow')).toEqual([]);
    expect(byRule(r.suggestions, 'Bash(npm run:*)')).toMatchObject({ section: 'cleanup', label: 'Overridden', action: 'remove' });
  });

  it('gives only a banner when managed rules are the only ones', () => {
    const r = run({ uses: [bash('npm test')], managedOnly: true, managed: {} });
    expect(r).toMatchObject({ banner: "Your organisation's rules are the only ones Claude uses here.", suggestions: [] });
  });

  it("carries the refiner's grouping and summary, else prefix grouping", () => {
    expect(run({ uses: [bash('npm test')] })).not.toHaveProperty('summary');
    expect(run({ uses: [bash('npm test')] }).grouping).toEqual({ by: 'prefix' });
    const uses = [bash('npm test')];
    const r = projectInsights({
      kind: 'claude-project', text: file(), layers: { managed: null, managedOnly: false, user: L(), project: L(), local: L() }, uses,
      proposals: prefixGroup(uses, ':*', ctx), history: { since: null, lastMatched: {} }, ctx, now: NOW,
      grouping: { by: 'model', model: 'qwen3', refining: false }, summary: 'Mostly tests.'
    });
    expect(r).toMatchObject({ grouping: { by: 'model', model: 'qwen3', refining: false }, summary: 'Mostly tests.' });
  });

  it('reads the file being edited, not the layer it replaces', () => {
    const uses = [bash('npm test')];
    const base = { uses, project: { allow: ['Bash(npm test:*)'] } };
    expect(section(run(base).suggestions, 'allow')).toHaveLength(1);
    expect(section(run({ ...base, kind: 'claude-local', project: {} , own: { allow: ['Bash(npm test:*)'] } }).suggestions, 'allow')).toEqual([]);
  });
});

describe('projectInsights: deny', () => {
  it('offers the group when it would block no approved use', () => {
    const r = run({ uses: [rejected('npm publish', 'a'), rejected('npm publish', 'b')] });
    expect(section(r.suggestions, 'deny')).toEqual([
      expect.objectContaining({ key: 'deny:deny:Bash(npm publish:*)', action: 'add', list: 'deny', rule: 'Bash(npm publish:*)', rejected: 2, sessions: 2, blocksApproved: 0 })
    ]);
  });

  it('offers the exact command when the group would block an approved use, naming the wider rule', () => {
    const r = run({ uses: [rejected('npm publish'), rejected('npm publish'), bash('npm publish --dry-run')] });
    expect(section(r.suggestions, 'deny')).toEqual([
      expect.objectContaining({
        rule: 'Bash(npm publish)', rejected: 2, blocksApproved: 0,
        reason: 'Bash(npm publish:*) would also have blocked 1 approved use, so the exact command is offered.'
      })
    ]);
  });

  it('counts blocked uses loosely: any part of a compound command, past an assignment', () => {
    const uses = [rejected('npm publish'), bash('cd pkg && npm publish --dry-run'), bash('NODE_ENV=ci npm publish --tag next')];
    expect(section(run({ uses }).suggestions, 'deny')[0]).toMatchObject({
      rule: 'Bash(npm publish)', reason: 'Bash(npm publish:*) would also have blocked 2 approved uses, so the exact command is offered.'
    });
  });

  it('drops a deny already covered by a deny', () => {
    expect(section(run({ uses: [rejected('npm publish')], user: { deny: ['Bash(npm:*)'] } }).suggestions, 'deny')).toEqual([]);
  });
});

describe('projectInsights: clean-up', () => {
  const used = (rules: string[]) => Object.fromEntries(rules.map((r) => [r, NOW - DAY]));
  const label = (o: Opts, rule: string) => {
    const s = run({ ...o, lastMatched: { ...used([...(o.own?.allow ?? []), ...(o.own?.deny ?? [])]), ...o.lastMatched } }).suggestions;
    return byRule(section(s, 'cleanup'), rule);
  };

  it('Duplicate: listed twice, or covered by another rule in the same list', () => {
    expect(label({ own: { allow: ['Bash(a)', 'Bash(a)'] } }, 'Bash(a)')).toMatchObject({ label: 'Duplicate', action: 'remove', with: ['Bash(a)'] });
    expect(label({ own: { deny: ['Bash(a)', 'Bash(a)'] } }, 'Bash(a)')).toMatchObject({ label: 'Duplicate', list: 'deny' });
    expect(label({ own: { allow: ['Bash(npm:*)', 'Bash(npm test:*)'] } }, 'Bash(npm test:*)')).toMatchObject({ label: 'Duplicate', action: 'remove' });
    expect(label({ own: { allow: ['Bash(npm:*)', 'Bash(npm test:*)'] } }, 'Bash(npm:*)')).toBeUndefined();
  });

  it('flags only the second of two rules that cover each other', () => {
    const s = run({ own: { allow: ['Bash(x:*)', 'Bash(x *)'] }, lastMatched: used(['Bash(x:*)', 'Bash(x *)']) }).suggestions;
    expect(section(s, 'cleanup').map((x) => x.rule)).toEqual(['Bash(x *)']);
  });

  it('Contradiction: an allow overlapping a deny or ask in any layer', () => {
    expect(label({ own: { allow: ['Bash(git push:*)'] }, user: { deny: ['Bash(git push --force:*)'] } }, 'Bash(git push:*)')).toMatchObject({ label: 'Contradiction', action: 'remove' });
    expect(label({ own: { allow: ['Bash(git push)'], ask: ['Bash(git:*)'] } }, 'Bash(git push)')).toMatchObject({ label: 'Contradiction' });
  });

  it('Covered by user settings, and by settings.json for a local file', () => {
    expect(label({ own: { allow: ['Bash(npm test:*)'] }, user: { allow: ['Bash(npm:*)'] } }, 'Bash(npm test:*)')).toMatchObject({ label: 'Covered by user settings' });
    expect(label({ kind: 'claude-local', own: { allow: ['Bash(npm test:*)'] }, project: { allow: ['Bash(npm:*)'] } }, 'Bash(npm test:*)')).toMatchObject({ label: 'Covered by settings.json' });
    expect(label({ own: { allow: ['Bash(npm test:*)'] }, project: { allow: ['Bash(npm:*)'] } }, 'Bash(npm test:*)')).toBeUndefined();
  });

  it("doesn't call a project /x rule covered by the user's /x, which means ~/.claude/x", () => {
    expect(label({ own: { allow: ['Edit(/src/**)'] }, user: { allow: ['Edit(/src/**)'] } }, 'Edit(/src/**)')).toBeUndefined();
    expect(label({ own: { allow: ['Edit(src/**)'] }, user: { allow: ['Edit(src/**)'] } }, 'Edit(src/**)')).toMatchObject({ label: 'Covered by user settings' });
    expect(label({ own: { allow: ['Edit(/src/**)'] }, user: { allow: [`Edit(/${P}/**)`] } }, 'Edit(/src/**)')).toMatchObject({ label: 'Covered by user settings' });
  });

  it('Wider than what ran: Replace with the narrower rules', () => {
    const uses = [bash('git status'), bash('git status --short'), bash('git diff')];
    expect(label({ own: { allow: ['Bash(git:*)'] }, uses }, 'Bash(git:*)')).toMatchObject({
      label: 'Wider than what ran', action: 'replace', with: ['Bash(git status:*)', 'Bash(git diff:*)']
    });
    expect(label({ own: { allow: ['Bash(git:*)'] }, uses: [bash('git status')] }, 'Bash(git:*)')).toBeUndefined();
  });

  it('Unused: no use in 90 days, or since history starts', () => {
    const since = NOW - 20 * DAY;
    const s = (o: Opts) => byRule(section(run(o).suggestions, 'cleanup'), 'Bash(make deploy:*)');
    expect(s({ own: { allow: ['Bash(make deploy:*)'] }, since })).toMatchObject({
      label: 'Unused', action: 'remove', reason: 'No use in the last 20 days (history starts 2 Nov 2026).'
    });
    expect(s({ own: { allow: ['Bash(make deploy:*)'] } })?.reason).toBe(`No use in the last ${UNUSED_DAYS} days.`);
    expect(s({ own: { allow: ['Bash(make deploy:*)'] }, lastMatched: { 'Bash(make deploy:*)': NOW - 89 * DAY } })).toBeUndefined();
    expect(s({ own: { allow: ['Bash(make deploy:*)'] }, uses: [bash('make deploy')] })).toBeUndefined();
  });

  it('gives each rule only its first label', () => {
    const s = run({ own: { allow: ['Bash(npm:*)', 'Bash(npm test:*)'] }, user: { allow: ['Bash(npm test:*)'] }, lastMatched: used(['Bash(npm:*)', 'Bash(npm test:*)']) }).suggestions;
    expect(section(s, 'cleanup').filter((x) => x.rule === 'Bash(npm test:*)').map((x) => x.label)).toEqual(['Duplicate']);
  });
});

describe('userInsights', () => {
  const proj = (name: string, l: Partial<Lists>, kind = 'settings.json', extra: object = {}) => ({
    path: `/Users/me/Projects/demo/${name}/.claude/${kind}`,
    project: `/Users/me/Projects/demo/${name}`,
    text: JSON.stringify({ ...extra, permissions: L(l) }, null, 2),
    hash: `h-${name}-${kind}`
  });
  const run = (user: Partial<Lists>, files: ReturnType<typeof proj>[], managed: Partial<Lists> | null = null) =>
    userInsights({ text: file(user), projectFiles: files, managed: managed && L(managed), managedOnly: false });

  it('promotes a rule in 3 projects, counting :* and " *" as the same, in the form most use', () => {
    const r = run({}, [proj('api-7a', { allow: ['Bash(npm test:*)'] }), proj('docs-91', { allow: ['Bash(npm test:*)'] }), proj('web-b8', { allow: ['Bash(npm test *)'] })]);
    expect(section(r.suggestions, 'promote')).toEqual([
      expect.objectContaining({
        key: 'promote:allow:Bash(npm test:*)', action: 'add', list: 'allow', rule: 'Bash(npm test:*)', risk: 'medium',
        projects: ['/Users/me/Projects/demo/api-7a', '/Users/me/Projects/demo/docs-91', '/Users/me/Projects/demo/web-b8']
      })
    ]);
  });

  it('counts projects, not files, and skips what the user file has or a managed deny blocks', () => {
    const two = [proj('api-7a', { allow: ['Bash(npm test:*)'] }), proj('api-7a', { allow: ['Bash(npm test:*)'] }, 'settings.local.json'), proj('docs-91', { allow: ['Bash(npm test:*)'] })];
    expect(section(run({}, two).suggestions, 'promote')).toEqual([]);
    const three = [...two, proj('web-b8', { allow: ['Bash(npm test *)'] })];
    expect(section(run({ allow: ['Bash(npm test *)'] }, three).suggestions, 'promote')).toEqual([]);
    expect(section(run({}, three, { deny: ['Bash(npm:*)'] }).suggestions, 'promote')).toEqual([]);
    expect(section(run({}, three).suggestions, 'promote')).toHaveLength(1);
  });

  it("never promotes a project's /x path rule, which in the user file would mean ~/.claude/x", () => {
    const files = ['api-7a', 'docs-91', 'web-b8'].map((p) => proj(p, { allow: ['Edit(/src/**)', 'Edit(src/**)'] }));
    expect(section(run({}, files).suggestions, 'promote').map((s) => s.rule)).toEqual(['Edit(src/**)']);
  });

  it('offers Remove from N projects for project rules a saved user rule covers, with their lines', () => {
    const a = proj('api-7a', { allow: ['Bash(ls:*)', 'Bash(npm test:*)'] });
    const b = proj('docs-91', { allow: ['Bash(npm test:*)'] });
    const r = run({ allow: ['Bash(npm test:*)'] }, [a, b, proj('web-b8', { allow: ['Edit(/x/**)'] })]);
    expect(section(r.suggestions, 'covered')).toEqual([
      expect.objectContaining({
        key: 'covered:allow:Bash(npm test:*)', action: 'remove-from-projects', rule: 'Bash(npm test:*)',
        projects: [a.project, b.project],
        targets: [
          { path: a.path, line: 5, rule: 'Bash(npm test:*)', hash: a.hash },
          { path: b.path, line: 4, rule: 'Bash(npm test:*)', hash: b.hash }
        ]
      })
    ]);
    expect(section(run({ allow: ['Edit(/x/**)'] }, [proj('web-b8', { allow: ['Edit(/x/**)'] })]).suggestions, 'covered')).toEqual([]);
  });

  it('finds a user allow against a project deny, and an allow against a deny in the user file', () => {
    const f = proj('api-7a', { deny: ['Bash(rm -rf:*)'] });
    const r = run({ allow: ['Bash(rm:*)'] }, [f]);
    expect(section(r.suggestions, 'conflicts')).toEqual([
      expect.objectContaining({ action: 'open', list: 'allow', rule: 'Bash(rm:*)', reason: 'Deny wins', targets: [{ path: f.path, line: 5, rule: 'Bash(rm -rf:*)', hash: f.hash }] })
    ]);
    expect(section(run({ allow: ['Bash(git push:*)'], deny: ['Bash(git push --force:*)'] }, []).suggestions, 'conflicts')).toEqual([
      expect.objectContaining({ list: 'allow', rule: 'Bash(git push:*)', reason: 'Deny wins: this file also denies Bash(git push --force:*).' })
    ]);
  });

  it('flags a user allow a managed deny overrides', () => {
    expect(section(run({ allow: ['Bash(npm run:*)'] }, [], { deny: ['Bash(npm:*)'] }).suggestions, 'overridden')).toEqual([
      expect.objectContaining({ action: 'remove', label: 'Overridden', rule: 'Bash(npm run:*)' })
    ]);
  });

  it('reads only the permissions lists of project files', () => {
    const files = ['api-7a', 'docs-91', 'web-b8'].map((p) => proj(p, { allow: ['Bash(npm test:*)'] }, 'settings.json', { env: { TOKEN: 's3cret' }, mcpServers: { x: { command: 'x' } } }));
    const out = JSON.stringify(run({ allow: ['Bash(npm:*)'] }, files));
    expect(out).not.toContain('s3cret');
    expect(out).not.toContain('mcpServers');
  });

  it('gives only a banner when managed rules are the only ones', () => {
    expect(userInsights({ text: '{}', projectFiles: [], managed: EMPTY, managedOnly: true })).toMatchObject({
      scope: 'user', banner: "Your organisation's rules are the only ones Claude uses here.", suggestions: []
    });
  });
});

describe('lineOfRule', () => {
  it('gives the 1-based line of the rule in that list, 0 when absent', () => {
    const t = file({ allow: ['Bash(a)'], deny: ['Bash(a)'] });
    expect(lineOfRule(t, 'allow', 'Bash(a)')).toBe(4);
    expect(lineOfRule(t, 'deny', 'Bash(a)')).toBe(7);
    expect(lineOfRule(t, 'ask', 'Bash(a)')).toBe(0);
  });
});
