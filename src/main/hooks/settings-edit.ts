import { readFileSync, writeFileSync } from 'fs';

export interface HookEditResult {
  after: string;
  removed: number;
  added: number;
  diff: string;
}

export interface ApplyResult {
  backupPath: string;
}

interface HookCommand {
  type: string;
  command: string;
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

  // Process Notification hooks
  const notificationResult = processHookEvent(parsed.hooks.Notification, hookCmd, 'notification');
  parsed.hooks.Notification = notificationResult.groups;
  removed += notificationResult.removed;
  added += notificationResult.added;

  const after = JSON.stringify(parsed, null, 2) + '\n';

  // Generate a simple diff
  const beforeLines = settingsJson.split('\n');
  const afterLines = after.split('\n');
  const diff = generateDiff(beforeLines, afterLines);

  return {
    after,
    removed,
    added,
    diff
  };
}

function processHookEvent(
  groups: HookGroup[] | undefined,
  hookCmd: string,
  eventType: string
): { groups: HookGroup[]; removed: number; added: number } {
  let removed = 0;
  let added = 0;
  let resultGroups: HookGroup[] = [];
  let addedToExistingGroup = false;

  if (groups) {
    // Process each group
    for (const group of groups) {
      const beforeCount = group.hooks.length;

      // Filter out notify.sh hooks
      const filteredHooks = group.hooks.filter(
        (hook) => !hook.command.includes('hooks/notify.sh')
      );

      removed += beforeCount - filteredHooks.length;

      // Keep the group if it still has hooks or if we removed something from it
      if (filteredHooks.length > 0) {
        // Check if switchboard-hook already exists in this group
        const hasSwitchboard = filteredHooks.some((hook) => hook.command.includes(hookCmd));

        if (!hasSwitchboard && !addedToExistingGroup && beforeCount > filteredHooks.length) {
          // Add switchboard-hook to this group since we removed notify.sh from it
          filteredHooks.push({
            type: 'command',
            command: `${hookCmd} ${eventType}`,
            timeout: 5
          });
          added++;
          addedToExistingGroup = true;
        }

        resultGroups.push({
          ...group,
          hooks: filteredHooks
        });
      }
    }
  }

  // Check if switchboard-hook already exists in any group
  const hasSwitchboard = resultGroups.some((group) =>
    group.hooks.some((hook) => hook.command.includes(hookCmd))
  );

  // Add switchboard-hook in a new group if not present
  if (!hasSwitchboard) {
    resultGroups.push({
      hooks: [{
        type: 'command',
        command: `${hookCmd} ${eventType}`,
        timeout: 5
      }]
    });
    added++;
  }

  return { groups: resultGroups, removed, added };
}

function generateDiff(before: string[], after: string[]): string {
  const lines: string[] = [];
  let i = 0;
  let j = 0;

  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      i++;
      j++;
    } else if (i < before.length && before[i].includes('notify.sh')) {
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

export function applyHookEdit(
  settingsPath: string,
  hookCmd: string,
  now: Date
): ApplyResult {
  const original = readFileSync(settingsPath, 'utf-8');

  // Create backup with timestamp
  const timestamp = now.toISOString().replace(/[-:]/g, '').split('.')[0];
  const backupPath = `${settingsPath}.switchboard-backup-${timestamp}`;

  writeFileSync(backupPath, original, 'utf-8');

  // Apply the edit
  const result = planHookEdit(original, hookCmd);
  writeFileSync(settingsPath, result.after, 'utf-8');

  return { backupPath };
}
