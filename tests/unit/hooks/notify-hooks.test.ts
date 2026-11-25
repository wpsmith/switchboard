// Which hooks look like notification scripts (spec 6.9): a narrow match that always says what matched, and the edit
// that takes one hook out. Pure: text in, text out.
import { describe, expect, it } from 'vitest';
import { findNotifyHooks, notifyMatch, withoutHook } from '../../../src/main/hooks/notify-hooks';

describe('notifyMatch', () => {
  it.each([
    ['bash "$HOME/.claude/hooks/notify.sh" stop', 'a notify script'],
    ['claude-notify --done', 'a notify script'],
    ['terminal-notifier -title Claude -message done', 'terminal-notifier'],
    [`osascript -e 'display notification "done" with title "Claude"'`, 'osascript "display notification"'],
    ['notify-send Claude done', 'notify-send'],
    ['alerter -message hi', 'alerter'],
    ['curl -d done ntfy.sh/mytopic', 'ntfy'],
    ['curl -s https://api.pushover.net/1/messages.json', 'Pushover'],
    ['afplay /System/Library/Sounds/Glass.aiff', 'afplay (plays a sound)'],
    ['say "Claude is done"', 'say (speaks aloud)'],
    ['/usr/bin/say done', 'say (speaks aloud)']
  ])('%s matches as %s', (command, what) => expect(notifyMatch(command)).toBe(what));

  it.each([
    ['ELECTRON_RUN_AS_NODE=1 "/Applications/Switchboard.app/Contents/MacOS/Switchboard" "/x/out/hook/switchboard-hook.js" notification'],
    ["bash '/Users/someone/.claude/hooks/herdr-agent-state.sh' notification"], // the event's name as an argument is not enough
    ['gh-axi'],
    ['npm run essay -- --say-nothing'],
    ['osascript -e "tell app \\"Terminal\\" to activate"']
  ])('%s does not match', (command) => expect(notifyMatch(command)).toBeNull());
});

describe('findNotifyHooks and withoutHook', () => {
  const text = JSON.stringify({
    model: 'opus',
    hooks: {
      Stop: [{ hooks: [{ type: 'command', command: 'make lint' }, { type: 'command', command: 'afplay /x.aiff' }] }],
      Notification: [{ matcher: '', hooks: [{ type: 'command', command: 'terminal-notifier -message hi' }] }, { hooks: [{ type: 'prompt', prompt: 'x' }] }]
    }
  }, null, 2);

  it('finds every match, with its event and place, and skips files that are not JSON', () => {
    const found = findNotifyHooks(text, '/p/settings.json', '~/p');
    expect(found.map((h) => [h.event, h.command, h.matched])).toEqual([
      ['Stop', 'afplay /x.aiff', 'afplay (plays a sound)'],
      ['Notification', 'terminal-notifier -message hi', 'terminal-notifier']
    ]);
    expect(findNotifyHooks('{ not json', '/p', '~/p')).toEqual([]);
  });

  it('removes one hook, then an emptied group, then an emptied event; the rest is kept', () => {
    const [stop, note] = findNotifyHooks(text, '/p/settings.json', '~/p');
    const a = JSON.parse(withoutHook(text, stop!.id));
    expect(a.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: 'make lint' }] }]);
    const b = JSON.parse(withoutHook(text, note!.id));
    expect(b.hooks.Notification).toEqual([{ hooks: [{ type: 'prompt', prompt: 'x' }] }]);
    const only = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] }, model: 'x' });
    expect(JSON.parse(withoutHook(only, findNotifyHooks(only, '/q', 'q')[0]!.id))).toEqual({ hooks: {}, model: 'x' });
  });

  it('refuses when the hook at that place is not the one listed', () => {
    const [stop] = findNotifyHooks(text, '/p/settings.json', '~/p');
    const moved = text.replace('afplay /x.aiff', 'afplay /y.aiff');
    expect(() => withoutHook(moved, stop!.id)).toThrow(/changed/);
  });
});
