// The search state, shared by the overlay, the Search view, the sidebar field and quick open.
import type { SearchFilters, SearchResults, SearchEvent, SearchGroup, SearchHit } from '../../shared/search.js';
import { DEFAULT_FILTERS, mergeEvent } from '../../shared/search.js';
import { queryWords } from '../../shared/search-match.js';

const DEBOUNCE_MS = 150;
const RECENT_MAX = 5;
const STORAGE_KEY = 'switchboard.recentSearches';

export type SearchForm = 'full' | 'compact' | 'flat';

export type Row =
  | { type: 'see-all'; key: string }
  | { type: 'head'; key: string; groupIdx: number }
  | { type: 'hit'; key: string; groupIdx: number; hitIdx: number }
  | { type: 'more'; key: string; groupIdx: number; remaining: number };

export interface SearchState {
  id: number;
  query: string;
  filters: SearchFilters;
  results: SearchResults | null;
  sel: string | null; // hit key, or null for the field or See all row
  expanded: Set<string>; // session IDs with expanded "N more" rows
  origin: 'overlay' | 'view' | 'sidebar' | 'quick' | null;
}

// Module-level state
let state: SearchState = {
  id: 0,
  query: '',
  filters: { ...DEFAULT_FILTERS },
  results: null,
  sel: null,
  expanded: new Set(),
  origin: null,
};

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
// Set when stop() cut a search short (pending, in flight or still streaming): the results don't match the query
let stale = false;
// The id of the search whose results haven't landed yet, or null
let inflight: number | null = null;
const listeners: Array<(st: SearchState) => void> = [];

// IPC accessors; outside the window (unit tests) there is no window.inbox
const ipc = {
  search: async (id: number, query: string, filters: SearchFilters): Promise<SearchResults> => {
    if (typeof window !== 'undefined' && window.inbox?.search) {
      return window.inbox.search(id, query, filters);
    }
    // Stub: returns empty results
    return {
      id,
      groups: [],
      removedHits: 0,
      capped: false,
      machines: {},
    };
  },
  cancelSearch: async (id: number): Promise<void> => {
    if (typeof window !== 'undefined' && window.inbox?.cancelSearch) {
      return window.inbox.cancelSearch(id);
    }
  },
  onSearchEvent: (cb: (e: SearchEvent) => void): void => {
    if (typeof window !== 'undefined' && window.inbox?.onSearchEvent) {
      window.inbox.onSearchEvent(cb);
    }
  },
};

// Which sessions are in the Trash, for the groups transcript events add (the router sets it from the Snapshot)
let removedOf: (sessionId: string) => boolean = () => false;
export function setRemovedOf(f: (sessionId: string) => boolean): void {
  removedOf = f;
}

// Listen for search events
ipc.onSearchEvent((e: SearchEvent) => {
  // e.id must also be the live id: stop() bumps state.id but keeps results (whose id is the stopped search)
  if (e.id === state.id && state.results && state.results.id === e.id) {
    state.results = mergeEvent(state.results, e, state.sel ?? undefined, removedOf);
    notify();
  }
});

function notify(): void {
  for (const cb of listeners) {
    cb(state);
  }
}

export function getState(): SearchState {
  return state;
}

export function onChange(cb: (st: SearchState) => void): () => void {
  listeners.push(cb);
  return () => {
    const idx = listeners.indexOf(cb);
    if (idx >= 0) listeners.splice(idx, 1);
  };
}

export function setQuery(q: string): void {
  state.query = q;
  state.sel = null;
  notify();

  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }

  if (!q.trim()) {
    state.results = null;
    notify();
    return;
  }

  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void search();
  }, DEBOUNCE_MS);
}

export function setFilters(patch: Partial<SearchFilters>): void {
  state.filters = { ...state.filters, ...patch };
  // This search has the query too: a debounced one still pending would only run it again, and redraw the list
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = null;
  void search();
}

/** Sets the query and every filter at once, as `%` in quick open types both: one debounced search, not two. */
export function setSearch(q: string, filters: SearchFilters): void {
  state.filters = { ...filters };
  setQuery(q);
}

export function setSel(key: string | null): void {
  state.sel = key;
  notify();
}

export function toggleExpanded(sessionId: string): void {
  if (state.expanded.has(sessionId)) {
    state.expanded.delete(sessionId);
  } else {
    state.expanded.add(sessionId);
  }
  notify();
}

export function setOrigin(origin: SearchState['origin']): void {
  state.origin = origin;
  notify();
}

async function search(): Promise<void> {
  const id = ++state.id;
  const words = queryWords(state.query);

  if (words.length === 0) {
    state.results = null;
    notify();
    return;
  }

  stale = false;
  inflight = id;
  // Cancel previous search
  if (state.id > 1) {
    await ipc.cancelSearch(id - 1).catch(() => {
      // Ignore cancel errors
    });
  }
  // stop() or a newer search may have run during the await; then this one must not start
  if (id !== state.id) return;

  const results = await ipc.search(id, state.query, state.filters);
  if (inflight === id) inflight = null;

  if (results.id === state.id) {
    state.results = results;
    notify();
  }
}

