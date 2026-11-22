// Settings: Open Keyboard Shortcuts (spec 5.4): every command and its key, searchable. Clicking a row records
// the next key pressed and appends it to keybindings.json. ponytail: one key per recording; chords are typed
// into the file by hand.
import type { CommandInfo } from '../../shared/commands';
import { esc } from '../format';
import { registerView } from '../router';
import { fuzzyScore } from '../fuzzy';
import { keyOf } from '../keys';
import { labelOf, loadBindings, shortcutOf } from './palette';

let cmds: CommandInfo[] = [];
let recording: string | null = null;
let note = '';
let drawn = '';
let painting = false; // the list's redraw drops focus for a moment; that isn't the user leaving the row

function paint(root: HTMLElement): void {
  const q = root.querySelector<HTMLInputElement>('#kbq')?.value.trim() ?? '';
  const rows = cmds
    .map((c) => ({ c, label: labelOf(c), key: shortcutOf(c.id) }))
    .map((x) => ({ ...x, score: fuzzyScore(q, `${x.label} ${x.c.id} ${x.key}`) }))
    .filter((x) => x.score !== null)
    .sort((a, b) => b.score! - a.score! || a.label.localeCompare(b.label));
  const html = rows.length
    ? rows.map(({ c, label, key }) => `<button class="kb-row${recording === c.id ? ' rec' : ''}" data-cmd="${esc(c.id)}" aria-label="${esc(label)}${key ? `, ${esc(key)}` : ''}">
        <span class="ttl">${esc(label)}</span><span class="mono dim">${esc(c.id)}</span>
        ${recording === c.id ? '<span class="hint">Press the new keys. Escape cancels.</span>' : key ? `<kbd>${esc(key)}</kbd>` : '<span></span>'}</button>`).join('')
    : '<div class="none empty">No commands match.</div>';
  const key = html + note;
  if (key === drawn) return;
  drawn = key;
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.cmd;
  painting = true;
  root.querySelector('.kb-list')!.innerHTML = html;
  root.querySelector('.kb-note')!.textContent = note;
  if (focused) root.querySelector<HTMLElement>(`.kb-row[data-cmd="${CSS.escape(focused)}"]`)?.focus();
  painting = false;
}

registerView('keys', (root) => {
  if (!root.querySelector('.kb')) {
    drawn = '';
    recording = null;
    note = '';
    root.innerHTML = `<div class="head"><div class="ttl"><span class="name">Keyboard Shortcuts</span><span class="path">Click a command, then press its new keys. They're saved to keybindings.json.</span></div>
      <input id="kbq" type="search" placeholder="Search commands and keys" aria-label="Search keyboard shortcuts"></div>
      <div class="kb"><div class="kb-note" role="status"></div><div class="kb-list"></div></div>`;
    root.querySelector('#kbq')!.addEventListener('input', () => paint(root));
    const list = root.querySelector<HTMLElement>('.kb-list')!;
    list.addEventListener('click', (e) => {
      const row = (e.target as Element).closest<HTMLElement>('.kb-row');
      if (!row) return;
      recording = row.dataset.cmd!;
      note = '';
      paint(root);
    });
    list.addEventListener('focusout', () => {
      if (!recording || painting) return;
      recording = null;
      setTimeout(() => paint(root)); // after focus has moved, so the redraw doesn't pull it back
    });
    // Before the keybinding listener on document: preventDefault keeps the key from running anything.
    list.addEventListener('keydown', (e) => {
      if (!recording) return;
      const k = keyOf(e);
      if (!k) return; // a modifier on its own: wait for the key
      e.preventDefault();
      const command = recording;
      recording = null;
      if (k !== 'escape') {
        void window.inbox.addKeybinding({ key: k, command }).then(loadBindings, (err: Error) => {
          note = err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
          paint(root);
        });
      }
      paint(root);
    });
    void window.inbox.listCommands().then((c) => {
      cmds = c;
      drawn = '';
      if (root.querySelector('.kb')) paint(root);
    }).catch(console.error);
  }
  paint(root);
});
