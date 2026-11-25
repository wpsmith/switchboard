import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ruleListAt, toolNames } from '../../../src/renderer/claude/rule-complete';

const at = (s: string) => ruleListAt(s, s.length);

describe('ruleListAt', () => {
  it('is the list inside a string in permissions.allow, deny or ask', () => {
    expect(at('{"permissions":{"allow":["Bash')).toBe('allow');
    expect(at('{"permissions":{"deny":["Read(./.env)", "Ba')).toBe('deny');
    expect(at('{\n  "permissions": {\n    "ask": [\n      "We')).toBe('ask');
    const s = '{"permissions":{"allow":["Bash(git status)"],"deny":[]}}';
    expect(ruleListAt(s, s.indexOf('git'))).toBe('allow');
  });

  it('is null in a key, in other strings, and outside strings', () => {
    expect(at('{"permissions":{"all')).toBeNull();
    expect(at('{"permissions":{"allow":[], "defaultMode":"acc')).toBeNull();
    expect(at('{"env":{"A":"Bash')).toBeNull();
    expect(at('{"allow":["Bash')).toBeNull(); // not under permissions
    expect(at('{"x":{"permissions":{"allow":["Bash')).toBeNull(); // not top level
    expect(at('{"permissions":{"allow":[')).toBeNull();
    expect(at('{"permissions":{"allow":[["Bash')).toBeNull();
  });
});

describe('toolNames', () => {
  it("is the alternation in the schema's rule pattern, in order, then mcp__", () => {
    const schema = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../resources/schemas/claude-code-settings.json'), 'utf8'));
    const names = toolNames(schema.$defs.permissionRule.pattern);
    expect(names.slice(0, 3)).toEqual(['Agent', 'Artifact', 'Bash']);
    expect(names.at(-1)).toBe('mcp__');
    expect(names.filter((n) => n === 'mcp__')).toHaveLength(1);
    expect(toolNames('^(Bash|Read)$')).toEqual(['Bash', 'Read', 'mcp__']);
  });
});
