import fs from 'node:fs';
import os from 'node:os';
import type { Settings } from '../../shared/types';
import { shellLine } from '../exec/quote';

// Show in terminal for a live session no terminal shows (spec 6.9): a new iTerm or Terminal window attached to it.

export type TerminalApp = 'iterm' | 'terminal';

/** tmux attach to the pane's session (`=` matches the name exactly), then its window and pane. */
export function tmuxAttachArgv(session: string, pane: string): string[] {
  return ['tmux', 'attach-session', '-t', `=${session}`, ';', 'select-window', '-t', pane, ';', 'select-pane', '-t', pane];
}

/** `herdr agent attach <TARGET>`: "Attach directly to an agent terminal"; the pane id is a unique target. */
export function herdrAttachArgv(pane: string): string[] {
  return ['herdr', 'agent', 'attach', pane];
}

/** The setting, with auto meaning iTerm when it's installed, else Terminal. */
export function pickApp(setting: Settings['terminal']['app'], itermInstalled: () => boolean): TerminalApp {
  if (setting === 'iterm' || setting === 'terminal') return setting;
  return itermInstalled() ? 'iterm' : 'terminal';
}

export const itermInstalled = (): boolean =>
  ['/Applications/iTerm.app', `${os.homedir()}/Applications/iTerm.app`].some((p) => fs.existsSync(p));

// The command line goes in as an argument, never into the script text, so nothing in it needs AppleScript escaping.
// Both type it into the user's login shell, which reads the shq quoting.
const ITERM = `on run argv
  tell application "iTerm2"
    set w to (create window with default profile)
    tell current session of w to write text (item 1 of argv)
    activate
  end tell
end run`;

const TERMINAL = `on run argv
  tell application "Terminal"
    do script (item 1 of argv)
    activate
  end tell
end run`;

/** The osascript call that opens a window of `app` running `argv` (each word shell-quoted). */
export function openWindowCommand(app: TerminalApp, argv: string[]): string[] {
  return ['osascript', '-e', app === 'iterm' ? ITERM : TERMINAL, shellLine(argv)];
}
