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

/** Why writeSettingsFile wrote nothing, or (for 'write' after the rename) why the read-back failed (spec 5.5). */
export type WriteRefusal = 'not-listed' | 'read-only' | 'syntax' | 'shape' | 'rule' | 'conflict' | 'backup' | 'write';
export type WriteResult =
  | { ok: true; hash: string; backup: string | null; created: boolean; createdDir: boolean; mode: number; at: number }
  | { ok: false; reason: WriteRefusal; message: string; rules?: string[]; line?: number };
export interface BackupInfo {
  file: string;
  at: number;
  size: number;
  /** A `<name>.switchboard-backup-*` beside the file, from before backups moved to the data folder; never pruned. */
  older: boolean;
}
