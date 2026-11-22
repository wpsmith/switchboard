import { describe, it, expect } from 'vitest';
import { prefixGroup, riskFloor, neverSuggest, ruleForm, whatItAllows } from '../../../src/main/claude-settings/grouping';
import type { ToolUseRecord } from '../../../src/main/claude-settings/rules';

const P = '/Users/me/Projects/demo/api-7a';
const ctx = { project: P, home: '/Users/me' };

const use = (tool: string, more: Partial<ToolUseRecord> = {}): ToolUseRecord => ({ tool, outcome: 'ran', sessionId: 's', ts: 1, ...more });
const bash = (command: string) => use('Bash', { command });
const rules = (uses: ToolUseRecord[], form: ':*' | ' *' = ':*') => prefixGroup(uses, form, ctx).map((p) => [p.rule, p.covers]);

describe('prefixGroup', () => {
  it('groups Bash by the first word and a subcommand, in the given form', () => {
    const uses = ['npm test', 'npm test -- a', 'npm test -- b', 'npm run lint', 'npm run lint -- --fix'].map(bash);
    expect(rules(uses)).toEqual([['Bash(npm test:*)', [0, 1, 2]], ['Bash(npm run:*)', [3, 4]]]);
    expect(rules(uses, ' *')[0][0]).toBe('Bash(npm test *)');
  });

  it('takes no flag or path as a subcommand', () => {
    expect(rules([bash('ls -la')])).toEqual([['Bash(ls:*)', [0]]]);
    expect(rules([bash('cat ./a.txt')])).toEqual([['Bash(cat:*)', [0]]]);
  });

  it('puts a compound use under each of its parts', () => {
    expect(rules([bash('npm test && git status')])).toEqual([['Bash(npm test:*)', [0]], ['Bash(git status:*)', [0]]]);
  });

  it('gives the deepest common folder, inside the project relative', () => {
    expect(rules([use('Edit', { path: `${P}/src/a/x.ts` }), use('Edit', { path: `${P}/src/b/y.ts` })])).toEqual([['Edit(src/**)', [0, 1]]]);
    expect(rules([use('Edit', { path: `${P}/src/a/x.ts` })])).toEqual([['Edit(src/a/**)', [0]]]);
  });

  it('groups each top-level folder on its own, and gives a root file exactly', () => {
    const uses = [use('Edit', { path: `${P}/src/x.ts` }), use('Edit', { path: `${P}/tests/x.test.ts` }), use('Edit', { path: `${P}/package.json` })];
    expect(rules(uses)).toEqual([['Edit(src/**)', [0]], ['Edit(tests/**)', [1]], ['Edit(/package.json)', [2]]]);
  });

  it('uses Edit for every editing tool and Read for the search tools', () => {
    expect(rules([use('Write', { path: `${P}/src/x.ts` }), use('Grep', { path: '/etc/ssl/certs' })])).toEqual([
      ['Edit(src/**)', [0]],
      ['Read(//etc/ssl/**)', [1]]
    ]);
  });

  it('writes a path outside the project absolutely', () => {
    expect(rules([use('Read', { path: '/Users/me/.npm/_logs/a.log' }), use('Read', { path: '/Users/me/.npm/_cacache/b' })])).toEqual([
      ['Read(//Users/me/.npm/**)', [0, 1]]
    ]);
  });

  it('gives one rule per domain, per MCP tool, and per agent or skill', () => {
    expect(rules([use('WebFetch', { domain: 'docs.example.com' }), use('WebFetch', { domain: 'example.org' })])).toEqual([
      ['WebFetch(domain:docs.example.com)', [0]],
      ['WebFetch(domain:example.org)', [1]]
    ]);
    expect(rules([use('mcp__tracker__create_issue'), use('mcp__tracker__list_issues')]).map((r) => r[0])).toEqual([
      'mcp__tracker__create_issue',
      'mcp__tracker__list_issues'
    ]);
    expect(rules([use('Skill', { arg: 'pdf' })])).toEqual([['Skill(pdf)', [0]]]);
  });

  it('puts rejected uses in deny proposals', () => {
    expect(prefixGroup([use('Bash', { command: 'npm publish', outcome: 'rejected' })], ':*', ctx)).toEqual([
      { rule: 'Bash(npm publish:*)', list: 'deny', covers: [0] }
    ]);
  });
});

