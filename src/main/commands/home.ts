// The home pane's commands (home feed spec 5.7), and View: Toggle Sidebar. They run in the window, which owns the view; no handlers here.
import type { CommandInfo } from '../../shared/commands';
import type { CommandRegistry } from './registry';

export const HOME_COMMANDS: CommandInfo[] = [
  { id: 'view.home', title: 'Show Home', category: 'View', runsIn: 'renderer' },
  { id: 'view.overview', title: 'Show Overview', category: 'View', runsIn: 'renderer' },
  { id: 'view.focus', title: 'Answer in Focus', category: 'View', runsIn: 'renderer' },
  { id: 'view.cafe', title: 'Show The Café', category: 'View', runsIn: 'renderer', when: 'betaCafe' },
  { id: 'view.toggleSidebar', title: 'View: Toggle Sidebar', category: 'View', runsIn: 'renderer' },
  { id: 'home.markAllSeen', title: 'Mark All as Seen', category: 'Home', runsIn: 'renderer' },
  { id: 'home.toggleSort', title: 'Toggle Feed Sort Order', category: 'Home', runsIn: 'renderer' }
];

export const HOME_KEYBINDINGS: { key: string; command: string; when?: string }[] = [
  { key: 'cmd+1', command: 'view.home' },
  { key: 'cmd+2', command: 'view.overview' },
  { key: 'cmd+3', command: 'view.focus' },
  { key: 'cmd+4', command: 'view.cafe', when: 'betaCafe' },
  { key: 'cmd+b', command: 'view.toggleSidebar', when: '!textInputFocus' }
];

export function registerHomeCommands(reg: CommandRegistry): void {
  for (const c of HOME_COMMANDS) reg.register(c);
}
