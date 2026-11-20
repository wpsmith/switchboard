// focusCommands ports `notify.sh focus`: which commands bring a session's terminal to the front.
import { expect, test } from 'vitest';
import { focusCommands } from '../../../src/main/notify/focus';
import type { ReplyTarget } from '../../../src/shared/types';

const NONE: ReplyTarget = { kind: 'none' };
const TMUX: ReplyTarget = { kind: 'tmux', machine: 'local', pane: '%7', label: 'x:1' };
const HERDR: ReplyTarget = { kind: 'herdr', machine: 'local', pane: 'w5:p1', label: 'pa-fx-herdr' };

test('tmux: select-window, then select-pane, on the hook pane', () => {
  const cmds = focusCommands({ TMUX_PANE: '%4' }, null, TMUX);
  expect(cmds[0]).toEqual({ cmd: 'tmux', args: ['select-window', '-t', '%4', ';', 'select-pane', '-t', '%4'] });
  expect(cmds).toHaveLength(1);
});

test('tmux without a hook env falls back to the reply target pane', () => {
  expect(focusCommands({}, null, TMUX)).toEqual([{ cmd: 'tmux', args: ['select-window', '-t', '%7', ';', 'select-pane', '-t', '%7'] }]);
});

test('iTerm2: an osascript call carrying the session unique id', () => {
  const cmds = focusCommands({ ITERM_SESSION_ID: 'w0t1p0:ABC', __CFBundleIdentifier: 'com.googlecode.iterm2' }, '/dev/ttys004', NONE);
  expect(cmds).toHaveLength(1);
  expect(cmds[0].cmd).toBe('osascript');
  expect(cmds[0].args.at(-1)).toBe('ABC');
  expect(cmds[0].args.join(' ')).toContain('tell application "iTerm2"');
});

test('tmux inside iTerm2: both, tmux first', () => {
  const cmds = focusCommands({ TMUX_PANE: '%4', ITERM_SESSION_ID: 'w0t1p0:ABC' }, null, TMUX);
  expect(cmds.map((c) => c.cmd)).toEqual(['tmux', 'osascript']);
});

test('Terminal.app: AppleScript by tty', () => {
  for (const tty of ['/dev/ttys004', 'ttys004']) {
    const cmds = focusCommands({ __CFBundleIdentifier: 'com.apple.Terminal' }, tty, NONE);
    expect(cmds).toHaveLength(1);
    expect(cmds[0].cmd).toBe('osascript');
    expect(cmds[0].args.at(-1)).toBe('/dev/ttys004');
    expect(cmds[0].args.join(' ')).toContain('tell application "Terminal"');
  }
});

test('Terminal.app without a tty: just bring the app forward', () => {
  expect(focusCommands({ __CFBundleIdentifier: 'com.apple.Terminal' }, null, NONE)).toEqual([{ cmd: 'open', args: ['-b', 'com.apple.Terminal'] }]);
});

test('any other app: open -b <bundle>', () => {
  expect(focusCommands({ __CFBundleIdentifier: 'com.microsoft.VSCode' }, null, NONE)).toEqual([{ cmd: 'open', args: ['-b', 'com.microsoft.VSCode'] }]);
});

test('nothing known: no commands', () => {
  expect(focusCommands({}, null, NONE)).toEqual([]);
});

test('herdr: herdr agent focus with label', () => {
  const cmds = focusCommands({}, null, HERDR);
  expect(cmds[0]).toEqual({ cmd: 'herdr', args: ['agent', 'focus', 'pa-fx-herdr'] });
  expect(cmds).toHaveLength(1);
});

test('herdr with bundle: herdr agent focus then open -b', () => {
  const cmds = focusCommands({ __CFBundleIdentifier: 'com.mitchellh.ghostty' }, null, HERDR);
  expect(cmds).toHaveLength(2);
  expect(cmds[0]).toEqual({ cmd: 'herdr', args: ['agent', 'focus', 'pa-fx-herdr'] });
  expect(cmds[1]).toEqual({ cmd: 'open', args: ['-b', 'com.mitchellh.ghostty'] });
});