describe('riskFloor', () => {
  it('is high for shells, interpreters, network tools and rm', () => {
    expect(riskFloor('Bash(curl:*)', ctx)).toBe('high');
    expect(riskFloor('Bash(rm -rf build)', ctx)).toBe('high');
    expect(riskFloor('Bash(/usr/bin/python3 x.py)', ctx)).toBe('high');
  });

  it('is high for an edit outside the project', () => {
    expect(riskFloor('Edit(//etc/**)', ctx)).toBe('high');
    expect(riskFloor('Edit(~/x.txt)', ctx)).toBe('high');
    expect(riskFloor('Edit(../other/**)', ctx)).toBe('high');
    expect(riskFloor(`Edit(/${P}/src/**)`, ctx)).toBe('medium');
  });

  it('is medium for any other wildcard, else low', () => {
    expect(riskFloor('Bash(npm test:*)', ctx)).toBe('medium');
    expect(riskFloor('Read(//etc/**)', ctx)).toBe('medium');
    expect(riskFloor('Bash(npm test)', ctx)).toBe('low');
    expect(riskFloor('Edit(src/a.ts)', ctx)).toBe('low');
  });
});

describe('neverSuggest', () => {
  it('holds every rule that allows a whole tool, the whole disk or a whole MCP server', () => {
    for (const r of ['Bash', 'Bash(*)', 'Bash(:*)', 'Bash( *)', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'Read',
      'WebFetch(domain:*)', 'Edit(**)', 'Edit(/**)', 'Edit(//**)', 'Read(~/**)', 'Edit(./**)', 'mcp__github', 'mcp__github__*', 'not a rule (']) {
      expect(neverSuggest(r), r).toBe(true);
    }
  });

  it('lets narrower rules through', () => {
    for (const r of ['Bash(npm test:*)', 'Edit(src/**)', 'mcp__github__create_issue', 'WebFetch(domain:example.com)']) expect(neverSuggest(r), r).toBe(false);
  });
});

describe('ruleForm', () => {
  it('is the form the lists use most, :* on a tie or neither', () => {
    expect(ruleForm({ allow: ['Bash(a:*)', 'Bash(b *)'], deny: ['Bash(c:*)'], ask: [] })).toBe(':*');
    expect(ruleForm({ allow: ['Bash(a *)', 'Bash(b *)'], deny: ['Bash(c:*)'], ask: [] })).toBe(' *');
    expect(ruleForm({ allow: ['Bash(a *)'], deny: ['Bash(c:*)'], ask: [] })).toBe(':*');
    expect(ruleForm({ allow: [], deny: [], ask: [] })).toBe(':*');
  });
});

describe('whatItAllows', () => {
  it('writes the template line', () => {
    expect(whatItAllows('Bash(npm test:*)')).toBe('Lets Claude run any command starting with npm test.');
    expect(whatItAllows('Bash(npm test *)')).toBe('Lets Claude run any command starting with npm test.');
    expect(whatItAllows('Bash(git status)')).toBe('Lets Claude run exactly git status.');
    expect(whatItAllows('Edit(src/**)')).toBe('Lets Claude edit files under src/.');
    expect(whatItAllows('Read(//etc/**)')).toBe('Lets Claude read files under /etc/.');
    expect(whatItAllows('WebFetch(domain:example.com)')).toBe('Lets Claude fetch pages on example.com.');
    expect(whatItAllows('mcp__tracker__create_issue')).toBe('Lets Claude use create_issue from the tracker MCP server.');
  });
});
