// The Claude settings editor's commands (plan "Where this plan meets the commands plan"). All run in the window,
// so main has no handlers; views/claude-settings.ts's runClaudeCommand runs them.
import type { CommandInfo } from '../../shared/commands';
import type { CommandRegistry } from './registry';

export const CLAUDE_COMMANDS: CommandInfo[] = [
  { id: 'claude.editUserSettings', title: 'Edit User Settings', category: 'Claude', runsIn: 'renderer' },
  {
    id: 'claude.editProjectSettings', title: 'Edit Project Settings', category: 'Claude', when: 'agentOpen && !agentRemote', runsIn: 'renderer',
    args: [{ name: 'id', type: 'string', description: 'The agent; the open one by default' }]
  },
  { id: 'claude.openSettingsFiles', title: 'Open Settings Files', category: 'Claude', runsIn: 'renderer' },
  { id: 'jsonEditor.save', title: 'Save File', category: 'JSON Editor', when: 'jsonEditorFocus', runsIn: 'renderer' },
  // Switchboard's own files, in All settings' JSON view (views/all-settings.ts).
  { id: 'settings.openJson', title: 'Open Settings (JSON)', category: 'Settings', runsIn: 'renderer' },
  { id: 'keybindings.openJson', title: 'Open Keybindings (JSON)', category: 'Keybindings', runsIn: 'renderer' }
];

export const CLAUDE_KEYBINDINGS: { key: string; command: string; when?: string }[] = [
  { key: 'cmd+s', command: 'jsonEditor.save', when: 'jsonEditorFocus' }
];

export function registerClaudeCommands(reg: CommandRegistry): void {
  for (const c of CLAUDE_COMMANDS) reg.register(c);
}
