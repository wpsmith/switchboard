// The Claude settings screen ({ kind: 'claude' }). For now a shell: one strict JSON editor on `{}` with no
// schema. Task 8 of the settings editor plan replaces its body with the file list and the real editor.
import { navigate, registerView } from '../router';
import type { JsonEditor } from '../claude/monaco';

const IDS = new Set(['claude.editUserSettings', 'claude.editProjectSettings', 'claude.openSettingsFiles', 'jsonEditor.save']);
let editor: JsonEditor | null = null;
const w = window as unknown as { __claudeSaves?: number };
// Test-only until Task 8: e2e counts ⌘S (jsonEditor.save, from keybindings.json) on __claudeSaves.
const save = (): void => void (w.__claudeSaves = (w.__claudeSaves ?? 0) + 1);

/** Runs one of this screen's commands; false for any other id. */
export function runClaudeCommand(id: string, _args: Record<string, unknown>): boolean {
  if (!IDS.has(id)) return false;
  if (id === 'jsonEditor.save') {
    if (editor) save();
    return true;
  }
  const w = window as unknown as { __claudeRuns?: number };
  w.__claudeRuns = (w.__claudeRuns ?? 0) + 1; // test-only until Task 8: e2e checks each command runs once
  navigate({ kind: 'claude' });
  return true;
}

export const jsonEditorFocus = (): boolean => editor?.focused() ?? false;

registerView('claude', (root) => {
  if (root.querySelector('.cs')) return; // a Snapshot redraw: keep the editor
  editor?.dispose();
  editor = null;
  // A header like every settings screen's; the editor fills the rest (in the modal's pane, as it did the main pane).
  root.innerHTML = `<div class="head"><div class="ttl"><span class="name">Claude settings</span><span class="path">Claude Code's settings files. For now one JSON editor; the file list comes with the full editor.</span></div></div>
    <div class="cs"><div class="cs-ed"></div></div>`;
  const host = root.querySelector<HTMLElement>('.cs-ed')!;
  void import('../claude/monaco').then(async ({ createJsonEditor }) => {
    if (!host.isConnected) return; // navigated away while Monaco loaded
    const ed = await createJsonEditor(host, { onSave: save });
    ed.open({ uri: 'file:///untitled.json', text: '{\n}\n', schema: null, strict: true, readOnly: false });
    editor = ed;
  }).catch(console.error);
});
