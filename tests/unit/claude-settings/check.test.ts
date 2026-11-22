// The main-side check before a write (spec 5.4): syntax, the top-level shape, and the rule pattern.
import { describe, it, expect } from 'vitest';
import { checkText } from '../../../src/main/claude-settings/check';

// The schema's $defs.permissionRule pattern, fetched 2026-11-21 (spec section 3).
const RULE = /^((Agent|Artifact|Bash|Cd|Edit|EnterWorktree|ExitPlanMode|Glob|Grep|KillShell|LSP|Monitor|MultiEdit|NotebookEdit|PowerShell|Read|ShareOnboardingGuide|Skill|TaskCreate|TaskGet|TaskList|TaskOutput|TaskStop|TaskUpdate|TodoWrite|ToolSearch|WebFetch|WebSearch|Workflow|Write)(\([^)]+\))?|mcp__.*)$/;
const local = { format: 'json', kind: 'claude-local', path: '/Users/me/Projects/demo/.claude/settings.local.json' } as const;
const sbSettings = { format: 'jsonc', kind: 'switchboard', path: '/Users/me/sb/User/settings.json' } as const;
const sbKeys = { format: 'jsonc', kind: 'switchboard', path: '/Users/me/sb/User/keybindings.json' } as const;

describe('checkText', () => {
  it('passes a plain object', () => {
    expect(checkText('{"a":1}', local, RULE)).toEqual({ badRules: [] });
  });

  it('strict JSON for Claude files: a trailing comma or a comment is a syntax error', () => {
    expect(checkText('{"a":1,}', local, RULE).syntax).toMatchObject({ line: 1 });
    expect(checkText('// x\n{}', local, RULE).syntax).toBeDefined();
    expect(checkText('', local, RULE).syntax).toBeDefined();
  });

  it("takes the line from parseJsonc's error when it reports one", () => {
    expect(checkText('{\n  "a": 1,\n  "b": ]\n}', local, RULE).syntax).toMatchObject({ line: 3 });
  });

  it('JSONC for Switchboard files: comments and trailing commas pass, real errors fail', () => {
    expect(checkText('// mine\n{"a":1,}', sbSettings, null)).toEqual({ badRules: [] });
    expect(checkText('{"a": }', sbSettings, null).syntax).toMatchObject({ line: 1 });
  });

  it('the top level is an object, or an array for keybindings.json', () => {
    expect(checkText('[]', local, RULE).shape).toBeDefined();
    expect(checkText('null', local, RULE).shape).toBeDefined();
    expect(checkText('1', sbSettings, null).shape).toBeDefined();
    expect(checkText('[]', sbKeys, null)).toEqual({ badRules: [] });
    expect(checkText('{}', sbKeys, null).shape).toBeDefined();
  });

  it('lists every allow, deny and ask string that fails the rule pattern', () => {
    const text = JSON.stringify({ permissions: { allow: ['Bash(npm run *)', 'Bash(echo $(date))'], deny: ['Nope(x)'], ask: ['mcp__github'] } });
    expect(checkText(text, local, RULE).badRules).toEqual(['Bash(echo $(date))', 'Nope(x)']);
  });

  it('rules are checked only for Claude Code settings kinds, and not at all without a pattern', () => {
    const text = JSON.stringify({ permissions: { allow: ['Bash(echo $(date))'] } });
    expect(checkText(text, { ...local, kind: 'project-mcp' }, RULE).badRules).toEqual([]);
    expect(checkText(text, { ...local, kind: 'claude-desktop' }, RULE).badRules).toEqual([]);
    expect(checkText(text, local, null).badRules).toEqual([]);
    for (const kind of ['managed', 'claude-user', 'claude-project', 'claude-local'] as const) {
      expect(checkText(text, { ...local, kind }, RULE).badRules).toEqual(['Bash(echo $(date))']);
    }
  });
});
