// The ⇧⌘F search overlay (spec 5.1)
import type { SearchState } from './state.js';
import { getState, onChange, setQuery, setFilters, setSel, toggleExpanded, setOrigin, stop, rows as buildRows, move } from './state.js';
import { renderResults, filterRow } from './results.js';
import { openHit } from './find.js';
import { openSearchView } from './view.js';
import { snapshot } from '../router.js';
import { queryWords } from '../../shared/search-match.js';
import { keyOf } from '../keys.js';

let overlay: {
  wrap: HTMLElement;
  input: HTMLInputElement;
  list: HTMLElement;
  back: Element | null;
  unlisten: () => void;
} | null = null;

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

function paint(): void {
  if (!overlay) return;
  const st = getState();
  const snap = snapshot();

  // Render components
  const machines = snap.machines.map(m => ({ id: m.id, label: m.label }));
  const filterHTML = filterRow(st.filters, machines, { transcripts: false }); // R3: transcripts hidden in Stage 1
  const resultsHTML = renderResults('full', st, snap);

  const pal = overlay.wrap.querySelector('.pal')!;
  const field = pal.querySelector('.field')!;

  // Remove old filters
  const oldFilters = pal.querySelector('.filters');
  if (oldFilters) oldFilters.remove();

  // Insert filters after field
  field.insertAdjacentHTML('afterend', filterHTML);

  // Update list content (renderResults returns count + mstrip + rows)
  overlay.list.innerHTML = resultsHTML;

  // Update selection
  updateSelection(st);
}

function updateSelection(st: SearchState): void {
  if (!overlay) return;
  const rows = overlay.list.querySelectorAll<HTMLElement>('[role=option]');
  rows.forEach((r, i) => {
    // See-all row is selected when sel === null (spec 5.1)
    const isSeeAll = r.classList.contains('seeall');
    const key = r.dataset.hit || r.dataset.expand;
    const isSelected = isSeeAll ? st.sel === null : key === st.sel;
    r.setAttribute('aria-selected', String(isSelected));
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

function handleKeydown(e: KeyboardEvent): void {
  if (!overlay) return;
  const k = keyOf(e);

  if (k === 'escape') {
    e.preventDefault();
    close();
  } else if (k === 'down' || k === 'up') {
    e.preventDefault();
    const st = getState();
    const allRows = buildRows(st.results ?? { id: st.id, groups: [], removedHits: 0, capped: false, machines: {} }, st.expanded, 'full');
    // The overlay keeps the See all row as sel === null; move() names it 'see-all'
    const next = move(st.sel ?? 'see-all', k === 'down' ? 1 : -1, allRows);
    setSel(next === 'see-all' ? null : next);
  } else if (k === 'enter' || k === 'cmd+enter') {
    e.preventDefault();
    handleEnter(k === 'cmd+enter');
  } else if (k === 'tab') {
    e.preventDefault();
    // Focus first filter control
    const firstFilter = overlay.wrap.querySelector<HTMLElement>('.filters select, .filters button');
    if (firstFilter) firstFilter.focus();
  }
}

function handleEnter(cmdEnter: boolean): void {
  const st = getState();

  // ⌘↵ always opens Search view
  if (cmdEnter) {
    close();
    openSearchView();
    return;
  }

  // Enter on see-all row (sel === null means see-all is selected)
  if (st.sel === null) {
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

  // Enter on "N more" row
  if (st.sel.startsWith('more-')) {
    const groupIdx = parseInt(st.sel.split('-')[1], 10);
    if (st.results && st.results.groups[groupIdx]) {
      toggleExpanded(st.results.groups[groupIdx].sessionId);
    }
  }
}

function handleClick(e: MouseEvent): void {
  const target = e.target as HTMLElement;

  // Click on row (hit or see-all)
  const row = target.closest<HTMLElement>('[role=option]');
  if (row) {
    // See-all row: set sel to null; hits/more: set to their key
    if (row.classList.contains('seeall')) {
      setSel(null);
      handleEnter(false);
      return;
    }

    const key = row.dataset.hit;
    if (key) {
      setSel(key);
      handleEnter(false);
      return;
    }

    // "N more" button
    if (row.dataset.expand) {
      toggleExpanded(row.dataset.expand);
      return;
    }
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

  // Clear filters
  if (target.dataset.clearFilters !== undefined) {
    setFilters({
      machine: 'all',
      where: 'all',
      since: 'any',
      messages: true,
      transcripts: true,
      toolOutput: false,
      removed: false,
    });
    return;
  }

  // Restore buttons ([data-restore]) are handled by trash.ts's window click listener (agent.restore)

  // Include removed button
  if (target.dataset.includeRemoved !== undefined) {
    setFilters({ removed: true });
    return;
  }

  // Toggle removed button
  if (target.dataset.toggleRemoved !== undefined) {
    const st = getState();
    setFilters({ removed: !st.filters.removed });
    return;
  }

  // Click on scrim (background)
  if (target === overlay?.wrap) {
    close();
  }
}

/**
 * Opens the search overlay with an optional initial query.
 * With the Search view showing, focuses its field instead (spec 5.1).
 */
export function openSearchOverlay(query?: string): void {
  // If Search view is showing, focus its field instead
  // (This will be implemented in Task 7, for now just open overlay)

  const back = overlay?.back ?? document.activeElement;
  if (overlay) close(false);

  const wrap = document.createElement('div');
  wrap.className = 'pal-wrap';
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

  const unlisten = onChange(() => paint());
  overlay = { wrap, input, list, back, unlisten };

  setOrigin('overlay');

  // Set initial query if provided, otherwise restore previous state
  const st = getState();
  if (query !== undefined) {
    setQuery(query);
  }
  input.value = st.query;

  input.addEventListener('input', () => {
    setQuery(input.value);
  });

  input.addEventListener('keydown', handleKeydown);

  wrap.addEventListener('mousedown', (e) => {
    // Keep focus in input
    if (e.target !== input) {
      e.preventDefault();
    }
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
