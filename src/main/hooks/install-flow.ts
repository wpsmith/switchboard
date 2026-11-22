import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CoreApi } from '../../shared/ipc';
import { applyHookEdit, planHookEdit } from './settings-edit';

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

export type HookSetup = Pick<CoreApi, 'hookPlan' | 'hookApply'>;

/** The plan and the edit behind the hook-setup view (spec 6.9), on `settingsPath`. */
export function hookSetup(settingsPath: string, hookCmd: string, backupsDir: string, now: () => Date = () => new Date()): HookSetup {
  return {
    hookPlan: async () => {
      const p = planHookEdit(readFileSync(settingsPath, 'utf8'), hookCmd);
      return { needed: p.removed + p.added > 0, update: p.update, diff: p.diff, settingsPath };
    },
    hookApply: () => applyHookEdit(settingsPath, hookCmd, { backupsDir, now: now() })
  };
}
