// The Claude settings screen ({ kind: 'claude' }). For now a shell: one strict JSON editor on `{}` with no
// schema. Task 8 of the settings editor plan replaces its body with the file list and the real editor.
import { navigate, registerView } from '../router';
import type { JsonEditor } from '../claude/monaco';

const IDS = new Set(['claude.editUserSettings', 'claude.editProjectSettings', 'claude.openSettingsFiles', 'jsonEditor.save']);
let editor: JsonEditor | null = null;

/** Runs one of this screen's commands; false for any other id. */
export function runClaudeCommand(id: string, _args: Record<string, unknown>): boolean {
  if (!IDS.has(id)) return false;
  navigate({ kind: 'claude' });
  return true;
}

export const jsonEditorFocus = (): boolean => editor?.focused() ?? false;

window.inbox.onRunCommand((c) => runClaudeCommand(c.id, c.args)); // until runRendererCommand (commands plan Task 4)

registerView('claude', (root) => {
  if (root.querySelector('.cs')) return; // a Snapshot redraw: keep the editor
  editor?.dispose();
  editor = null;
  root.innerHTML = '<div class="cs"><div class="cs-ed"></div></div>';
  const host = root.querySelector<HTMLElement>('.cs-ed')!;
  void import('../claude/monaco').then(async ({ createJsonEditor }) => {
    if (!host.isConnected) return; // navigated away while Monaco loaded
    const w = window as unknown as { __claudeSaves?: number };
    // Test-only until Task 8: e2e counts ⌘S on __claudeSaves.
    const ed = await createJsonEditor(host, { onSave: () => { w.__claudeSaves = (w.__claudeSaves ?? 0) + 1; } });
    ed.open({ uri: 'file:///untitled.json', text: '{\n}\n', schema: null, strict: true, readOnly: false });
    editor = ed;
  }).catch(console.error);
});
