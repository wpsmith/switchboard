import { readFileSync } from 'node:fs';
import type { CoreApi } from '../../shared/ipc';
import { applyHookEdit, planHookEdit } from './settings-edit';

/** The command settings.json runs: the hook under the app's own Electron as Node, so Homebrew node isn't needed (Ruling 30). */
export function hookCommand(appExe: string, hookJs: string): string {
  // Inside sh double quotes only these four stay special.
  const q = (s: string) => `"${s.replace(/["\\$`]/g, '\\$&')}"`;
  return `ELECTRON_RUN_AS_NODE=1 ${q(appExe)} ${q(hookJs)}`;
}

export type HookSetup = Pick<CoreApi, 'hookPlan' | 'hookApply'>;

/** The plan and the edit behind the hook-setup view (spec 6.9), on `settingsPath`. */
export function hookSetup(settingsPath: string, hookCmd: string, now: () => Date = () => new Date()): HookSetup {
  return {
    hookPlan: async () => {
      const p = planHookEdit(readFileSync(settingsPath, 'utf8'), hookCmd);
      return { needed: p.removed + p.added > 0, diff: p.diff, settingsPath };
    },
    hookApply: async () => applyHookEdit(settingsPath, hookCmd, now())
  };
}
