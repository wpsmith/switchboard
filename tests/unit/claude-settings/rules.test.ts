import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseLine, type TranscriptEntry } from '../../../src/main/transcript/parse';
import {
  toolUseRecord,
  listsOf,
  parseRule,
  ruleMatches,
  anyRuleMatches,
  ruleCovers,
  decide,
  promptWorthy,
  splitCompound,
  ruleReaches,
  type ToolUseRecord,
  type Lists
} from '../../../src/main/claude-settings/rules';

const P = '/Users/me/Projects/demo/api-7a';
const ctx = { project: P, home: '/Users/me' };

const use = (tool: string, more: Partial<ToolUseRecord> = {}): ToolUseRecord => ({ tool, outcome: 'ran', sessionId: 's', ts: 1, ...more });
const bash = (command: string) => use('Bash', { command });
const file = (tool: string, path: string) => use(tool, { path });
const web = (domain: string) => use('WebFetch', { domain });

const entries: TranscriptEntry[] = readFileSync(join(__dirname, '../../fixtures/transcript-permissions.jsonl'), 'utf-8')
  .split('\n')
  .map((l) => parseLine(l))
  .filter((e): e is TranscriptEntry => e !== null);
const fixtureUses = entries.flatMap((e) => e.toolUses.map((u) => toolUseRecord(u, e.cwd, 'ran', undefined, e.sessionId, e.ts)));
const fixture = (tool: string) => fixtureUses.find((u) => u.tool === tool)!;

