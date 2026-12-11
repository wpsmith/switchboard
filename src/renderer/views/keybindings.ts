// Settings: Open Keyboard Shortcuts (spec 5.4): every command and its key, searchable. Clicking a row records
// the next key pressed and appends it to keybindings.json. ponytail: one key per recording; chords are typed
// into the file by hand. All settings' Keyboard shortcuts category uses the same rows and recorder.
import type { CommandInfo } from '../../shared/commands';
import { esc } from '../format';
import { navigate, registerView, snapshot } from '../router';
import { fuzzyScore } from '../fuzzy';
import { keyOf } from '../keys';
import { labelOf, loadBindings, shortcutOf } from './palette';

let cmds: CommandInfo[] = [];
let recording: string | null = null;
let note = '';
let painting = false; // a list's redraw drops focus for a moment; that isn't the user leaving the row

/** Fetches the command list (each screen does as it opens, so a command registered since is there); then `then`. */
export function loadCommands(then: () => void): void {
  window.inbox.listCommands().then((c) => {
    cmds = c;
    then();
  }).catch(console.error);
}

/** Why the last recording didn't save, or ''. */
export const shortcutNote = (): string => note;

/** One button per command whose "label id key" `score` keeps (non-null), best first; the recorder acts on them. */
export function shortcutRows(score: (text: string) => number | null): string {
  const rows = cmds
    .map((c) => ({ c, label: labelOf(c), key: shortcutOf(c.id) }))
    .map((x) => ({ ...x, score: score(`${x.label} ${x.c.id} ${x.key}`) }))
    .filter((x) => x.score !== null)
    .sort((a, b) => b.score! - a.score! || a.label.localeCompare(b.label));
  return rows.map(({ c, label, key }) => `<button class="kb-row${recording === c.id ? ' rec' : ''}" data-cmd="${esc(c.id)}" aria-label="${esc(label)}${key ? `, ${esc(key)}` : ''}">
        <span class="ttl">${esc(label)}</span><span class="mono dim">${esc(c.id)}</span>
        ${recording === c.id ? '<span class="hint">Press the new keys. Escape cancels.</span>' : key ? `<kbd>${esc(key)}</kbd>` : '<span></span>'}</button>`).join('');
}

/** Runs `draw` (which replaces rows inside `list`), keeping focus on the row that had it. */
export function keepFocus(list: HTMLElement, draw: () => void): void {
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.cmd;
  painting = true;
  draw();
  if (focused) list.querySelector<HTMLElement>(`.kb-row[data-cmd="${CSS.escape(focused)}"]`)?.focus();
  painting = false;
}

/** Click a row in `list`, then press keys: they're added to keybindings.json. `repaint` redraws the rows. */
export function wireRecorder(list: HTMLElement, repaint: () => void): void {
  list.addEventListener('click', (e) => {
    const row = (e.target as Element).closest<HTMLElement>('.kb-row');
    if (!row) return;
    recording = row.dataset.cmd!;
    note = '';
    repaint();
  });
  list.addEventListener('focusout', () => {
    if (!recording || painting) return;
    recording = null;
    setTimeout(repaint); // after focus has moved, so the redraw doesn't pull it back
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
        repaint();
      });
    }
    repaint();
  });
}

let drawn = '';

function paint(root: HTMLElement): void {
  const q = root.querySelector<HTMLInputElement>('#kbq')?.value.trim() ?? '';
  const html = shortcutRows((t) => fuzzyScore(q, t)) || '<div class="none empty">No commands match.</div>';
  const betaCafe = snapshot().settings.beta?.cafe === true;
  const cafePoints = snapshot().settings.beta?.cafePoints === true;
  const cafeNote = betaCafe ? `<p class="hint">The Café uses the arrow keys, WASD, Space, Enter, Q${cafePoints ? ', Y' : ''} and 1-9 on its map.</p>` : '';
  const key = html + note + cafeNote;
  if (key === drawn) return;
  drawn = key;
  const list = root.querySelector<HTMLElement>('.kb-list')!;
  const noteEl = root.querySelector('.kb-note')!;
  noteEl.innerHTML = cafeNote + (note ? `<p>${esc(note)}</p>` : '');
  keepFocus(list, () => (list.innerHTML = html));
}

registerView('keys', (root) => {
  if (!root.querySelector('.kb')) {
    drawn = '';
    recording = null;
    note = '';
    root.innerHTML = `<div class="head"><div class="ttl"><span class="name">Keyboard Shortcuts</span><span class="path">Click a command, then press its new keys. They're saved to keybindings.json.</span></div>
      <input id="kbq" type="search" placeholder="Search commands and keys" aria-label="Search keyboard shortcuts"><button class="chip ghost" data-kbjson="1">Edit keybindings.json</button></div>
      <div class="kb"><div class="kb-note" role="status"></div><div class="kb-list"></div></div>`;
    root.querySelector('#kbq')!.addEventListener('input', () => paint(root));
    root.querySelector('[data-kbjson]')!.addEventListener('click', () => navigate({ kind: 'all', json: 'keybindings' }));
    wireRecorder(root.querySelector<HTMLElement>('.kb-list')!, () => paint(root));
    loadCommands(() => {
      drawn = '';
      if (root.querySelector('.kb')) paint(root);
    });
  }
  paint(root);
});
