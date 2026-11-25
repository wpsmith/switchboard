// The Search view (search spec 5.1): the field, the filter bar, the machine strip and the results on the left, and
// the selected match with the items around it on the right. Drawn in place: Snapshots and new results redraw the
// filters, the list and the preview, never the field, so it keeps focus and caret.
import type { SearchGroup, SearchHit } from '../../shared/search.js';
import type { Session, Snapshot, ThreadItem } from '../../shared/types.js';
import { queryWords } from '../../shared/search-match.js';
import { esc, hhmm } from '../format.js';
import { keyOf } from '../keys.js';
import { renderMarkdown } from '../markdown.js';
import { currentView, mainView, navigate, registerView, snapshot, type View } from '../router.js';
import { where } from '../views/sidebar.js';
import { markText, openHit } from './find.js';
import { filterChange, filterClick, filterRow, getMachineLabel, keepPlace, renderResults, replaceFilters } from './results.js';
import { expandMore, getState, move, onChange, refresh, resume, rows, setOrigin, setQuery, setSel, type SearchState } from './state.js';

const PLACEHOLDER = 'The match you select shows here with the messages around it.';

let back: View | null = null; // the main pane's view before the Search view
let ui: {
  box: HTMLElement;
  head: HTMLElement;
  input: HTMLInputElement;
  list: HTMLElement;
  prev: HTMLElement;
  filters: string; // the last HTML of each part, so a redraw only rewrites what changed
  html: string;
  prevHtml: string;
  sel: string | null | undefined; // the selection last scrolled to
  around: { key: string; items: ThreadItem[] | null } | null; // getAround for the selected hit
  trashed: string;
} | null = null;

const trashedOf = (s: Snapshot): string => s.sessions.filter((x) => x.trashedAt != null).map((x) => x.id).join(' ');

/** Opens the Search view, remembering what the main pane showed; a query different from the shared one replaces it. */
export function openSearchView(query?: string): void {
  const v = mainView();
  if (v?.kind !== 'search') back = v;
  setOrigin('view');
  if (query !== undefined && query !== getState().query) setQuery(query);
  else resume();
  navigate({ kind: 'search' });
  if (!ui) return;
  ui.input.focus();
  ui.input.setSelectionRange(ui.input.value.length, ui.input.value.length);
}

/** ⇧⌘F while the Search view shows: its field takes focus instead of the overlay opening. False when it isn't showing. */
export function focusSearchView(query?: string): boolean {
  if (currentView()?.kind !== 'search' || !ui?.box.isConnected) return false;
  if (query !== undefined && query !== getState().query) setQuery(query);
  ui.input.focus();
  return true;
}

/** Esc in the field, or Close: back to what the main pane showed; leaving stops the search but keeps it (router). */
function close(): void {
  navigate(back ?? { kind: 'home' });
}

function selected(st: SearchState): { hit: SearchHit; group: SearchGroup } | null {
  for (const group of st.results?.groups ?? []) {
    const hit = group.hits.find((h) => h.key === st.sel);
    if (hit) return { hit, group };
  }
  return null;
}

/** Enter or Open: the selected hit's session, at the hit; an "N more" row expands. */
function openSelected(): void {
  const st = getState(), f = selected(st);
  if (f) {
    return openHit(f.hit, f.group, queryWords(st.query), 'view');
  }
  if (st.sel?.startsWith('more-')) expandMore(st.sel.slice('more-'.length), 'full');
}

function build(root: HTMLElement): void {
  root.innerHTML = `<section class="sview srch" aria-label="Search">
    <div class="shead">
      <div class="field">
        <input type="text" role="combobox" aria-label="Search all sessions" aria-expanded="true" aria-controls="sres" aria-autocomplete="list" autocomplete="off" spellcheck="false" placeholder="Search all sessions">
        <span class="sc">⇧⌘F</span>
      </div>
      <button type="button" class="chip" data-close title="Close (Esc)">Close</button>
    </div>
    <div class="split">
      <div class="sres" id="sres" role="listbox" aria-label="Search results"></div>
      <div class="prev" role="region" aria-label="Preview"></div>
    </div>
  </section>`;
  const box = root.querySelector<HTMLElement>('.sview')!;
  const input = box.querySelector('input')!;
  ui = { box, head: box.querySelector('.shead')!, input, list: box.querySelector('.sres')!, prev: box.querySelector('.prev')!,
    filters: '', html: '', prevHtml: '', sel: undefined, around: null, trashed: trashedOf(snapshot()) };
  input.value = getState().query;

  input.addEventListener('input', () => setQuery(input.value));
  input.addEventListener('keydown', (e) => {
    const k = keyOf(e), st = getState();
    if (k === 'escape') close();
    else if (k === 'enter') openSelected();
    else if (k === 'down' || k === 'up') {
      const all = rows(st.results ?? { id: st.id, groups: [], removedHits: 0, capped: false, machines: {} }, st.expanded, 'full', false);
      setSel(move(st.sel, k === 'down' ? 1 : -1, all));
    } else return;
    e.preventDefault();
  });
  ui.list.addEventListener('mousedown', (e) => e.preventDefault()); // the field keeps focus
  box.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-close]')) return close();
    if (t.closest('[data-open]')) return openSelected();
    const rec = t.closest<HTMLElement>('[data-recent]');
    if (rec) return setQuery(rec.dataset.recent!);
    const row = t.closest<HTMLElement>('[role=option]');
    if (row?.dataset.hit) return setSel(row.dataset.hit); // a click selects; Enter or Open opens
    if (row?.dataset.expand) return expandMore(row.dataset.expand, 'full');
    filterClick(t);
  });
  box.addEventListener('change', (e) => filterChange(e.target as HTMLElement));
}