describe('ruleMatches', () => {
  it.each<[string, ToolUseRecord, boolean]>([
    // a bare tool, and Bash(*)
    ['Bash', bash('rm -rf build'), true],
    ['Bash(*)', bash('anything at all'), true],
    ['Bash', file('Edit', `${P}/a.ts`), false],
    // exact
    ['Bash(npm run build)', bash('npm run build'), true],
    ['Bash(npm run build)', bash('npm run build:prod'), false],
    ['Bash(npm run build)', bash('npm run build --watch'), false],
    ['Bash(npm run build)', bash('  npm run build  '), true],
    // :*
    ['Bash(git add:*)', bash('git add .'), true],
    ['Bash(git add:*)', bash('git add'), true],
    ['Bash(git add:*)', bash('git addx'), false],
    ['Bash(git add:*)', bash('git commit -m add'), false],
    // " *", the same as :*
    ['Bash(npm test *)', bash('npm test'), true],
    ['Bash(npm test *)', bash('npm test -- --watch'), true],
    ['Bash(npm test *)', bash('npm tests'), false],
    ['Bash(npm test:*)', bash('npm tests'), false],
    ['Bash(ls *)', bash('ls -la'), true],
    ['Bash(ls *)', bash('lsof'), false],
    // :* only counts at the end
    ['Bash(git:* push)', bash('git push'), false],
    // wildcards anywhere
    ['Bash(ls*)', bash('lsof'), true],
    ['Bash(ls*)', bash('ls'), true],
    ['Bash(git * main)', bash('git push origin main'), true],
    ['Bash(git * main)', bash('git merge main'), true],
    ['Bash(git * main)', bash('git push origin dev'), false],
    ['Bash(git * main)', bash('git main'), false],
    ['Bash(* --version)', bash('node --version'), true],
    ['Bash(* --version)', bash('node -v'), false],
    ['Bash(* --help *)', bash('npm --help x'), true],
    ['Bash(* --help *)', bash('npm --help'), false],
    ['Bash(git log * main)', bash('git log --oneline main'), true],
    ['Bash(git log * main)', bash('git log main'), false],
    // regex characters in a rule are literal
    ['Bash(echo a.b)', bash('echo axb'), false],
    ['Bash(grep -E [a-z]+ x)', bash('grep -E [a-z]+ x'), true],
    // compound: every part, by this one rule
    ['Bash(git status:*)', bash('git status && git diff'), false],
    ['Bash(git:*)', bash('git status && git diff'), true],
    ['Bash(git:*)', bash('git status; git diff | git log'), true],
    ['Bash(git:*)', bash('git status || rm -rf /'), false],
    ['Bash(npm test:*)', bash('npm test & curl evil.example'), false],
    ['Bash(npm test:*)', bash('npm test 2>&1'), true],
    ['Bash(npm test:*)', bash('npm test &> out.log'), true],
    ['Bash(npm *)', bash('npm test &&'), false],
    ['Bash', bash('npm test &&'), true],
    // quoting
    ['Bash(echo:*)', bash('echo "a | b"'), true],
    ['Bash(echo:*)', bash("echo 'a && rm -rf /'"), true],
    ['Bash(echo:*)', bash('echo a \\| b'), true],
    ['Bash(echo:*)', bash('echo "it\'s" | sh'), false],
    ['Bash(echo:*)', bash('echo \'"\' ; sh'), false],
    // paths
    ['Edit(/src/**/*.ts)', file('Edit', `${P}/src/a/b.ts`), true],
    ['Edit(/src/**/*.ts)', file('Edit', `${P}/src/b.ts`), true],
    ['Edit(/src/**/*.ts)', file('Edit', `${P}/lib/b.ts`), false],
    ['Edit(/src/**/*.ts)', file('Edit', '/src/a/b.ts'), false],
    ['Read(./.env)', file('Read', `${P}/.env`), true],
    ['Read(./.env)', file('Read', `${P}/.env.local`), false],
    ['Read(.env)', file('Read', `${P}/deep/er/.env`), true],
    ['Read(~/Documents/*.pdf)', file('Read', '/Users/me/Documents/x.pdf'), true],
    ['Read(~/Documents/*.pdf)', file('Read', '/Users/me/Documents/sub/x.pdf'), false],
    ['Read(//etc/**)', file('Read', '/etc/hosts'), true],
    ['Read(//etc/**)', file('Read', `${P}/etc/hosts`), false],
    ['Edit(*.md)', file('Edit', `${P}/docs/a.md`), true],
    ['Edit(*.md)', file('Edit', '/Users/me/other/a.md'), false],
    ['Edit(src/**)', file('Edit', `${P}/src/a/b.ts`), true],
    ['Edit(src/**)', file('Edit', `${P}/vendor/src/b.ts`), false],
    ['Edit(./Finance (2024)/**)', file('Edit', `${P}/Finance (2024)/q1.csv`), true],
    // gitignore globs: * and ** match dotfiles, [...] is a class, braces are literal
    ['Edit(src/**)', file('Edit', `${P}/src/.env.local`), true],
    ['Read(/**)', file('Read', `${P}/.git/config`), true],
    ['Edit(src/[ab].ts)', file('Edit', `${P}/src/a.ts`), true],
    ['Edit(src/[ab].ts)', file('Edit', `${P}/src/c.ts`), false],
    ['Edit(src/{a,b}.ts)', file('Edit', `${P}/src/a.ts`), false],
    // Edit rules cover every editing tool; Read rules cover the search tools
    ['Edit(src/**)', file('Write', `${P}/src/new.ts`), true],
    ['Edit(src/**)', file('NotebookEdit', `${P}/src/n.ipynb`), true],
    ['Read(src/**)', file('Grep', `${P}/src/lib`), true],
    ['Read(src/**)', file('Edit', `${P}/src/a.ts`), false],
    // Write(path), Glob(path) and Grep(path) rules never match
    ['Write(src/**)', file('Write', `${P}/src/new.ts`), false],
    ['Grep(src/**)', file('Grep', `${P}/src`), false],
    ['Write', file('Write', `${P}/src/new.ts`), true],
    // domains
    ['WebFetch(domain:docs.example.com)', fixture('WebFetch'), true],
    ['WebFetch(domain:example.com)', fixture('WebFetch'), false],
    ['WebFetch(domain:*.example.com)', fixture('WebFetch'), true],
    ['WebFetch(domain:*.example.com)', web('a.b.example.com'), true],
    ['WebFetch(domain:*.example.com)', web('example.com'), false],
    ['WebFetch(domain:*.example.com)', web('badexample.com'), false],
    ['WebFetch(domain:DOCS.Example.com.)', fixture('WebFetch'), true],
    ['WebFetch(domain:example.*)', web('example.org'), true],
    ['WebFetch(domain:example.*)', web('example.evil.com'), false],
    ['WebFetch(domain:*)', web('anything.test'), true],
    ['WebFetch', web('anything.test'), true],
    // MCP
    ['mcp__github', fixture('mcp__github__search_repositories'), true],
    ['mcp__github__*', fixture('mcp__github__search_repositories'), true],
    ['mcp__github__search_*', fixture('mcp__github__search_repositories'), true],
    ['mcp__github__search_repositories', fixture('mcp__github__search_repositories'), true],
    ['mcp__github__create_issue', fixture('mcp__github__search_repositories'), false],
    ['mcp__git', fixture('mcp__github__search_repositories'), false],
    ['mcp__github(query:x)', fixture('mcp__github__search_repositories'), false],
    // Agent and Skill
    ['Agent(Explore)', use('Agent', { arg: 'Explore' }), true],
    ['Agent(Explore)', use('Agent', { arg: 'Plan' }), false],
    ['Skill(*)', use('Skill', { arg: 'deploy' }), true],
    ['Skill(deploy *)', use('Skill', { arg: 'deploy staging' }), true],
    ['Skill(deploy)', use('Skill', { arg: 'review' }), false],
    // an invalid rule matches nothing
    ['Bash(', bash('x'), false],
    ['Bash()', bash('x'), false],
    ['', bash('x'), false]
  ])('%s against %j is %s', (rule, u, expected) => {
    expect(ruleMatches(rule, u, ctx)).toBe(expected);
  });

  it('reads the fixture uses as the plan describes', () => {
    expect(fixture('Edit').path).toBe(`${P}/src/app.ts`);
    expect(fixture('Read').path).toBe('/etc/hosts');
    expect(fixture('WebFetch').domain).toBe('docs.example.com');
    expect(fixtureUses.map((u) => u.command).filter(Boolean)).toEqual(['npm test', 'npm publish', 'git status && git diff']);
  });
});

