// The sidebar's search field (search spec 5.1), docked at the bottom of #side. It is built once, outside #side-list
// (which renderSidebar redraws), so a Snapshot never touches it. Typing turns #side-list into compact results,
// anchored to the field. ↑ ↓ preview the match in the main pane without marking it seen (ruling R1); Enter or a
// click opens it. Esc, emptying the field or Clear in the find bar brings the sections back as they were.
import type { SearchGroup, SearchHit, SearchResults } from '../../shared/search.js';
import type { Snapshot } from '../../shared/types.js';
import { queryWords } from '../../shared/search-match.js';
import { esc } from '../format.js';
import { keyOf } from '../keys.js';
import { mainView, navigate, previewing, snapshot, type View } from '../router.js';
import { renderSidebar } from '../views/sidebar.js';
import { clearFind, commitPreview, openHit } from './find.js';
import { filterChange, filterClick, filterRow, isDefaultFilters, keepPlace, renderResults, replaceFilters } from './results.js';
import { openSearchView } from './view.js';
import { expandMore, getState, move, onChange, recent, resume, rows, setQuery, setSel, stop } from './state.js';

const LENS = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="4.3" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.2 10.2l3.3 3.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const FUNNEL = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M2.5 3.5h11l-4.2 5v4l-2.6 1.2V8.5z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
const NONE: SearchResults = { id: 0, groups: [], removedHits: 0, capped: false, machines: {} };

let ui: { root: HTMLElement; list: HTMLElement; input: HTMLInputElement; tog: HTMLButtonElement; recent: HTMLElement; filters: string; recentHtml: string } | null = null;
let active = false; // #side-list shows the results in place of the sections
let saved = 0; // #side-list's scrollTop before the results, given back after
let back: View | null = null; // the main pane's view before the preview
let landed: SearchResults | null = null; // the results the best match was last previewed from
let showFilters = false;
let scrolled: string | null | undefined; // the selection last scrolled to: a streamed event doesn't scroll the list
let held = 0, heldFor: number | null = null; // the stack's top margin that keeps the selected row in place, and its results' id

const hitOf = (key: string | null): { hit: SearchHit; group: SearchGroup } | null => {
  for (const group of getState().results?.groups ?? []) {
    const hit = group.hits.find((h) => h.key === key);
    if (hit) return { hit, group };
  }
  return null;
};

/**
 * Whether the shared search still shows somewhere once a passing surface (the overlay, `%` in ⌘P) closes: the sidebar
 * field's results or the Search view. Then closing that surface mustn't stop it.
 */
export const searchShown = (): boolean => active || mainView()?.kind === 'search';

/** Called by renderSidebar: while the field searches, draws the results into #side-list and returns true. */
export function sideResults(list: HTMLElement, snap: Snapshot): boolean {
  list.classList.toggle('srch', active);
  if (!active) {
    list.removeAttribute('role');
    list.removeAttribute('aria-label');
    return false;
  }
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Search results');
  const st = getState(), id = st.results?.id ?? null;
  if (id !== heldFor) [held, heldFor] = [0, id]; // new results: anchored to the field again
  const up = keepPlace(list, st.sel, () => {
    list.innerHTML = `<div class="sstack">${renderResults('compact', st, snap, false)}</div>`; // anchored to the field
    if (held) (list.firstElementChild as HTMLElement).style.marginTop = `${held}px`;
  });
  // Rows streaming in below pushed the field-anchored stack up: hold its top where it was instead
  if (up > 0.5) {
    const stack = list.firstElementChild as HTMLElement;
    held = parseFloat(getComputedStyle(stack).marginTop) + up;
    stack.style.marginTop = `${held}px`;
  }
  for (const r of list.querySelectorAll('[role="option"]')) r.id = `s${r.id}`; // the overlay's and the view's rows are r-<i>
  const cur = list.querySelector('[aria-selected="true"]');
  if (cur) ui?.input.setAttribute('aria-activedescendant', cur.id);
  else ui?.input.removeAttribute('aria-activedescendant');
  if (cur && st.sel !== scrolled) cur.scrollIntoView({ block: 'nearest' });
  if (cur) scrolled = st.sel;
  return true;
}

/** Selects a row; a match previews in the main pane, which comes back to what it showed when the search ends. */
function select(key: string | null): void {
  setSel(key);
  const f = hitOf(key);
  if (!f) return;
  if (!previewing()) back = mainView();
  openHit(f.hit, f.group, queryWords(getState().query), 'sidebar');
}

/** Enter or a click: the match opens, and focus moves into its thread; an "N more" row expands. */
function open(key: string | null): void {
  if (key?.startsWith('more-')) return expandMore(key.slice('more-'.length), 'compact');
  if (!hitOf(key)) return;
  select(key);
  commitPreview();
  const msgs = document.querySelector<HTMLElement>('.main .msgs');
  if (!msgs) return;
  msgs.tabIndex = -1; // focusable for this focus only
  msgs.addEventListener('blur', () => msgs.removeAttribute('tabindex'), { once: true });
  msgs.focus({ preventScroll: true });
}

/** The previewed match goes, and the main pane shows what it did before. */
function unpreview(): void {
  if (!previewing()) return;
  clearFind(false);
  navigate(back ?? { kind: 'home' });
}

