// The thread's find state (search spec 5.6): opening a hit pages the thread to it, marks every match in the
// session's hit items, and shows the find bar; ⌘G / ⇧⌘G step through the hits, Esc clears them.
import type { SearchHit, SearchGroup } from '../../shared/search.js';
import type { Session, ThreadItem } from '../../shared/types.js';
import { matchText } from '../../shared/search-match.js';
import { esc } from '../format.js';
import { endPreview, mainView, navigate, previewing, refresh } from '../router.js';
import { flashAt } from '../views/thread.js';
import { openSearchView } from './view.js';
import { getState, remember } from './state.js';
import { endSideSearch } from './sidebar-field.js';

export interface FindState {
  sessionId: string;
  words: string[];
  hits: SearchHit[]; // the session's hits, oldest first
  cur: number;
  from: 'overlay' | 'view' | 'sidebar' | 'quick';
  preview: boolean; // the sidebar's preview: the session isn't marked seen until it's opened (ruling R1)
}

let find: FindState | null = null;

const target = (h: SearchHit): void => flashAt({ sessionId: h.sessionId, id: h.source === 'message' ? h.itemId : undefined, ts: h.ts });

export function openHit(hit: SearchHit, group: SearchGroup, words: string[], from: FindState['from']): void {
  const hits = [...group.hits].sort((a, b) => a.ts - b.ts);
  find = { sessionId: group.sessionId, words, hits, cur: Math.max(0, hits.findIndex((h) => h.key === hit.key)), from, preview: from === 'sidebar' };
  if (from !== 'sidebar') remember(getState().query); // a search that was used: "Recent searches" (spec 5.1); a preview isn't yet
  target(hits[find.cur]);
  navigate({ kind: 'session', id: group.sessionId, tab: 'thread' }, false, find.preview);
}

/** The find state while its session's thread is on screen. */
export function findState(): FindState | null {
  const v = mainView();
  return find && v?.kind === 'session' && v.tab === 'thread' && v.id === find.sessionId ? find : null;
}

/** Drops the find state: the marks and the find bar go, redrawn now unless `redraw` is false (mid-draw). */
export function clearFind(redraw = true): void {
  if (!find) return;
  find = null;
  if (redraw) refresh();
}

/** Clear or Esc: the marks and the find bar go, and a search from the sidebar ends there too (spec 5.1). */
export function closeFind(): void {
  if (find?.from === 'sidebar') endSideSearch();
  clearFind();
}

/** Moves to the next (1) or previous (-1) hit, wrapping, and pages the thread to it. */
export function step(by: number): void {
  const f = findState();
  if (!f) return;
  f.cur = (f.cur + by + f.hits.length) % f.hits.length;
  target(f.hits[f.cur]);
  refresh();
}

/** Ends the sidebar's preview: the session counts as opened, so Core is told it's on screen. */
export function commitPreview(): void {
  if (find?.preview) remember(getState().query);
  if (find) find.preview = false;
  endPreview();
  refresh();
}

/** The find bar's markup for the `.find` slot, or '' with no find state. */
export function findBar(s: Session): string {
  const f = findState();
  if (!f || f.sessionId !== s.id) return '';
  const back = f.from === 'view' ? `<button type="button" data-find="back">← Results</button>` : '';
  const pill = f.from === 'sidebar' && f.preview ? `<span class="pill srch">Preview · Enter to open</span>` : '';
  return `<div class="findbar srch" role="search" aria-label="Matches in this session">${back}<span class="fq">“${esc(f.words.join(' '))}”</span>`
    + `<span>${f.cur + 1} of ${f.hits.length} in ${esc(s.name)}</span>`
    + `<button type="button" data-find="-1" aria-label="Previous match" title="Previous match (⇧⌘G)">‹</button>`
    + `<button type="button" data-find="1" aria-label="Next match" title="Next match (⌘G)">›</button>`
    + `<span class="sp"></span>${pill}<button type="button" data-find="clear" title="Esc">Clear</button></div>`;
}

/** What the marks depend on ('' with no find state): the thread re-marks only when this or its messages change. */
export function findKey(): string {
  const f = findState();
  return f ? JSON.stringify([f.sessionId, f.words, f.hits.map((h) => h.key)]) : '';
}

/**
 * Wraps the matches in the hit items' text with `<mark class="srch hit">`. Only text nodes are touched, so
 * attributes and links' hrefs never are. Idempotent: old marks go first.
 */
export function markThread(box: HTMLElement): void {
  const old = box.querySelectorAll('mark.hit');
  if (old.length) {
    for (const m of old) m.replaceWith(...m.childNodes);
    box.normalize();
  }
  const f = findState();
  if (!f) return;
  for (const h of f.hits) {
    const el = h.itemId ? box.querySelector<HTMLElement>(`#msg-${CSS.escape(h.itemId)}`) : null;
    const txt = el?.querySelector('.txt');
    if (!txt) continue;
    const walk = document.createTreeWalker(txt, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walk.nextNode()) nodes.push(walk.currentNode as Text);
    for (const n of nodes) markText(n, f.words);
  }
}

/** Outlines the current hit (`.hit-cur`) and no other; a class change only, so a selection stays. */
export function markCurrent(box: HTMLElement): void {
  const f = findState(), id = f?.hits[f.cur]?.itemId, cur = id ? `msg-${id}` : null;
  for (const el of box.querySelectorAll('.hit-cur')) if (el.id !== cur) el.classList.remove('hit-cur');
  if (cur) box.querySelector(`#${CSS.escape(cur)}`)?.classList.add('hit-cur');
}

/** Each query word on its own: the item matched as a whole, so a word may sit in any of its text nodes. */
export function markText(n: Text, words: string[]): void {
  const text = n.data;
  const ranges: [number, number][] = [];
  for (const [s, e] of words.flatMap((w) => matchText([w], text)?.ranges ?? []).sort((a, b) => a[0] - b[0])) {
    const last = ranges.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e); // two words' marks overlap: one mark
    else ranges.push([s, e]);
  }
  if (!ranges.length) return;
  const out: Node[] = [];
  let at = 0;
  for (const [s, e] of ranges) {
    if (s > at) out.push(document.createTextNode(text.slice(at, s)));
    const m = document.createElement('mark');
    m.className = 'srch hit';
    m.textContent = text.slice(s, e);
    out.push(m);
    at = e;
  }
  if (at < text.length) out.push(document.createTextNode(text.slice(at)));
  n.replaceWith(...out);
}

/** Transcript hits as cards among the items, by `ts` (Task 12). Stage 1 has no transcript hits: the items as they are. */
export function cards(items: ThreadItem[]): ThreadItem[] {
  return items;
}

document.addEventListener('click', (e) => {
  const t = e.target as Element;
  const b = t.closest<HTMLElement>('.main [data-find]');
  if (b) {
    const act = b.dataset.find!;
    if (act === 'clear') closeFind();
    else if (act === 'back') openSearchView();
    else step(Number(act));
  }
  // Any click into the previewed thread opens it
  const v = mainView();
  if (previewing() && v?.kind === 'session' && v.id === previewing() && t.closest('.main')) commitPreview();
});
