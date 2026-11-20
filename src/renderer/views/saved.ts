// The Saved answers view (prototype marker 10), ported from the prototype's renderSaved, and the list of
// saved answers the sidebar count and the thread's "Saved" tags read.
import type { SavedAnswer, Snapshot } from '../../shared/types';
import { ago, esc, minsSince } from '../format';
import { refresh, registerView, snapshot } from '../router';

// Saved answers aren't in the Snapshot, so they're refetched whenever a new one arrives (the store changed).
// ponytail: one searchSaved('') per Snapshot; put a count and the saved ask ids in the Snapshot if that gets slow.
let all: { snap: Snapshot | null; list: SavedAnswer[] } = { snap: null, list: [] };

/** Every saved answer, newest first, as of the last Snapshot. */
export function savedAnswers(): SavedAnswer[] {
  const snap = snapshot();
  if (all.snap !== snap) {
    all = { ...all, snap };
    void window.inbox.searchSaved('').then((list) => {
      if (all.snap !== snap) return; // a newer fetch is on its way
      all = { snap, list };
      refresh();
    }).catch(console.error); // keeps the last list; the next Snapshot retries
  }
  return all.list;
}

let shown = ''; // the search the list was last drawn for, and what it found

function row(x: SavedAnswer): string {
  const m = minsSince(x.savedAt);
  return `<div class="sv"><div class="q">${esc(x.question)}</div><div class="src">${esc(x.sessionName)}<br>${m < 1440 ? 'today' : `${ago(m)} ago`}</div><div class="a">${esc(x.answer)}</div></div>`;
}

function paint(root: HTMLElement): void {
  const q = root.querySelector<HTMLInputElement>('#sq')!.value.trim();
  const total = savedAnswers().length;
  void window.inbox.searchSaved(q).then((list) => {
    if (root.querySelector<HTMLInputElement>('#sq')?.value.trim() !== q) return; // typed on meanwhile
    const html = list.length
      ? list.map(row).join('')
      : `<div class="sv-empty">${total ? 'No saved answers match.' : 'No saved answers yet. Click "Save answer" under any reply you send to an ask.'}</div>`;
    if (html === shown) return;
    shown = html;
    root.querySelector('.svlist')!.innerHTML = html;
  }).catch(console.error);
}

registerView('saved', (root) => {
  if (!root.querySelector('#sq')) {
    shown = '';
    root.innerHTML = `<div class="saved-head"><b style="font-size:14px">Saved answers</b><input id="sq" type="search" placeholder="Search questions and answers" aria-label="Search saved answers"></div>
    <div class="svlist" style="grid-row: 2 / -1; overflow-y:auto"></div>`;
    root.querySelector('#sq')!.addEventListener('input', () => paint(root));
  }
  paint(root);
});