// Review Focus 5: a suggested allow must never pass a rejected use, so a rejected use is matched loosely, the way
// deny and ask match (any part, past wrappers and assignments, `dir/**` at any depth). Ran uses stay strict.
describe('a rejected use, matched loosely', () => {
  const rejected = (u: ToolUseRecord): ToolUseRecord => ({ ...u, outcome: 'rejected' });
  it.each<[string, ToolUseRecord]>([
    ['Bash(npm test:*)', bash('timeout 60 npm test -u')],
    ['Bash(npm test:*)', bash('NODE_ENV=test npm test -u')],
    ['Bash(npm test:*)', bash('nice -n 10 npm test')],
    ['Bash(grep:*)', bash('ls | xargs grep secret')],
    ['Bash(npm publish:*)', bash('cd pkg && npm publish')],
    ['Read(secrets/**)', file('Read', `${P}/vendor/secrets/key.pem`)]
  ])('%s reaches %j when it was rejected, not when it ran', (rule, u) => {
    expect(ruleMatches(rule, rejected(u), ctx)).toBe(true);
    expect(anyRuleMatches(['Bash(echo:*)', rule], rejected(u), ctx)).toBe(true);
    expect(ruleReaches(rule, u, ctx)).toBe(true);
    expect(ruleMatches(rule, u, ctx)).toBe(false); // strict: coverage is undercounted, never overclaimed
  });

  it('still needs the rule to match some part', () => {
    expect(ruleMatches('Bash(npm test:*)', rejected(bash('npm publish')), ctx)).toBe(false);
    expect(ruleMatches('Edit(src/**)', rejected(file('Edit', `${P}/lib/a.ts`)), ctx)).toBe(false);
  });
});

