// The main process checks the text again before writing (spec 5.4): it parses, the top level has the right
// shape, and every permission rule matches the schema's rule pattern. The rest of the schema is the renderer's.
import path from 'node:path';
import { parseJsonc } from '../config/jsonc';
import type { SettingsKind } from '../../shared/claude-settings';

const RULE_KINDS = new Set<SettingsKind>(['managed', 'claude-user', 'claude-project', 'claude-local']);

export interface CheckResult {
  syntax?: { line: number; column: number; message: string };
  shape?: string;
  badRules: string[];
}

export function checkText(text: string, t: { format: 'json' | 'jsonc'; kind: SettingsKind; path: string }, rulePattern: RegExp | null): CheckResult {
  let value: unknown;
  if (t.format === 'json') {
    try {
      value = JSON.parse(text);
    } catch (e) {
      // parseJsonc places most errors; a comment or trailing comma it accepts, so those fall back to line 1.
      const err = parseJsonc(text).errors[0];
      return { syntax: err ?? { line: 1, column: 1, message: (e as Error).message }, badRules: [] };
    }
  } else {
    const r = parseJsonc(text);
    if (r.errors[0]) return { syntax: r.errors[0], badRules: [] };
    if (r.value === undefined) return { badRules: [] }; // empty or comments only: a file not filled in yet
    value = r.value;
  }

  const wantArray = t.kind === 'switchboard' && path.basename(t.path) === 'keybindings.json';
  const isObject = typeof value === 'object' && value !== null && !Array.isArray(value);
  if (wantArray ? !Array.isArray(value) : !isObject) return { shape: wantArray ? 'The top level must be an array.' : 'The top level must be an object.', badRules: [] };

  const badRules: string[] = [];
  const perms = isObject ? (value as { permissions?: unknown }).permissions : undefined;
  if (rulePattern && RULE_KINDS.has(t.kind) && typeof perms === 'object' && perms !== null) {
    for (const list of ['allow', 'deny', 'ask'] as const) {
      const rules = (perms as Record<string, unknown>)[list];
      if (Array.isArray(rules)) for (const r of rules) if (typeof r === 'string' && !rulePattern.test(r)) badRules.push(r);
    }
  }
  return { badRules };
}