export function stop(): void {
  // Stop the running search without clearing query/filters/results/selection
  const r = state.results;
  if (debounceTimer || (queryWords(state.query).length > 0 && (!r || inflight !== null || Object.values(r.machines).some((m) => m.state === 'searching')))) {
    stale = true;
  }
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }

  if (state.id > 0) {
    void ipc.cancelSearch(state.id).catch(() => {
      // Ignore
    });
    // Increment id so late events for the stopped search are dropped
    state.id++;
  }
  // Don't notify - no visible change, just stops the search
}

/** Re-runs the search if stop() cut it short, so a reopened surface shows results for its query. */
export function resume(): void {
  if (stale) refresh();
}

/** Runs the current query again (after a restore, say). */
export function refresh(): void {
  if (queryWords(state.query).length > 0) void search();
}

/** Expands a group's "N more" row and selects the first hit it shows. */
export function expandMore(sessionId: string, form: SearchForm): void {
  const g = state.results?.groups.find((x) => x.sessionId === sessionId);
  if (!g) return;
  state.expanded.add(sessionId);
  state.sel = g.hits[HITS_PER_GROUP[form]]?.key ?? state.sel;
  notify();
}

export function cancel(): void {
  stale = false;
  inflight = null;
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }

  if (state.id > 0) {
    void ipc.cancelSearch(state.id).catch(() => {
      // Ignore
    });
  }

  state = {
    id: 0,
    query: '',
    filters: { ...DEFAULT_FILTERS },
    results: null,
    sel: null,
    expanded: new Set(),
    origin: null,
  };
  notify();
}

// Recent searches (localStorage)
export function recent(): string[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function remember(q: string): void {
  if (typeof localStorage === 'undefined') return;
  const trimmed = q.trim();
  if (!trimmed) return;

  const list = recent();
  const updated = rememberPure(list, trimmed, RECENT_MAX);

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage errors
  }
}

// Pure function for testing
export function rememberPure(recent: string[], query: string, max: number): string[] {
  const trimmed = query.trim();
  if (!trimmed) return recent;

  const filtered = recent.filter(q => q !== trimmed);
  const updated = [trimmed, ...filtered];
  return updated.slice(0, max);
}

// Pure functions for building rows and navigation

const HITS_PER_GROUP: Record<SearchForm, number> = {
  full: 3,
  compact: 2,
  flat: 1,
};

/** `seeAll`: the overlay's "See all" row first; the Search view, which is full form too, has none. */
export function rows(results: SearchResults, expanded: Set<string>, form: SearchForm, seeAll = form === 'full'): Row[] {
  const allRows: Row[] = [];
  const perGroup = HITS_PER_GROUP[form];

  if (seeAll) {
    allRows.push({ type: 'see-all', key: 'see-all' });
  }

  for (let groupIdx = 0; groupIdx < results.groups.length; groupIdx++) {
    const group = results.groups[groupIdx];
    const isExpanded = expanded.has(group.sessionId);

    // Group header (not selectable)
    allRows.push({
      type: 'head',
      key: `head-${groupIdx}`,
      groupIdx,
    });

    // Hits
    const hitsToShow = isExpanded ? group.hits.length : Math.min(perGroup, group.hits.length);
    for (let hitIdx = 0; hitIdx < hitsToShow; hitIdx++) {
      const hit = group.hits[hitIdx];
      allRows.push({
        type: 'hit',
        key: hit.key,
        groupIdx,
        hitIdx,
      });
    }

    // More row if there are hidden hits
    if (!isExpanded && group.hits.length > perGroup) {
      allRows.push({
        type: 'more',
        key: `more-${group.sessionId}`,
        groupIdx,
        remaining: group.hits.length - perGroup,
      });
    }
  }

  return allRows;
}

// With a See all row first (the full form), null is that row: moving from null starts there, and landing on it gives null.
export function move(current: string | null, by: number, allRows: Row[]): string | null {
  if (allRows.length === 0) return null;

  // Selectable rows: see-all, hit, more
  const selectable = allRows.filter(r => r.type !== 'head');

  if (selectable.length === 0) return null;

  if (selectable[0].type === 'see-all') {
    const i = current === null ? 0 : selectable.findIndex(r => r.key === current);
    const next = selectable[((i < 0 ? 0 : i + by) % selectable.length + selectable.length) % selectable.length];
    return next.type === 'see-all' ? null : next.key;
  }

  // From null, go to first selectable
  if (current === null) {
    return by > 0 ? selectable[0].key : selectable[selectable.length - 1].key;
  }

  const idx = selectable.findIndex(r => r.key === current);
  if (idx < 0) return selectable[0].key;

  let nextIdx = idx + by;

  // Wrap around
  if (nextIdx < 0) {
    nextIdx = selectable.length - 1;
  } else if (nextIdx >= selectable.length) {
    nextIdx = 0;
  }

  return selectable[nextIdx].key;
}