describe('anyRuleMatches', () => {
  it('lets a different rule cover each part of a compound command', () => {
    const u = fixtureUses.find((x) => x.command === 'git status && git diff')!;
    expect(ruleMatches('Bash(git status:*)', u, ctx)).toBe(false);
    expect(anyRuleMatches(['Bash(git status:*)', 'Bash(git diff:*)'], u, ctx)).toBe(true);
    expect(anyRuleMatches(['Bash(git status:*)'], u, ctx)).toBe(false);
    expect(anyRuleMatches([], u, ctx)).toBe(false);
  });

  it('needs some rule for a single use', () => {
    expect(anyRuleMatches(['Read(//etc/**)', 'Bash'], fixture('Read'), ctx)).toBe(true);
    expect(anyRuleMatches(['Read(./src/**)'], fixture('Read'), ctx)).toBe(false);
  });
});

describe('splitCompound', () => {
  it.each<[string, string[]]>([
    ['a && b', ['a', 'b']],
    ['a || b; c | d', ['a', 'b', 'c', 'd']],
    ['a |& b & c', ['a', 'b', 'c']],
    ['a\nb', ['a', 'b']],
    ['echo "x | y" | wc', ['echo "x | y"', 'wc']],
    ["echo 'a && b'", ["echo 'a && b'"]],
    ['echo a\\;b', ['echo a\\;b']],
    ['cmd 2>&1 | tee log', ['cmd 2>&1', 'tee log']],
    ['cmd &> log', ['cmd &> log']],
    ['a;', ['a']],
    ['a &&', []],
    ['a || ', []]
  ])('%j splits into %j', (cmd, parts) => {
    expect(splitCompound(cmd)).toEqual(parts);
  });
});

describe('parseRule', () => {
  it.each<[string, ReturnType<typeof parseRule>]>([
    ['Bash', { tool: 'Bash' }],
    ['Bash(npm test:*)', { tool: 'Bash', spec: 'npm test:*' }],
    ['Edit(./Finance (2024)/**)', { tool: 'Edit', spec: './Finance (2024)/**' }],
    ['mcp__github__search_repositories', { tool: 'mcp__github__search_repositories' }],
    ['Bash()', null],
    ['Bash(x', null],
    ['(x)', null],
    ['', null]
  ])('%j', (rule, parsed) => {
    expect(parseRule(rule)).toEqual(parsed);
  });
});

describe('ruleCovers', () => {
  it.each<[string, string, boolean]>([
    ['Bash(git:*)', 'Bash(git status:*)', true],
    ['Bash(git *)', 'Bash(git status:*)', true],
    ['Bash(git:*)', 'Bash(git status)', true],
    ['Bash', 'Bash(x)', true],
    ['Bash(*)', 'Bash(x)', true],
    ['Bash(git status:*)', 'Bash(git:*)', false],
    ['Bash(x)', 'Bash', false],
    ['Bash(npm test)', 'Bash(npm test)', true],
    ['Edit(src/**)', 'Edit(src/a/**)', true],
    ['Edit(src/a/**)', 'Edit(src/**)', false],
    ['Edit(src/**)', 'Read(src/**)', false],
    ['WebFetch(domain:*.example.com)', 'WebFetch(domain:api.example.com)', true],
    ['WebFetch(domain:api.example.com)', 'WebFetch(domain:*.example.com)', false],
    ['mcp__github', 'mcp__github__create_issue', true],
    ['mcp__github__create_issue', 'mcp__github', false],
    ['Skill(*)', 'Skill(deploy)', true],
    ['Agent(Explore)', 'Agent(Plan)', false]
  ])('%s covers %s: %s', (a, b, expected) => {
    expect(ruleCovers(a, b)).toBe(expected);
  });
});

