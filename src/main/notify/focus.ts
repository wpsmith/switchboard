import type { HookMessage, ReplyTarget } from '../../shared/types';

// Ported from `notify.sh focus`. The id or tty goes in as an argument, never into the script text.
const ITERM = `on run argv
  tell application "iTerm2"
    activate
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if unique id of s is item 1 of argv then
            select w
            tell t to select
            tell s to select
            return
          end if
        end repeat
      end repeat
    end repeat
  end tell
end run`;

const TERMINAL = `on run argv
  tell application "Terminal"
    activate
    repeat with w in windows
      repeat with t in tabs of w
        if tty of t is item 1 of argv then
          set selected of t to true
          set index of w to 1
          return
        end if
      end repeat
    end repeat
  end tell
end run`;

/**
 * The commands that bring a session's terminal to the front, as `notify.sh focus` does: the tmux pane,
 * then iTerm2's session, Terminal.app's tab (by tty), or any other app by its bundle id.
 */
export function focusCommands(env: HookMessage['env'], tty: string | null, target: ReplyTarget): { cmd: string; args: string[] }[] {
  const out: { cmd: string; args: string[] }[] = [];
  const pane = env.TMUX_PANE ?? (target.kind === 'tmux' ? target.pane : undefined);
  if (pane) out.push({ cmd: 'tmux', args: ['select-window', '-t', pane, ';', 'select-pane', '-t', pane] });
  const bundle = env.__CFBundleIdentifier;
  if (env.ITERM_SESSION_ID) {
    const id = env.ITERM_SESSION_ID;
    out.push({ cmd: 'osascript', args: ['-e', ITERM, id.slice(id.indexOf(':') + 1)] }); // w0t1p0:<unique id>
  } else if (bundle === 'com.apple.Terminal' && tty) {
    out.push({ cmd: 'osascript', args: ['-e', TERMINAL, tty.startsWith('/dev/') ? tty : `/dev/${tty}`] });
  } else if (bundle) {
    out.push({ cmd: 'open', args: ['-b', bundle] }); // VS Code etc.: the app only
  }
  return out;
}
