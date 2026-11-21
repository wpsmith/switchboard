// The sidebar's To do group (prototype marker 6), ported from the prototype's renderSide.
import type { Snapshot } from '../../shared/types';
import { esc } from '../format';
import { stripMarkdown } from '../markdown';

// Done to-dos stay visible, struck through, until the next reload, as in the prototype.
const tickedHere = new Set<string>();

/** The To do section's header and rows, or null when there are none. */
export function todoGroup(snap: Snapshot): [string, string] | null {
  const names = new Map(snap.sessions.map((s) => [s.id, s.name]));
  const list = snap.todos.filter((t) => names.has(t.sessionId) && (!t.done || tickedHere.has(t.itemId)));
  if (!list.length) return null;
  return [`<span>To do (${list.filter((t) => !t.done).length})</span>`, list
    .map((t) => `<div class="todo-row ${t.done ? 'done' : ''}">
      <input type="checkbox" data-done="${esc(t.itemId)}" ${t.done ? 'checked' : ''} aria-label="Mark done: ${esc(t.text)}">
      <button class="item" style="border:0" data-go="${esc(t.sessionId)}" data-msg="${esc(t.itemId)}"><span class="top"><span class="name">${esc(names.get(t.sessionId))}</span></span><span class="snip">${esc(stripMarkdown(t.text))}</span></button></div>`)
    .join('')];
}

document.addEventListener('change', (e) => {
  const box = e.target as HTMLInputElement;
  const id = box.closest('.side') ? box.dataset.done : undefined;
  if (!id) return;
  if (box.checked) tickedHere.add(id);
  void window.inbox.setTodoDone(id, box.checked).catch(console.error);
});
