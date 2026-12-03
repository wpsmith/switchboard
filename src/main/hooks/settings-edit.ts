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
  const resultGroups: HookGroup[] = [];

  for (const group of groups ?? []) {
    const before = group.hooks ?? [];
    const hooks: HookCommand[] = [];
    // Other hooks stay, notification scripts included: Settings → Claude Code hook lists those, and a click changes them.
    for (const hook of before) {
      if (!isOurs(hook, hookCmd)) {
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
    resultGroups.push({ ...group, hooks });
  }

  if (!have) {
    resultGroups.push({ hooks: [{ type: 'command', command: want, timeout: 5 }] });
    added++;
  }

  return { groups: resultGroups, removed, added, stale };
}

/**
 * Claude's settings without Switchboard's hook (Settings → Claude Code hook → Remove the hook): every entry that runs
 * switchboard-hook.js, in any event, from any app path. A group, event or `hooks` it empties goes; nothing else changes.
 * With none of its entries there, the text comes back as it was.
 */
export function planHookRemove(settingsJson: string): { after: string; removed: number; diff: string } {
  const parsed: SettingsJson = JSON.parse(settingsJson);
  const hooks = parsed.hooks;
  let removed = 0;
  for (const [event, groups] of Object.entries(hooks && typeof hooks === 'object' ? hooks : {})) {
    if (!Array.isArray(groups)) continue;
    const was = removed;
    const kept = groups.flatMap((g) => {
      if (!Array.isArray(g?.hooks)) return [g];
      const left = g.hooks.filter((h) => !(typeof h?.command === 'string' && h.command.includes('switchboard-hook.js')));
      removed += g.hooks.length - left.length;
      return left.length === g.hooks.length ? [g] : left.length ? [{ ...g, hooks: left }] : [];
    });
    if (removed === was) continue;
    if (kept.length) hooks![event] = kept;
    else delete hooks![event];
  }
  if (removed === 0) return { after: settingsJson, removed, diff: '' };
  if (Object.keys(hooks!).length === 0) delete parsed.hooks;
  const after = JSON.stringify(parsed, null, 2) + '\n';
  return { after, removed, diff: generateDiff(settingsJson.split('\n'), after.split('\n')) };
}

function generateDiff(before: string[], after: string[]): string {
  const lines: string[] = [];
  let i = 0;
  let j = 0;

  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      i++;
      j++;
    } else if (i < before.length && before[i].includes('switchboard-hook')) {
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

/** settings.json's text, or null when it isn't there: a new Mac, before Claude Code has written it. */
export const readSettings = (p: string): Promise<string | null> =>
  readFile(p, 'utf-8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });

/** Applies the plan through writeSettingsFile: a 0600 backup in the data folder first, then an atomic write (spec 5.5). */
export async function applyHookEdit(settingsPath: string, hookCmd: string, o: { backupsDir: string; now: Date }): Promise<ApplyResult> {
  const original = await readSettings(settingsPath);
  const { after } = planHookEdit(original ?? '{}', hookCmd);
  // A null base hash: writeSettingsFile creates the file (and ~/.claude), and calls it a conflict if one appeared meanwhile.
  const r = await writeSettingsFile({ path: settingsPath, kind: 'claude-user', readOnly: false, format: 'json' }, after, original === null ? null : hashText(original), {
    saveAnyway: true,
    backupsDir: o.backupsDir,
    rulePattern: null,
    now: () => o.now
  });
  if (!r.ok) throw new Error(r.message);
  return { backupPath: r.backup ?? '' }; // '' only for a file just created: there was nothing to back up
}