describe('decide', () => {
  const none: Lists = { allow: [], deny: [], ask: [] };
  const layers = (l: Partial<Record<'managed' | 'local' | 'project' | 'user', Partial<Lists>>>) => ({
    managed: l.managed ? { ...none, ...l.managed } : null,
    local: { ...none, ...l.local },
    project: { ...none, ...l.project },
    user: { ...none, ...l.user }
  });

  it('lets a deny in any layer win', () => {
    expect(decide(bash('npm test'), layers({ user: { allow: ['Bash(npm:*)'] }, local: { deny: ['Bash(npm test)'] } }), ctx)).toBe('deny');
  });

  it('puts ask before allow', () => {
    expect(decide(bash('npm test'), layers({ local: { allow: ['Bash(npm test)'] }, user: { ask: ['Bash(npm:*)'] } }), ctx)).toBe('ask');
  });

  it('lets a managed deny beat every allow', () => {
    const l = layers({ managed: { deny: ['WebFetch'] }, local: { allow: ['WebFetch'] }, project: { allow: ['WebFetch(domain:*)'] }, user: { allow: ['WebFetch'] } });
    expect(decide(web('docs.example.com'), l, ctx)).toBe('deny');
  });

  it('allows when some rule covers the use, and prompts (null) otherwise', () => {
    expect(decide(bash('npm test'), layers({ project: { allow: ['Bash(npm test:*)'] } }), ctx)).toBe('allow');
    expect(decide(bash('npm publish'), layers({ project: { allow: ['Bash(npm test:*)'] } }), ctx)).toBeNull();
    expect(decide(bash('npm test'), layers({}), ctx)).toBeNull();
  });

  it('allows a compound command only when every part is allowed, across layers', () => {
    const u = bash('git status && git diff');
    expect(decide(u, layers({ user: { allow: ['Bash(git status:*)'] }, local: { allow: ['Bash(git diff:*)'] } }), ctx)).toBe('allow');
    expect(decide(u, layers({ user: { allow: ['Bash(git status:*)'] } }), ctx)).toBeNull();
  });

  it('denies past wrappers and any leading assignment, and allows only strictly', () => {
    expect(decide(bash('FOO=bar rm -rf tmp'), layers({ project: { deny: ['Bash(rm:*)'] } }), ctx)).toBe('deny');
    expect(decide(bash('timeout 5 git push'), layers({ user: { ask: ['Bash(git push:*)'] } }), ctx)).toBe('ask');
    expect(decide(bash('timeout 5 npm test'), layers({ project: { allow: ['Bash(npm test:*)'] } }), ctx)).toBeNull();
  });

  it("anchors a user file's /x path rule at ~/.claude, a project file's at the project", () => {
    const edit = (p: string) => file('Edit', p);
    expect(decide(edit(`${P}/src/a.ts`), layers({ user: { allow: ['Edit(/src/**)'] } }), ctx)).toBeNull();
    expect(decide(edit('/Users/me/.claude/src/a.ts'), layers({ user: { allow: ['Edit(/src/**)'] } }), ctx)).toBe('allow');
    expect(decide(edit(`${P}/src/a.ts`), layers({ project: { allow: ['Edit(/src/**)'] } }), ctx)).toBe('allow');
    expect(decide(edit(`${P}/src/a.ts`), layers({ user: { allow: ['Edit(//Users/me/Projects/**)'] } }), ctx)).toBe('allow');
  });

  it('denies a compound command when any part is denied', () => {
    expect(decide(bash('git status && rm -rf build'), layers({ user: { allow: ['Bash'] }, project: { deny: ['Bash(rm:*)'] } }), ctx)).toBe('deny');
    expect(decide(bash('ls; git push origin main'), layers({ user: { allow: ['Bash'], ask: ['Bash(git push:*)'] } }), ctx)).toBe('ask');
  });
});

