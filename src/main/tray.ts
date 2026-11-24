import type { MenuItemConstructorOptions } from 'electron';
import type { NavigateTo } from '../shared/ipc';
import type { Snapshot } from '../shared/types';

const MAX_LABEL = 90;

/** The Login Items value to set for this Snapshot (launchAtLogin): its setting when that isn't what was last set, else null. */
export const loginItemChange = (s: Snapshot, last: boolean | null): boolean | null => (s.settings.launchAtLogin === last ? null : s.settings.launchAtLogin);

/** The menu bar count: open asks plus machines that need a sign-in, or '' at zero (prototype marker 1). */
export function trayTitle(s: Snapshot): string {
  const open = s.asks.filter((a) => a.state === 'open');
  const asked = new Set(open.filter((a) => a.kind === 'machine').map((a) => a.machine)); // the machine's own ask counts it
  const n = open.length + s.machines.filter((m) => m.state === 'signed-out' && !asked.has(m.id)).length;
  return n === 0 ? '' : String(n);
}

/**
 * The menu bar dropdown: a downloaded update's offer (spec 6.12), open asks oldest first, then Open Switchboard,
 * Mute sounds (spec 6.9), Check for updates, Install or Uninstall the switchboard command (spec 5.5) and Quit.
 */
export function trayMenu(
  s: Snapshot,
  act: {
    openAsk(askId: string): void;
    open(): void;
    setSoundsOn(on: boolean): void;
    checkForUpdates(): void;
    installUpdate(when: 'now' | 'quit' | 'later'): void;
    runCommand(id: string): void;
    quit(): void;
  }
): MenuItemConstructorOptions[] {
  const name = (id: string | null) => s.sessions.find((x) => x.id === id)?.name;
  const asks = s.asks.filter((a) => a.state === 'open').sort((x, y) => x.since - y.since);
  const items: MenuItemConstructorOptions[] = asks.length
    ? asks.map((a) => ({ label: clip(`${name(a.sessionId) ?? a.machine}: ${a.question}`), click: () => act.openAsk(a.id) }))
    : [{ label: 'Nothing is waiting on you.', enabled: false }];
  const u = s.update;
  const offer: MenuItemConstructorOptions[] = !u
    ? []
    : u.state === 'ready'
      ? [
          { label: `Switchboard ${u.version} is ready`, enabled: false },
          { label: 'Restart now', click: () => act.installUpdate('now') },
          { label: 'Install when I quit', click: () => act.installUpdate('quit') },
          { label: 'Later', click: () => act.installUpdate('later') },
          { type: 'separator' }
        ]
      : [{ label: `Switchboard ${u.version} installs when you quit`, enabled: false }, { label: 'Restart now', click: () => act.installUpdate('now') }, { type: 'separator' }];
  return [
    ...offer,
    ...items,
    { type: 'separator' },
    { label: 'Open Switchboard', click: () => act.open() },
    // Electron flips `checked` before calling click, so the item already holds the new state.
    { label: 'Mute sounds', type: 'checkbox', checked: !s.settings.notify.soundsOn, click: (item) => act.setSoundsOn(!item.checked) },
    { label: 'Check for updates', click: () => act.checkForUpdates() },
    s.settings.cli.installed === true
      ? { label: 'Uninstall the switchboard command', click: () => act.runCommand('app.uninstallCommand') }
      : { label: 'Install the switchboard command', click: () => act.runCommand('app.installCommand') },
    { type: 'separator' },
    { label: 'Quit', click: () => act.quit() }
  ];
}

/** Where picking an ask opens the window: its session, or for a signed-out machine the Sign in to AWS dialog (spec 6.8). */
export function askTarget(s: Snapshot, askId: string): NavigateTo | null {
  const a = s.asks.find((x) => x.id === askId);
  if (!a) return null;
  if (a.sessionId) return { sessionId: a.sessionId, askId };
  return a.kind === 'machine' ? { askId, signin: a.machine } : null;
}

const clip = (t: string): string => (t.length > MAX_LABEL ? t.slice(0, MAX_LABEL - 1) + '…' : t);