/** Esc, emptying the field, Clear in the find bar or ⌘↵: the sections come back as they were, the search stopped. */
export function endSideSearch(): void {
  if (!active || !ui) return;
  active = false;
  scrolled = undefined;
  ui.input.value = '';
  ui.input.setAttribute('aria-expanded', 'false');
  if ((previewing() ? back : mainView())?.kind !== 'search') stop(); // the Search view, showing or back, keeps it
  if (previewing()) unpreview();
  else renderSidebar(ui.list);
  ui.list.scrollTop = saved;
  paintField();
}

/** The Filters toggle (with the filter row under it) while there's a query, and the "Recent:" line while empty. */
function paintField(): void {
  if (!ui) return;
  const st = getState(), on = active && !!st.query.trim();
  ui.tog.parentElement!.hidden = !on;
  ui.tog.setAttribute('aria-pressed', String(showFilters));
  ui.tog.lastElementChild!.textContent = isDefaultFilters(st.filters) ? 'Filters' : 'Filters · on';
  const machines = snapshot()?.machines.map((m) => ({ id: m.id, label: m.label })) ?? [];
  const f = on && showFilters ? filterRow(st.filters, machines) : '';
  if (f !== ui.filters) {
    replaceFilters(ui.tog.parentElement!, f);
    ui.filters = f;
  }
  const rec = active ? [] : recent();
  const html = rec.length ? `Recent: ${rec.map((q) => `<button type="button" data-recent="${esc(q)}">${esc(q)}</button>`).join('')}` : '';
  ui.recent.classList.toggle('on', !!html);
  if (html !== ui.recentHtml) ui.recent.innerHTML = ui.recentHtml = html;
}

/** Runs q from the field: the first word typed switches the sidebar to the results. */
function search(q: string): void {
  if (!ui) return;
  if (!active && q.trim()) {
    saved = ui.list.scrollTop;
    active = true;
    landed = getState().results; // the last search's results aren't this one's: no preview from them
    ui.input.setAttribute('aria-expanded', 'true');
  }
  setQuery(q);
}

onChange((st) => {
  if (!ui) return;
  if (active && !st.query.trim()) return endSideSearch(); // emptied, here or on another surface
  paintField();
  if (!active) return;
  if (ui.input.value !== st.query && document.activeElement !== ui.input) ui.input.value = st.query; // another surface
  // New results from a query or a filter set here: the best match previews, unless the previewed one still
  // matches; with none, the preview goes
  if (st.results && st.results !== landed && ui.root.contains(document.activeElement)) {
    landed = st.results;
    if (!hitOf(st.sel)) {
      const first = rows(st.results, st.expanded, 'compact', false).find((r) => r.type === 'hit');
      if (first) return select(first.key);
      unpreview();
    }
  }
  renderSidebar(ui.list);
});

function build(): void {
  const side = document.getElementById('side')!, list = document.getElementById('side-list')!;
  const root = document.createElement('div');
  root.className = 'side-search srch';
  root.innerHTML = `<div class="ftog" hidden><button type="button" class="ftoggle" data-ftoggle aria-pressed="false">${FUNNEL}<span>Filters</span></button></div>`
    + `<div class="recentline"></div>`
    + `<div class="field">${LENS}<input type="text" role="combobox" aria-label="Search all sessions in the sidebar" aria-controls="side-list" aria-expanded="false" aria-autocomplete="list" autocomplete="off" spellcheck="false" placeholder="Search all sessions"></div>`;
  side.append(root);
  const input = root.querySelector('input')!;
  ui = { root, list, input, tog: root.querySelector('.ftoggle')!, recent: root.querySelector('.recentline')!, filters: '', recentHtml: '' };

  input.addEventListener('input', () => search(input.value));
  input.addEventListener('focus', () => {
    if (active) resume(); // another surface stopped it while the results stayed here
    paintField();
  });
  input.addEventListener('keydown', (e) => {
    const k = keyOf(e), st = getState();
    if (k === 'escape') {
      if (active) endSideSearch();
      else input.blur();
    } else if (k === 'cmd+enter') {
      endSideSearch();
      openSearchView();
    } else if (active && (k === 'down' || k === 'up')) select(move(st.sel, k === 'down' ? 1 : -1, rows(st.results ?? NONE, st.expanded, 'compact', false)));
    else if (active && k === 'enter') open(st.sel);
    else return;
    e.preventDefault();
  });
  root.addEventListener('mousedown', (e) => {
    if ((e.target as Element).closest('.recentline')) e.preventDefault(); // the field keeps focus
  });
  root.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-ftoggle]')) {
      showFilters = !showFilters;
      return paintField();
    }
    const rec = t.closest<HTMLElement>('[data-recent]');
    if (rec) {
      input.value = rec.dataset.recent!;
      return search(input.value);
    }
    filterClick(t);
  });
  root.addEventListener('change', (e) => filterChange(e.target as HTMLElement));
  // The results: the field keeps focus; a click on a match opens it
  list.addEventListener('mousedown', (e) => {
    if (active && (e.target as Element).closest('[role="option"]')) e.preventDefault();
  });
  list.addEventListener('click', (e) => {
    if (!active) return;
    const t = e.target as HTMLElement, row = t.closest<HTMLElement>('[role="option"]');
    if (row) return open(row.dataset.key ?? null);
    filterClick(t);
  });
  paintField();
}

build();
