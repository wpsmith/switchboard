// The application menu: Electron's default one, plus Settings… in the app menu (where macOS puts it) and under
// File. Both run settings.open; ⌘, shows on File's only. The window's keybinding (keybindings.json) sees ⌘, first,
// and the menu only answers a key the page didn't take, so one press opens Settings once.
// The agent menu: right-click on a sidebar row (ask-for-status spec 5.5, Task 5).
import type { MenuItemConstructorOptions } from 'electron';
import type { Session, Machine, Ask } from '../shared/types';
import type { StatusFacts, Queued } from '../shared/status';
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
 * Agent context menu (ask-for-status spec 5.5): Open, Ask for status, Show in terminal, Mute, Remove.
 * Items run commands through the registry. sublabel (macOS 14.4+) or toolTip shows disabled reasons or reuse text.
 */
export function agentMenu(
  s: Session,
  m: Machine | undefined,
  asks: Ask[],
  facts: StatusFacts | undefined,
  resends: { tries: number; of: number }[] | undefined,
  now: number,
  reuseWithinMin: number,
  run: (command: string, args?: unknown) => void
): MenuItemConstructorOptions[] {
  const queued = queuedAsk(resends as any, s.id); // queuedAsk expects Resend[], we pass the shape menuSub needs
  const why = blockedWhy(s, m, asks);
  const sub = why || menuSub(s, m, asks, facts, now, reuseWithinMin, queued ? { tries: queued.tries, of: queued.of } : undefined);
  const askItem: MenuItemConstructorOptions = {
    label: 'Ask for status',
    accelerator: 'Shift+Cmd+U',
    registerAccelerator: false,
    enabled: !why,
    click: () => run('agent.askStatus', { id: s.id })
  };
  if (sub) {
    // macOS 14.4+ uses sublabel; before that, toolTip
    askItem.sublabel = sub;
    askItem.toolTip = sub;
  }

  const termEnabled = !!(s.target.kind !== 'none' && m?.state === 'connected');
  return [
    { label: 'Open', click: () => run('agent.open', { id: s.id }) },
    askItem,
    { label: 'Show in terminal', enabled: termEnabled, click: () => run('agent.showInTerminal', { id: s.id }) },
    { type: 'separator' },
    { label: 'Mute notifications', accelerator: 'Shift+Cmd+M', registerAccelerator: false, click: () => run('agent.toggleMute', { id: s.id }) },
    { label: 'Remove from Switchboard', accelerator: 'Backspace', registerAccelerator: false, click: () => run('agent.remove', { id: s.id }) }
  ];
}
