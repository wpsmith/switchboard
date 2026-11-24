import { describe, expect, it } from 'vitest';
import { CLAUDE_KEYBINDINGS, registerClaudeCommands } from '../../../src/main/commands/claude';
import { CommandRegistry } from '../../../src/main/commands/registry';

describe('registerClaudeCommands', () => {
  it('registers the Claude settings commands and Open Settings/Keybindings (JSON), all in the renderer', () => {
    const reg = new CommandRegistry(() => {});
    registerClaudeCommands(reg);
    expect(reg.list()).toEqual([
      { id: 'claude.editUserSettings', title: 'Edit User Settings', category: 'Claude', runsIn: 'renderer' },
      {
        id: 'claude.editProjectSettings', title: 'Edit Project Settings', category: 'Claude', when: 'agentOpen && !agentRemote', runsIn: 'renderer',
        args: [{ name: 'id', type: 'string', description: 'The agent; the open one by default' }]
      },
      { id: 'claude.openSettingsFiles', title: 'Open Settings Files', category: 'Claude', runsIn: 'renderer' },
      { id: 'jsonEditor.save', title: 'Save File', category: 'JSON Editor', when: 'jsonEditorFocus', runsIn: 'renderer' },
      { id: 'settings.openJson', title: 'Open Settings (JSON)', category: 'Settings', runsIn: 'renderer' },
      { id: 'keybindings.openJson', title: 'Open Keybindings (JSON)', category: 'Keybindings', runsIn: 'renderer' }
    ]);
  });

  it('throws when called twice, because register refuses a duplicate id', () => {
    const reg = new CommandRegistry(() => {});
    registerClaudeCommands(reg);
    expect(() => registerClaudeCommands(reg)).toThrow(/already registered/);
  });

  it('binds cmd+s to jsonEditor.save while the editor has focus', () => {
    expect(CLAUDE_KEYBINDINGS).toEqual([{ key: 'cmd+s', command: 'jsonEditor.save', when: 'jsonEditorFocus' }]);
  });
});
