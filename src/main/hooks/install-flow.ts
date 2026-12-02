import { readFile } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import type { CoreApi } from '../../shared/ipc';
import type { SettingsKind } from '../../shared/claude-settings';
import { hashText, writeSettingsFile } from '../claude-settings/write';
import type { NotifyHook } from '../../shared/types';
import { findNotifyHooks, pathOfId, withoutHook } from './notify-hooks';
import { applyHookEdit, planHookEdit, planHookRemove, readSettings } from './settings-edit';

/** The built hook beside `mainDir` (out/main); packaged, the copy unpacked from the asar, since Claude Code's Node can't read inside it. */
export function hookScript(mainDir: string): string {
  return join(mainDir, '../hook/switchboard-hook.js').replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
}

/** The command settings.json runs: the hook under the app's own Electron as Node, so Homebrew node isn't needed (Ruling 30). */
export function hookCommand(appExe: string, hookJs: string): string {
  // Inside sh double quotes only these four stay special.
  const q = (s: string) => `"${s.replace(/["\\$`]/g, '\\$&')}"`;
  return `ELECTRON_RUN_AS_NODE=1 ${q(appExe)} ${q(hookJs)}`;
}

export type HookSetup = Pick<CoreApi, 'hookPlan' | 'hookApply' | 'hookRemove' | 'hookScan' | 'hookFix'>;

/** A Claude settings file the scan reads: the user's, and each project's shared and local ones that exist. */
export interface HookFile {
  path: string;
  /** How the screen names it. */
  file: string;
  kind: SettingsKind;
}

const tilde = (p: string) => (p.startsWith(os.homedir() + '/') ? '~' + p.slice(os.homedir().length) : p);

/**
 * The plan and the edits behind Settings → Claude Code hook (spec 6.9): installing Switchboard's hook in `settingsPath`,
 * and the other notification hooks in `files()` (the user's file by default), each replaced or removed on a click.
 * Every write goes through writeSettingsFile, which backs the file up first.
 */
export function hookSetup(
  settingsPath: string,
  hookCmd: string,
  backupsDir: string,
  now: () => Date = () => new Date(),
  files: () => Promise<HookFile[]> = async () => [{ path: settingsPath, file: tilde(settingsPath), kind: 'claude-user' }]
): HookSetup {
  // `before` null: the file isn't there yet, and this write creates it.
  const write = async (f: Pick<HookFile, 'path' | 'kind'>, before: string | null, after: string): Promise<string> => {
    const r = await writeSettingsFile({ path: f.path, kind: f.kind, readOnly: false, format: 'json' }, after, before === null ? null : hashText(before), {
      saveAnyway: true,
      backupsDir,
      rulePattern: null,
      now
    });
    if (!r.ok) throw new Error(r.message);
    return r.backup ?? '';
  };
  return {
    hookPlan: async () => {
      const text = (await readSettings(settingsPath)) ?? '{}', p = planHookEdit(text, hookCmd), r = planHookRemove(text); // none yet: Install creates it
      return { needed: p.removed + p.added > 0, update: p.update, diff: p.diff, settingsPath, installed: r.removed > 0, removeDiff: r.diff };
    },
    hookApply: () => applyHookEdit(settingsPath, hookCmd, { backupsDir, now: now() }),
    hookRemove: async () => {
      const before = await readFile(settingsPath, 'utf8'), r = planHookRemove(before);
      if (r.removed === 0) throw new Error(`Switchboard's hook isn't in ${tilde(settingsPath)}.`);
      return { backupPath: await write({ path: settingsPath, kind: 'claude-user' }, before, r.after) };
    },
    hookScan: async () => {
      const found: NotifyHook[] = [];
      for (const f of await files()) {
        const text = await readFile(f.path, 'utf8').catch(() => null); // gone since it was listed
        if (text !== null) found.push(...findNotifyHooks(text, f.path, f.file));
      }
      return found;
    },
    // `id` comes over IPC: its file must be one the scan reads, and the hook must still be there, unchanged.
    hookFix: async (id, action) => {
      if (action !== 'replace' && action !== 'remove') throw new Error(`Can't ${String(action)} a hook.`);
      const path = typeof id === 'string' ? pathOfId(id) : '';
      const f = (await files()).find((x) => x.path === path);
      if (!f) throw new Error("That file isn't one of Claude's settings files.");
      const receipts: { path: string; backupPath: string; what: string }[] = [];
      const before = await readFile(f.path, 'utf8');
      let after = withoutHook(before, id);
      const here = f.path === settingsPath;
      if (action === 'replace' && here) after = planHookEdit(after, hookCmd).after; // one write: out with it, in with Switchboard's
      receipts.push({ path: f.file, backupPath: await write(f, before, after), what: action === 'replace' && here ? "Replaced with Switchboard's hook" : 'Removed the hook' });
      if (action === 'replace' && !here) {
        const user = await readSettings(settingsPath), plan = planHookEdit(user ?? '{}', hookCmd);
        if (plan.added + plan.removed > 0)
          receipts.push({ path: tilde(settingsPath), backupPath: await write({ path: settingsPath, kind: 'claude-user' }, user, plan.after), what: "Added Switchboard's hook" });
      }
      return { receipts };
    }
  };
}
