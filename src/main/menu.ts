// The application menu: Electron's default one, plus Settings… in the app menu (where macOS puts it) and under
// File. Both run settings.open; ⌘, shows on File's only. The window's keybinding (keybindings.json) sees ⌘, first,
// and the menu only answers a key the page didn't take, so one press opens Settings once.
// The agent menu: right-click on a sidebar row (ask-for-status spec 5.5, Task 5).
import type { MenuItemConstructorOptions } from 'electron';
import type { Session, Machine, Ask, Resend } from '../shared/types';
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
 * The agent menu (ask-for-status spec 5.5): Open, Ask for status, Show in terminal, Mute, Remove. Items run commands
 * through the registry (`run`); Ask for status runs in the window (`toWindow`), so the icon's handler shows its card,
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
  toWindow: (c: RunCommand) => void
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
    { label: 'Show in terminal', enabled: termEnabled, click: () => run('agent.showInTerminal', { id: s.id }) },
    { type: 'separator' },
    { type: 'checkbox', checked: s.muted, label: 'Mute notifications', accelerator: 'Shift+Cmd+M', registerAccelerator: false, click: () => run('agent.toggleMute', { id: s.id }) },
    { label: 'Remove from Switchboard', accelerator: 'Backspace', registerAccelerator: false, click: () => run('agent.remove', { id: s.id, confirm: true }) } // as ⌫
  ];
}