describe('promptWorthy', () => {
  it.each<[string, ToolUseRecord, boolean]>([
    ['a Read inside the project', file('Read', `${P}/src/app.ts`), false],
    ['a Read of the project folder itself', file('Glob', P), false],
    ['a Read of /etc/hosts', fixture('Read'), true],
    ['a Read of a sibling folder that shares the prefix', file('Read', `${P}-old/x`), true],
    ['a Grep outside the project', file('Grep', '/Users/me/other'), true],
    ['TodoWrite', use('TodoWrite'), false],
    ['TaskCreate', use('TaskCreate'), false],
    ['ToolSearch', use('ToolSearch'), false],
    ['ExitPlanMode', use('ExitPlanMode'), false],
    ['Agent', use('Agent', { arg: 'Explore' }), false],
    ['AskUserQuestion', use('AskUserQuestion'), false],
    ['Bash', fixture('Bash'), true],
    ['Edit inside the project', fixture('Edit'), true],
    ['WebFetch', fixture('WebFetch'), true],
    ['an MCP tool', fixture('mcp__github__search_repositories'), true],
    ['Skill', use('Skill', { arg: 'deploy' }), true]
  ])('%s: %s', (_, u, expected) => {
    expect(promptWorthy(u, ctx)).toBe(expected);
  });
});

describe('toolUseRecord', () => {
  it('takes each tool\'s key input, resolving relative paths against cwd', () => {
    const r = (name: string, input: Record<string, unknown>) => toolUseRecord({ name, input, id: 'x' }, P, 'unknown', 'plan', 'sess', 5);
    expect(r('Bash', { command: 'ls' })).toEqual({ tool: 'Bash', command: 'ls', outcome: 'unknown', mode: 'plan', sessionId: 'sess', ts: 5 });
    expect(r('PowerShell', { command: 'Get-ChildItem' }).command).toBe('Get-ChildItem');
    expect(r('Write', { file_path: 'src/x.ts' }).path).toBe(`${P}/src/x.ts`);
    expect(r('MultiEdit', { file_path: '/abs/y.ts' }).path).toBe('/abs/y.ts');
    expect(r('NotebookEdit', { notebook_path: '/abs/n.ipynb' }).path).toBe('/abs/n.ipynb');
    expect(r('Grep', { pattern: 'x' }).path).toBe(P);
    expect(r('Glob', { pattern: '*.ts', path: '/Users/me' }).path).toBe('/Users/me');
    expect(r('LS', { path: 'lib' }).path).toBe(`${P}/lib`);
    expect(r('WebFetch', { url: 'https://Docs.Example.com/a?b=1' }).domain).toBe('docs.example.com');
    expect(r('WebFetch', { url: 'not a url' }).domain).toBeUndefined();
    expect(r('Agent', { subagent_type: 'Explore', prompt: 'p' }).arg).toBe('Explore');
    expect(r('Skill', { skill: 'deploy' }).arg).toBe('deploy');
    expect(r('mcp__github__search_repositories', { query: 'q' })).toEqual({ tool: 'mcp__github__search_repositories', outcome: 'unknown', mode: 'plan', sessionId: 'sess', ts: 5 });
  });
});

describe('listsOf', () => {
  it('keeps only the permissions lists, strings only', () => {
    expect(listsOf({ permissions: { allow: ['Bash', 3], deny: 'x' }, env: { SECRET: 'y' } })).toEqual({ allow: ['Bash'], deny: [], ask: [] });
    expect(listsOf(null)).toEqual({ allow: [], deny: [], ask: [] });
    expect(listsOf({ permissions: { ask: ['Read(//etc/**)'] } })).toEqual({ allow: [], deny: [], ask: ['Read(//etc/**)'] });
  });
});
