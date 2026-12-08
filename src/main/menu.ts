// The application menu: Electron's default one, plus Settings… in the app menu (where macOS puts it) and under
// File. Both run settings.open; ⌘, shows on File's only. The window's keybinding (keybindings.json) sees ⌘, first,
// and the menu only answers a key the page didn't take, so one press opens Settings once.
// The agent menu: right-click on a sidebar row (ask-for-status spec 5.5, Task 5).
import type { MenuItemConstructorOptions } from 'electron';
import type { Session, Machine, Ask, Resend, NotifyEvent, Snooze } from '../shared/types';
import { NOTIFY_LABEL } from '../shared/notify';
import type { RunCommand } from '../shared/commands';
import type { StatusFacts } from '../shared/status';
import { blockedWhy, menuSub, queuedAsk } from '../shared/status';

export function appMenu(appName: string, run: (command: string) => void): MenuItemConstructorOptions[] {
  const settings = (accelerator?: string): MenuItemConstructorOptions => ({ label: 'Settings…', ...(accelerator && { accelerator }), click: () => run('settings.open') });
  return [
    {
      label: appName,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        settings(),
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    { label: 'File', submenu: [settings('CmdOrCtrl+,'), { type: 'separator' }, { role: 'close' }] },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' }
  ];
}

/**
 * The agent menu (ask-for-status spec 5.5): Open, Ask for status, Summarize thread, Show in terminal, Mute, Remove. Items run commands
 * through the registry (`run`); Ask for status and Summarize run in the window (`toWindow`), so the icon's handler shows its card,
 * dialog or toast. A disabled item's reason, or what clicking shows, is its sublabel (macOS 14.4+) and toolTip (before).
 */
export function agentMenu(
  s: Session,
  m: Machine | undefined,
  asks: Ask[],
  facts: StatusFacts | undefined,
  resends: Resend[] | undefined,
  now: number,
  reuseWithinMin: number,
  run: (command: string, args?: Record<string, unknown>) => void,
  toWindow: (c: RunCommand) => void,
  snoozes: Snooze[] = []
): MenuItemConstructorOptions[] {
  const sub = menuSub(s, m, asks, facts, now, reuseWithinMin, queuedAsk(resends, s.id));
  const askItem: MenuItemConstructorOptions = {
    label: 'Ask for status',
    accelerator: 'Shift+Cmd+U',
    registerAccelerator: false,
    enabled: !blockedWhy(s, m, asks),
    click: () => toWindow({ id: 'agent.askStatus', args: { id: s.id } }),
    ...(sub && { sublabel: sub, toolTip: sub })
  };
  const termEnabled = !!(s.target.kind !== 'none' && m?.state === 'connected');
  return [
    { label: 'Open', click: () => run('agent.open', { id: s.id }) },
    askItem,
    { label: 'Summarize thread', click: () => toWindow({ id: 'agent.summarize', args: { id: s.id } }) },
    { label: 'Show in terminal', enabled: termEnabled, click: () => run('agent.showInTerminal', { id: s.id }) },
    { type: 'separator' },
    { label: 'Notifications', submenu: notifyMenu(s, snoozes, new Date(now), run) },
    { label: 'Archive', toolTip: "Returns when it's active again", click: () => run('agent.archive', { id: s.id }) },
    { label: 'Remove from Switchboard', accelerator: 'Backspace', registerAccelerator: false, click: () => run('agent.remove', { id: s.id, confirm: true }) } // as ⌫
  ];
}

type Run = (command: string, args?: Record<string, unknown>) => void;
const hm = (iso: string): string => {
  const d = new Date(iso);
  return d.getFullYear() >= 9999 ? 'you turn it back on' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * A session's notifications (notification rules spec 6): the agent menu's Notifications submenu, and the thread
 * header bell's menu. Resume first while the session, or every session of its name, is snoozed.
 */
export function notifyMenu(s: Pick<Session, 'id' | 'name' | 'muted'>, snoozes: Snooze[], now: Date, run: Run): MenuItemConstructorOptions[] {
  const on = (x: Snooze) => Date.parse(x.until) > now.getTime() && !x.types?.length;
  const held = snoozes.find((x) => on(x) && x.session === s.id) ?? snoozes.find((x) => on(x) && x.agent === s.name && !x.session);
  const snooze = (scope: 'session' | 'agent', f: '1h' | 'tomorrow' | 'off') => () => run('notify.snooze', { id: s.id, scope, for: f });
  return [
    ...(held
      ? [{ label: 'Resume notifications', sublabel: `Snoozed until ${hm(held.until)}`, click: () => run('notify.resume', { id: s.id, scope: held.session ? 'session' : 'agent' }) }, { type: 'separator' as const }]
      : []),
    { type: 'checkbox', checked: s.muted, label: 'Mute this session', accelerator: 'Shift+Cmd+M', registerAccelerator: false, click: () => run('agent.toggleMute', { id: s.id }) },
    { type: 'separator' },
    { label: 'Snooze this session for 1 hour', click: snooze('session', '1h') },
    { label: 'Snooze this session until tomorrow', sublabel: 'Until 08:00', click: snooze('session', 'tomorrow') },
    {
      label: `Snooze ${s.name}`, sublabel: `Every session named ${s.name}`,
      submenu: [
        { label: 'For 1 hour', click: snooze('agent', '1h') },
        { label: 'Until tomorrow', click: snooze('agent', 'tomorrow') },
        { label: 'Until I turn it back on', click: snooze('agent', 'off') }
      ]
    },
    { type: 'separator' },
    { label: `Notification rules for ${s.name}…`, click: () => run('settings.open', { screen: 'notifications', agent: s.name }) }
  ];
}

/** A panel's snooze menu (notification rules spec 6): its type, then its agent and session when it has one. */
export function panelMenu(n: { event: NotifyEvent; sessionId: string | null }, s: Pick<Session, 'id' | 'name'> | undefined, run: Run): MenuItemConstructorOptions[] {
  const type = (f: '1h' | 'tomorrow' | 'off') => () => run('notify.snooze', { type: n.event, for: f });
  const agent = (f: '1h' | 'tomorrow') => () => run('notify.snooze', { id: s!.id, scope: 'agent', for: f });
  return [
    { label: NOTIFY_LABEL[n.event], enabled: false },
    { label: 'Snooze for 1 hour', click: type('1h') },
    { label: 'Snooze until tomorrow', sublabel: 'Until 08:00', click: type('tomorrow') },
    { label: 'Until I turn it back on', click: type('off') },
    { type: 'separator' },
    ...(s
      ? [
          { label: s.name, enabled: false },
          { label: 'Snooze for 1 hour', click: agent('1h') },
          { label: 'Snooze until tomorrow', sublabel: 'Until 08:00', click: agent('tomorrow') },
          { label: 'Mute this session', click: () => run('agent.toggleMute', { id: s.id }) },
          { type: 'separator' as const }
        ]
      : []),
    { label: 'Notification settings…', click: () => run('settings.open', { screen: 'notifications' }) }
  ];
}
