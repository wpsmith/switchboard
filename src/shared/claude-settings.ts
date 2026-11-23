// The Claude settings editor's file references (spec 5.1, plan Task 2).
import type { MachineId } from './types';

export type SettingsKind = 'managed' | 'claude-user' | 'claude-project' | 'claude-local' | 'project-mcp' | 'claude-desktop' | 'desktop-mcp' | 'switchboard';

export interface SettingsFileRef {
  provider: 'claude-code' | 'claude-desktop' | 'switchboard';
  machine: MachineId; // 'local' in this phase
  path: string; // as listed, before symlinks are resolved
  kind: SettingsKind;
  scope: 'managed' | 'user' | 'project' | 'desktop' | 'desktop-mcp' | 'switchboard';
  label: string; // the file name, or the Desktop configuration's name
  subtitle: string;
  readOnly: boolean;
  format: 'json' | 'jsonc';
  exists: boolean;
  project?: { cwd: string; name: string; ended: boolean };
  applied?: boolean;
}

export interface SettingsProvider {
  id: SettingsFileRef['provider'];
  label: string;
  list(machine: MachineId): Promise<SettingsFileRef[]>;
  schemaFor(ref: SettingsFileRef): Promise<object | null>;
}

// Permission insights (spec 5.6–5.9, plan Task 10).
/** A suggested rule's risk (plan Task 6, 10). */
export type Risk = 'low' | 'medium' | 'high';
export type Section = 'allow' | 'deny' | 'cleanup' | 'promote' | 'covered' | 'conflicts' | 'overridden';
export interface Suggestion {
  key: string; // `${section}:${list}:${rule}`
  section: Section;
  action: 'add' | 'remove' | 'replace' | 'remove-from-projects' | 'open' | 'none';
  list: 'allow' | 'deny' | 'ask';
  rule: string;
  /** Added in the same edit: `editStringList(text, ['permissions', list], { remove: [rule], add: with })` applies any remove or replace. */
  with?: string[];
  label?: 'Unused' | 'Duplicate' | 'Contradiction' | 'Wider than what ran' | 'Covered by user settings' | 'Covered by settings.json' | 'Overridden';
  reason?: string;
  uses?: number;
  sessions?: number;
  promptsSaved?: number;
  rejected?: number;
  blocksApproved?: number;
  risk?: Risk;
  what?: string;
  wide?: boolean;
  projects?: string[];
  targets?: { path: string; line: number; rule: string; hash: string }[];
}
export interface Insights {
  scope: 'project' | 'user';
  banner?: string;
  sessions?: number;
  since?: number | null;
  coverage?: { rules: number; pct: number; current: number };
  grouping: { by: 'model'; model: string; refining: boolean } | { by: 'prefix' };
  summary?: string;
  suggestions: Suggestion[];
}
