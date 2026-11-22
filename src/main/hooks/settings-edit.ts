import { existsSync } from 'fs';
import { readFile } from 'fs/promises';
import { hashText, writeSettingsFile } from '../claude-settings/write';

export interface HookEditResult {
  after: string;
  removed: number;
  added: number;
  diff: string;
  /** A Switchboard entry with another command (an old app path, or a duplicate) is being replaced. */
  update: boolean;
}

export interface ApplyResult {
  backupPath: string;
}

interface HookCommand {
  type: string;
  command?: string; // prompt hooks have none
  timeout?: number;
}

interface HookGroup {
  matcher?: string;
  hooks: HookCommand[];
}

interface SettingsJson {
  hooks?: {
    Stop?: HookGroup[];
    Notification?: HookGroup[];
    SessionStart?: HookGroup[];
    [key: string]: HookGroup[] | undefined;
  };
  [key: string]: any;
}

export function planHookEdit(settingsJson: string, hookCmd: string): HookEditResult {
  const parsed: SettingsJson = JSON.parse(settingsJson);
  let removed = 0;
  let added = 0;

  if (!parsed.hooks) {
    parsed.hooks = {};
  }

  // Process Stop hooks
  const stopResult = processHookEvent(parsed.hooks.Stop, hookCmd, 'stop');
  parsed.hooks.Stop = stopResult.groups;
  removed += stopResult.removed;
  added += stopResult.added;
  let stale = stopResult.stale;

  // Process Notification hooks
  const notificationResult = processHookEvent(parsed.hooks.Notification, hookCmd, 'notification');
  parsed.hooks.Notification = notificationResult.groups;
  removed += notificationResult.removed;
  added += notificationResult.added;
  stale += notificationResult.stale;

  const after = JSON.stringify(parsed, null, 2) + '\n';

  // Generate a simple diff
  const beforeLines = settingsJson.split('\n');
  const afterLines = after.split('\n');
  const diff = generateDiff(beforeLines, afterLines);

  return {
    after,
    removed,
    added,
    diff,
    update: stale > 0
  };
}

/** Switchboard's own entry: the current command, or any copy of switchboard-hook.js (the app may have moved since). */
const isOurs = (hook: HookCommand, hookCmd: string): hook is HookCommand & { command: string } =>
  typeof hook.command === 'string' && (hook.command.includes('switchboard-hook.js') || hook.command.includes(hookCmd));

/** True when the switchboard-hook.js a command runs (double-quoted as hookCommand writes it, or bare) is on disk. */
function scriptOnDisk(command: string): boolean {
  const args = [...command.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map((m) => (m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2]));
  const script = args.find((a) => a.endsWith('switchboard-hook.js'));
  return script !== undefined && existsSync(script);
}

function processHookEvent(
  groups: HookGroup[] | undefined,
  hookCmd: string,
  eventType: string
): { groups: HookGroup[]; removed: number; added: number; stale: number } {
  const want = `${hookCmd} ${eventType}`;
  let removed = 0;
  let added = 0;
  let stale = 0;
  let have = false; // the one entry with `want` is in place
  let swapGroup: HookCommand[] | null = null; // where notify.sh was, if other hooks are left there
  const resultGroups: HookGroup[] = [];

  for (const group of groups ?? []) {
    const before = group.hooks ?? [];
    const hooks: HookCommand[] = [];
    let hadNotify = false;
    for (const hook of before) {
      if (typeof hook.command === 'string' && hook.command.includes('hooks/notify.sh')) {
        removed++;
        hadNotify = true;
      } else if (!isOurs(hook, hookCmd)) {
        hooks.push(hook);
      } else if (have) {
        removed++; // a duplicate
        stale++;
      } else if (hook.command === want || (hook.command.endsWith(` ${eventType}`) && scriptOnDisk(hook.command))) {
        // This app's command, or another build's (dev vs packaged) that still runs: left alone.
        have = true;
        hooks.push(hook);
      } else {
        // An old path: replaced where it is, keeping its timeout.
        hooks.push({ ...hook, command: want });
        have = true;
        removed++;
        added++;
        stale++;
      }
    }
    if (hooks.length === 0 && before.length > 0) continue; // emptied: the group goes
    if (hadNotify && !swapGroup) swapGroup = hooks;
    resultGroups.push({ ...group, hooks });
  }

  if (!have) {
    const entry = { type: 'command', command: want, timeout: 5 };
    if (swapGroup) swapGroup.push(entry);
    else resultGroups.push({ hooks: [entry] });
    added++;
  }

  return { groups: resultGroups, removed, added, stale };
}

function generateDiff(before: string[], after: string[]): string {
  const lines: string[] = [];
  let i = 0;
  let j = 0;

  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      i++;
      j++;
    } else if (i < before.length && /notify\.sh|switchboard-hook/.test(before[i])) {
      lines.push(`- ${before[i]}`);
      i++;
    } else if (j < after.length && after[j].includes('switchboard-hook')) {
      lines.push(`+ ${after[j]}`);
      j++;
    } else {
      if (i < before.length) i++;
      if (j < after.length) j++;
    }
  }

  return lines.join('\n');
}

/** Applies the plan through writeSettingsFile: a 0600 backup in the data folder first, then an atomic write (spec 5.5). */
export async function applyHookEdit(settingsPath: string, hookCmd: string, o: { backupsDir: string; now: Date }): Promise<ApplyResult> {
  const original = await readFile(settingsPath, 'utf-8');
  const { after } = planHookEdit(original, hookCmd);
  const r = await writeSettingsFile({ path: settingsPath, kind: 'claude-user', readOnly: false, format: 'json' }, after, hashText(original), {
    saveAnyway: true,
    backupsDir: o.backupsDir,
    rulePattern: null,
    now: () => o.now
  });
  if (!r.ok) throw new Error(r.message);
  return { backupPath: r.backup ?? '' }; // never null: the file was just read, and a missing one is a conflict
}
