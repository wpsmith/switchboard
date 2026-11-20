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

interface HookEntry {
  command: string;
  timeout: number;
}

interface SettingsJson {
  hooks?: {
    Stop?: HookEntry[];
    Notification?: HookEntry[];
    SessionStart?: HookEntry[];
    [key: string]: HookEntry[] | undefined;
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

  // Remove notify.sh entries from Stop
  if (parsed.hooks.Stop) {
    const before = parsed.hooks.Stop.length;
    parsed.hooks.Stop = parsed.hooks.Stop.filter(
      (entry) => !entry.command.includes('hooks/notify.sh')
    );
    const afterFilter = parsed.hooks.Stop.length;
    removed += before - afterFilter;

    // Add switchboard-hook if not present
    if (!parsed.hooks.Stop.some((entry) => entry.command.includes(hookCmd))) {
      parsed.hooks.Stop.push({
        command: `${hookCmd} stop`,
        timeout: 5
      });
      added++;
    }
  }

  // Remove notify.sh entries from Notification
  if (parsed.hooks.Notification) {
    const before = parsed.hooks.Notification.length;
    parsed.hooks.Notification = parsed.hooks.Notification.filter(
      (entry) => !entry.command.includes('hooks/notify.sh')
    );
    const afterFilter = parsed.hooks.Notification.length;
    removed += before - afterFilter;

    // Add switchboard-hook if not present
    if (
      !parsed.hooks.Notification.some((entry) => entry.command.includes(hookCmd))
    ) {
      parsed.hooks.Notification.push({
        command: `${hookCmd} notification`,
        timeout: 5
      });
      added++;
    }
  }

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
