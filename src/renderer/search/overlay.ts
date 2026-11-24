// The ⇧⌘F search overlay (spec 5.1)
import type { SearchState } from './state.js';
import { getState, onChange, setQuery, setFilters, setSel, setOrigin, stop, resume, refresh, expandMore, rows as buildRows, move } from './state.js';
import { renderResults, filterRow } from './results.js';
import { openHit } from './find.js';
import { openSearchView } from './view.js';
import { snapshot } from '../router.js';
import { queryWords } from '../../shared/search-match.js';
import { DEFAULT_FILTERS } from '../../shared/search.js';
import type { Snapshot } from '../../shared/types.js';
import { keyOf } from '../keys.js';

let overlay: {
  wrap: HTMLElement;
  input: HTMLInputElement;
  list: HTMLElement;
  back: Element | null;
  filters: string; // the filter row's last HTML, so it is only rebuilt when it changes
  trashed: string; // the trashed session ids, to search again after a restore or a removal
  unlisten: () => void;
} | null = null;

const trashedOf = (s: Snapshot): string => s.sessions.filter((x) => x.trashedAt != null).map((x) => x.id).join(' ');

function close(restore = true): void {
  if (!overlay) return;
  const { wrap, back, unlisten } = overlay;
  overlay = null;
  unlisten();
  // Stop running search but keep results/query for reopening (spec 5.11)
  stop();
  wrap.remove();
  if (restore && back instanceof HTMLElement && back.isConnected) back.focus();
}

/** A selector that finds the same filter control after the row is rebuilt. */
function controlOf(el: Element | null): string | null {
  if (!(el instanceof HTMLElement)) return null;
  if (el.dataset.filter) return `[data-filter="${el.dataset.filter}"]`;
  if (el.dataset.where) return `[data-where="${el.dataset.where}"]`;
  return null;
}

function paint(): void {
  if (!overlay) return;
  const st = getState();
  const snap = snapshot();

  const machines = snap.machines.map(m => ({ id: m.id, label: m.label }));
  const filterHTML = filterRow(st.filters, machines, { transcripts: false }); // R3: transcripts hidden in Stage 1
  if (filterHTML !== overlay.filters) {
    const pal = overlay.wrap.querySelector('.pal')!;
    const old = pal.querySelector('.filters');
    const focused = old?.contains(document.activeElement) ? controlOf(document.activeElement) : null;
    old?.remove();
    pal.querySelector('.field')!.insertAdjacentHTML('afterend', filterHTML);
    overlay.filters = filterHTML;
    if (focused) pal.querySelector<HTMLElement>(`.filters ${focused}`)?.focus();
  }

  // renderResults returns count + mstrip + rows
  overlay.list.innerHTML = renderResults('full', st, snap);
  updateSelection(st);
}

function updateSelection(st: SearchState): void {
  if (!overlay) return;
  const rows = overlay.list.querySelectorAll<HTMLElement>('[role=option]');
  rows.forEach((r, i) => {
    // The See all row is selected when sel === null (spec 5.1)
    const key = r.dataset.key;
    r.setAttribute('aria-selected', String(key === 'see-all' ? st.sel === null : key === st.sel));
    r.id = `r-${i}`;
  });

  const selected = overlay.list.querySelector('[aria-selected="true"]');
  if (selected) {
    selected.scrollIntoView({ block: 'nearest' });
    overlay.input.setAttribute('aria-activedescendant', selected.id);
  } else {
    overlay.input.removeAttribute('aria-activedescendant');
  }
}

/** Tab and Shift+Tab go round the dialog's controls and never leave it. */
function trapTab(e: KeyboardEvent): void {
  if (!overlay) return;
  const all = [...overlay.wrap.querySelectorAll<HTMLElement>('.pal input, .pal select, .pal button')]
    .filter((el) => !(el as HTMLButtonElement).disabled && el.offsetParent !== null);
  if (all.length === 0) return;
  const i = all.indexOf(document.activeElement as HTMLElement);
  const next = e.shiftKey ? (i <= 0 ? all.length - 1 : i - 1) : (i + 1) % all.length;
  all[next].focus();
}

function handleKeydown(e: KeyboardEvent): void {
  if (!overlay) return;
  const k = keyOf(e);
  const inField = e.target === overlay.input;

  if (k === 'escape') {
    e.preventDefault();
    close();
  } else if (k === 'cmd+enter') {
    e.preventDefault();
    handleEnter(true);
  } else if (k === 'tab' || k === 'shift+tab') {
    e.preventDefault();
    trapTab(e);
  } else if (inField && (k === 'down' || k === 'up')) {
    e.preventDefault();
    const st = getState();
    const allRows = buildRows(st.results ?? { id: st.id, groups: [], removedHits: 0, capped: false, machines: {} }, st.expanded, 'full');
    setSel(move(st.sel, k === 'down' ? 1 : -1, allRows));
  } else if (inField && k === 'enter') {
    e.preventDefault();
    handleEnter(false);
  }
}