function paint(): void {
  if (!ui?.box.isConnected) return;
  const st = getState(), snap = snapshot();
  if (ui.input.value !== st.query) ui.input.value = st.query; // a recent search, or ⇧⌘F with a query
  const machines = snap.machines.map((m) => ({ id: m.id, label: m.label }));
  const f = filterRow(st.filters, machines, { transcripts: !!snap.transcriptSearch }); // the Transcripts ticks: R6
  if (f !== ui.filters) {
    replaceFilters(ui.head, f);
    ui.filters = f;
  }
  const html = renderResults('full', st, snap, false);
  if (html !== ui.html) {
    const list = ui.list;
    keepPlace(list, st.sel, () => (list.innerHTML = html));
    ui.html = html;
  }
  const cur = ui.list.querySelector('[aria-selected="true"]');
  if (cur) ui.input.setAttribute('aria-activedescendant', cur.id);
  else ui.input.removeAttribute('aria-activedescendant');
  if (st.sel !== ui.sel) cur?.scrollIntoView({ block: 'nearest' });
  ui.sel = st.sel;
  paintPreview(st, snap);
}

function paintPreview(st: SearchState, snap: Snapshot): void {
  if (!ui) return;
  const f = selected(st);
  if (f && ui.around?.key !== f.hit.key) {
    const { key, itemId, sessionId } = f.hit;
    ui.around = { key, items: null };
    if (itemId) {
      void window.inbox.getAround(sessionId, itemId).then((items) => {
        if (ui?.around?.key !== key) return; // the selection moved on
        ui.around.items = items;
        paint();
      }).catch(console.error);
    }
  }
  const html = f ? previewHtml(f.hit, f.group, ui.around?.items ?? null, snap) : `<p class="ph">${PLACEHOLDER}</p>`;
  if (html === ui.prevHtml) return;
  ui.prev.innerHTML = html;
  ui.prevHtml = html;
  const words = queryWords(st.query);
  const txt = ui.prev.querySelector('.target .txt');
  if (!txt) return;
  const walk = document.createTreeWalker(txt, NodeFilter.SHOW_TEXT), nodes: Text[] = [];
  while (walk.nextNode()) nodes.push(walk.currentNode as Text);
  for (const n of nodes) markText(n, words);
}

/** One item of the preview, drawn the way the thread draws it, without its buttons: the preview only reads. */
function itemHtml(i: ThreadItem, target: boolean): string {
  const cls = `${i.kind === 'user' ? ' me' : ''}${target ? ' target' : ''}`;
  if (i.kind !== 'user' && i.kind !== 'agent') return `<div class="receipt${cls}" data-item="${esc(i.id)}">${esc(i.text)}</div>`;
  const who = i.kind === 'user' ? 'You' : 'Claude';
  return `<div class="m${cls}" data-item="${esc(i.id)}"><div class="meta"><span>${who}, ${hhmm(i.ts)}</span></div><div class="txt md">${renderMarkdown(i.text)}</div></div>`;
}

function previewHtml(hit: SearchHit, group: SearchGroup, items: ThreadItem[] | null, snap: Snapshot): string {
  const s = snap.sessions.find((x) => x.id === group.sessionId), name = s?.name ?? group.sessionId;
  const label = getMachineLabel(group.machine, snap);
  const head = `<div class="ph">${where(s ?? ({ machine: group.machine } as Session), label)}<b>${esc(name)}</b>`
    + `${group.removed ? '<span class="tag rm">Removed</span>' : ''}<span>${esc(label)} · ${hhmm(hit.ts)}</span></div>`;
  // The items around it once getAround is back; until then, or for a transcript hit, the hit's own snippet
  const body = items?.length
    ? items.map((i) => itemHtml(i, i.id === hit.itemId)).join('')
    : `<div class="m target" data-item="${esc(hit.key)}"><div class="txt">${esc(hit.snippet.text)}</div></div>`;
  return `${head}${body}<div><button type="button" class="chip pri" data-open>Open ${esc(name)} ↵</button></div>`;
}

registerView('search', (root) => {
  if (!ui || !root.contains(ui.box)) build(root);
  const t = trashedOf(snapshot());
  if (t !== ui!.trashed) {
    ui!.trashed = t;
    refresh(); // a restore or a removal: the Removed tags change
  }
  paint();
});

onChange(() => paint());
