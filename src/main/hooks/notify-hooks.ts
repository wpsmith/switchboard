// Other notification hooks (spec 6.9): hooks in Claude's settings files that look like they tell you something
// happened (a notification, a sound, speech, a push), which Switchboard's own hook makes redundant. Listed on
// Settings → Claude Code hook with Replace with Switchboard, Remove and Keep; nothing changes without a click.
// The match is deliberately narrow and always says what matched, so a hook is never offered for removal on a guess.
import type { NotifyHook } from '../../shared/types';

/** Most specific first: the first that matches names the match. */
const PATTERNS: [RegExp, string][] = [
  [/\bterminal-notifier\b/i, 'terminal-notifier'],
  [/\bosascript\b.*display\s+notification/i, 'osascript "display notification"'],
  [/\bnotify-send\b/i, 'notify-send'],
  [/\balerter\b/i, 'alerter'],
  [/\bntfy\b/i, 'ntfy'],
  [/pushover/i, 'Pushover'],
  [/(?:^|[\s;&|(/"'])afplay\s/, 'afplay (plays a sound)'],
  [/(?:^|[\s;&|(/"'])say\s/, 'say (speaks aloud)'],
  // A script named for it (notify.sh, claude-notify); not the word "notification", which hooks on that event pass.
  [/notif(?:y|ier)/i, 'a notify script']
];

/** What makes `command` look like a notification hook, or null. Switchboard's own hook never matches. */
export function notifyMatch(command: string): string | null {
  if (command.includes('switchboard-hook.js')) return null;
  return PATTERNS.find(([re]) => re.test(command))?.[1] ?? null;
}

type Hooks = Record<string, { hooks?: { command?: unknown }[] }[] | undefined>;

const hooksOf = (text: string): Hooks | null => {
  try {
    const v = JSON.parse(text) as { hooks?: unknown };
    return v && typeof v.hooks === 'object' && v.hooks !== null && !Array.isArray(v.hooks) ? (v.hooks as Hooks) : null;
  } catch {
    return null; // not JSON: Claude Code can't read it either, and the editor will say so
  }
};

const idOf = (path: string, event: string, g: number, h: number, command: string) => JSON.stringify([path, event, g, h, command]);

/** Every notification-like hook command in one settings file's text. */
export function findNotifyHooks(text: string, path: string, file: string): NotifyHook[] {
  const out: NotifyHook[] = [];
  for (const [event, groups] of Object.entries(hooksOf(text) ?? {})) {
    if (!Array.isArray(groups)) continue;
    groups.forEach((group, g) =>
      (Array.isArray(group?.hooks) ? group.hooks : []).forEach((hook, h) => {
        const command = typeof hook?.command === 'string' ? hook.command : null;
        const matched = command && notifyMatch(command);
        if (command && matched) out.push({ id: idOf(path, event, g, h, command), path, file, event, command, matched });
      })
    );
  }
  return out;
}

/** The file's text without the hook `id` names. An emptied group goes, and an emptied event. Throws if the file moved on. */
export function withoutHook(text: string, id: string): string {
  const [, event, g, h, command] = JSON.parse(id) as [string, string, number, number, string];
  const parsed = JSON.parse(text) as { hooks?: Hooks };
  const groups = parsed.hooks?.[event];
  const group = groups?.[g];
  if (!group?.hooks || group.hooks[h]?.command !== command) throw new Error('That hook has changed since the list was made. Look again.');
  group.hooks.splice(h, 1);
  if (group.hooks.length === 0) groups!.splice(g, 1);
  if (groups!.length === 0) delete parsed.hooks![event];
  return JSON.stringify(parsed, null, 2) + '\n';
}

export const pathOfId = (id: string): string => (JSON.parse(id) as [string])[0];