function handleEnter(cmdEnter: boolean): void {
  const st = getState();

  // ⌘↵ always opens Search view; Enter on the See all row (sel === null) too
  if (cmdEnter || st.sel === null) {
    close();
    openSearchView();
    return;
  }

  // Enter on a hit
  if (st.results) {
    for (const group of st.results.groups) {
      const hit = group.hits.find(h => h.key === st.sel);
      if (hit) {
        const words = queryWords(st.query);
        close();
        openHit(hit, group, words, 'overlay');
        return;
      }
    }
  }

  // Enter on an "N more" row
  if (st.sel.startsWith('more-')) expandMore(st.sel.slice('more-'.length), 'full');
}

function handleClick(e: MouseEvent): void {
  const target = e.target as HTMLElement;

  // Click on a row: See all, a hit or "N more"
  const row = target.closest<HTMLElement>('[role=option]');
  if (row) {
    if (row.dataset.key === 'see-all') {
      setSel(null);
      handleEnter(false);
    } else if (row.dataset.hit) {
      setSel(row.dataset.hit);
      handleEnter(false);
    } else if (row.dataset.expand) {
      expandMore(row.dataset.expand, 'full');
    }
    return;
  }

  // Click on filter controls
  const whereBtn = target.closest<HTMLElement>('[data-where]');
  if (whereBtn) {
    const where = whereBtn.dataset.where as 'all' | 'local' | 'remote';
    setFilters({ where });
    return;
  }

  const filterCheck = target as HTMLInputElement;
  if (filterCheck.type === 'checkbox') {
    if (filterCheck.dataset?.filter === 'messages') {
      setFilters({ messages: filterCheck.checked });
    } else if (filterCheck.dataset?.filter === 'removed') {
      setFilters({ removed: filterCheck.checked });
    }
    return;
  }

  if (target.dataset.clearFilters !== undefined) {
    setFilters({ ...DEFAULT_FILTERS });
    return;
  }

  // Restore buttons ([data-restore]) are handled by trash.ts's window click listener (agent.restore); the
  // Snapshot that follows runs the search again.

  if (target.dataset.includeRemoved !== undefined) {
    setFilters({ removed: true });
    return;
  }

  if (target.dataset.toggleRemoved !== undefined) {
    setFilters({ removed: !getState().filters.removed });
  }
}

/**
 * Opens the search overlay with an optional initial query.
 * (Focusing the Search view's field when it shows is Task 7's.)
 */
export function openSearchOverlay(query?: string): void {
  const back = overlay?.back ?? document.activeElement;
  if (overlay) close(false);

  const wrap = document.createElement('div');
  wrap.className = 'pal-wrap srch';
  wrap.setAttribute('data-act', 'scrim');

  wrap.innerHTML = `
    <div class="pal" role="dialog" aria-label="Search all sessions">
      <div class="field">
        <input type="text" role="combobox" aria-expanded="true" aria-controls="res" aria-autocomplete="list" autocomplete="off" spellcheck="false" placeholder="Search all sessions">
        <span class="sc">⇧⌘F</span>
      </div>
      <div class="pal-list" id="res" role="listbox" aria-label="Search results"></div>
      <div class="pfoot">
        <span><kbd>↑</kbd> <kbd>↓</kbd> move</span>
        <span><kbd>↵</kbd> open</span>
        <span><kbd>⌘↵</kbd> Search view</span>
        <span><kbd>Tab</kbd> filters</span>
        <span><kbd>Esc</kbd> close</span>
        <span class="sp"></span>
        <span>Messages and transcripts</span>
      </div>
    </div>
  `;

  const input = wrap.querySelector('input')!;
  const list = wrap.querySelector<HTMLElement>('.pal-list')!;

  const offChange = onChange(() => paint());
  const offSnap = window.inbox.onSnapshot((s) => {
    if (!overlay) return;
    const t = trashedOf(s);
    if (t !== overlay.trashed) {
      overlay.trashed = t;
      refresh();
    }
  });
  overlay = { wrap, input, list, back, filters: '', trashed: trashedOf(snapshot()), unlisten: () => { offChange(); offSnap(); } };

  setOrigin('overlay');

  // Set initial query if provided, otherwise restore previous state (searching again if it was cut short)
  if (query !== undefined) setQuery(query);
  else resume();
  input.value = getState().query;

  input.addEventListener('input', () => {
    setQuery(input.value);
  });

  wrap.addEventListener('keydown', handleKeydown);
  // The field keeps focus when a result is clicked; a mousedown on the scrim closes
  list.addEventListener('mousedown', (e) => e.preventDefault());
  wrap.addEventListener('mousedown', (e) => {
    if (e.target === wrap) close();
  });

  wrap.addEventListener('click', handleClick);
  // Selects report their new value on change, not click
  wrap.addEventListener('change', (e) => {
    const sel = e.target as HTMLSelectElement;
    if (sel.dataset?.filter === 'machine') setFilters({ machine: sel.value as any });
    else if (sel.dataset?.filter === 'since') setFilters({ since: sel.value as any });
  });

  document.querySelector('.body')!.append(wrap);
  paint();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}
