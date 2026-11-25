import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { SearchResults, SearchGroup, SearchHit, SearchEvent } from '../../../src/shared/search.js';
import { rows, move, rememberPure as remember, setSearch, getState, onChange, type Row } from '../../../src/renderer/search/state.js';
import { DEFAULT_FILTERS } from '../../../src/shared/search.js';

describe('search state pure functions', () => {
  describe('rows', () => {
    const mockGroup = (sessionId: string, hitCount: number): SearchGroup => ({
      sessionId,
      machine: 'local',
      removed: false,
      best: 10,
      latest: Date.now(),
      hits: Array.from({ length: hitCount }, (_, i) => ({
        key: `${sessionId}-hit-${i}`,
        sessionId,
        machine: 'local',
        source: 'message' as const,
        role: 'you' as const,
        ts: Date.now() - i * 1000,
        score: 10 - i,
        snippet: { text: 'test', ranges: [], before: false, after: false },
        itemId: `item-${i}`,
      })),
    });

    it('respects hits-per-group counts for full form (3 hits)', () => {
      const results: SearchResults = {
        id: 1,
        groups: [mockGroup('session1', 5)],
        removedHits: 0,
        capped: false,
        machines: {},
      };
      const r = rows(results, new Set(), 'full');

      // Should have: see-all, head, 3 hits, more (2 more available)
      expect(r.length).toBe(6);
      expect(r[0].type).toBe('see-all');
      expect(r[1].type).toBe('head');
      expect(r[2].type).toBe('hit');
      expect(r[3].type).toBe('hit');
      expect(r[4].type).toBe('hit');
      expect(r[5].type).toBe('more');
    });

    it('the Search view\'s full form has no See all row: null is no selection, and ↓ goes to the first hit', () => {
      const results: SearchResults = { id: 1, groups: [mockGroup('session1', 2)], removedHits: 0, capped: false, machines: {} };
      const r = rows(results, new Set(), 'full', false);
      expect(r.map((x) => x.type)).toEqual(['head', 'hit', 'hit']);
      expect(move(null, 1, r)).toBe('session1-hit-0');
      expect(move('session1-hit-1', 1, r)).toBe('session1-hit-0');
    });

    it('shows more row when hits exceed per-group limit', () => {
      const results: SearchResults = {
        id: 1,
        groups: [mockGroup('session1', 6)],
        removedHits: 0,
        capped: false,
        machines: {},
      };
      const r = rows(results, new Set(), 'full');

      // Should have: see-all, head, 3 hits, more (3 more available)
      expect(r.length).toBe(6);
      expect(r[5].type).toBe('more');
    });

    it('expands group when in expanded set', () => {
      const results: SearchResults = {
        id: 1,
        groups: [mockGroup('session1', 6)],
        removedHits: 0,
        capped: false,
        machines: {},
      };
      const expanded = new Set(['session1']);
      const r = rows(results, expanded, 'full');

      // Should show all 6 hits plus see-all and head
      expect(r.length).toBe(8);
      expect(r.filter(row => row.type === 'hit').length).toBe(6);
    });

    it('respects compact form limit (2 hits)', () => {
      const results: SearchResults = {
        id: 1,
        groups: [mockGroup('session1', 5)],
        removedHits: 0,
        capped: false,
        machines: {},
      };
      const r = rows(results, new Set(), 'compact');

      // Compact has no see-all row
      const hitRows = r.filter(row => row.type === 'hit');
      expect(hitRows.length).toBe(2);
    });

    it('respects flat form limit (1 hit)', () => {
      const results: SearchResults = {
        id: 1,
        groups: [mockGroup('session1', 5)],
        removedHits: 0,
        capped: false,
        machines: {},
      };
      const r = rows(results, new Set(), 'flat');

      const hitRows = r.filter(row => row.type === 'hit');
      expect(hitRows.length).toBe(1);
    });
  });

  describe('move', () => {
    const testRows: Row[] = [
      { type: 'see-all', key: 'see-all' },
      { type: 'head', key: 'head-0', groupIdx: 0 },
      { type: 'hit', key: 'hit-0-0', groupIdx: 0, hitIdx: 0 },
      { type: 'hit', key: 'hit-0-1', groupIdx: 0, hitIdx: 1 },
      { type: 'head', key: 'head-1', groupIdx: 1 },
      { type: 'hit', key: 'hit-1-0', groupIdx: 1, hitIdx: 0 },
    ];

    it('null is the See all row: down goes to the first hit, up wraps to the last', () => {
      expect(move(null, 1, testRows)).toBe('hit-0-0');
      expect(move(null, -1, testRows)).toBe('hit-1-0');
    });

    it('landing on the See all row gives null', () => {
      expect(move('hit-0-0', -1, testRows)).toBe(null);
    });

    it('skips header rows when moving down', () => {
      const next = move('see-all', 1, testRows);
      expect(next).toBe('hit-0-0');
    });

    it('skips header rows when moving up', () => {
      const prev = move('hit-1-0', -1, testRows);
      expect(prev).toBe('hit-0-1');
    });

    it('wraps to end when moving up from first', () => {
      const prev = move('see-all', -1, testRows);
      expect(prev).toBe('hit-1-0');
    });

    it('wraps to start (See all, null) when moving down from last', () => {
      const next = move('hit-1-0', 1, testRows);
      expect(next).toBe(null);
    });

    it('without a See all row, null goes to the first or last row', () => {
      const flat = testRows.slice(1);
      expect(move(null, 1, flat)).toBe('hit-0-0');
      expect(move(null, -1, flat)).toBe('hit-1-0');
    });
  });

  describe('remember', () => {
    it('adds query to front of recent list', () => {
      const recent = remember([], 'test query', 5);
      expect(recent).toEqual(['test query']);
    });

    it('deduplicates and moves existing query to front', () => {
      const recent = remember(['old', 'test', 'other'], 'test', 5);
      expect(recent).toEqual(['test', 'old', 'other']);
    });

    it('caps at max length', () => {
      const recent = remember(['a', 'b', 'c', 'd', 'e'], 'new', 5);
      expect(recent).toEqual(['new', 'a', 'b', 'c', 'd']);
      expect(recent.length).toBe(5);
    });

    it('does not add empty queries', () => {
      const recent = remember(['test'], '', 5);
      expect(recent).toEqual(['test']);
    });

    it('trims whitespace before deduplication', () => {
      const recent = remember(['test'], '  test  ', 5);
      expect(recent).toEqual(['test']);
    });
  });

  describe('rows with more', () => {
    it('includes more row when hits exceed limit', () => {
      const mockGroup: SearchGroup = {
        sessionId: 'session1',
        machine: 'local',
        removed: false,
        best: 10,
        latest: Date.now(),
        hits: Array.from({ length: 5 }, (_, i) => ({
          key: `hit-${i}`,
          sessionId: 'session1',
          machine: 'local',
          source: 'message' as const,
          role: 'you' as const,
          ts: Date.now(),
          score: 10,
          snippet: { text: 'test', ranges: [], before: false, after: false },
          itemId: `item-${i}`,
        })),
      };

      const results: SearchResults = {
        id: 1,
        groups: [mockGroup],
        removedHits: 0,
        capped: false,
        machines: {},
      };

      const r = rows(results, new Set(), 'full');
      const moreRow = r.find(row => row.type === 'more');

      expect(moreRow).toBeDefined();
      expect(moreRow?.type).toBe('more');
      if (moreRow?.type === 'more') {
        expect(moreRow.remaining).toBe(2); // 5 total, showing 3
      }
    });
  });
});

// `%` in quick open types the words and the filters together (search spec 5.1). Outside a window the IPC is the
// state's own empty stub, so this checks the state, not a search.
describe('setSearch', () => {
  it('sets the filters and the query, and searches once, 150 ms later', async () => {
    vi.useFakeTimers();
    try {
      const ids: number[] = [];
      const off = onChange((st) => { if (st.results) ids.push(st.results.id); });
      const filters = { ...DEFAULT_FILTERS, machine: 'build-box' };
      setSearch('rat', filters);
      setSearch('rate', filters);
      filters.machine = 'local'; // the state keeps its own copy
      expect(getState()).toMatchObject({ query: 'rate', filters: { ...DEFAULT_FILTERS, machine: 'build-box' }, results: null });
      await vi.advanceTimersByTimeAsync(149);
      expect(ids).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(ids).toEqual([getState().id]);
      off();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('stop', () => {
  // MOCK: window.inbox is a stub of the search IPC (search, cancelSearch, onSearchEvent); the real one is
  // Core or FakeCore over Electron IPC. state.ts subscribes at import, so each test re-imports it.
  const hit = (sessionId: string, key: string): SearchHit => ({
    key, sessionId, machine: 'local', source: 'message', role: 'you', ts: 1, score: 1,
    snippet: { text: 'migration', ranges: [[0, 9]], before: false, after: false }, itemId: key,
  });
  let emit: (e: SearchEvent) => void;
  let inbox: { search: ReturnType<typeof vi.fn>; cancelSearch: ReturnType<typeof vi.fn>; onSearchEvent: (cb: (e: SearchEvent) => void) => void };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    inbox = {
      search: vi.fn(async (id: number): Promise<SearchResults> => ({
        id, groups: [{ sessionId: 's1', machine: 'local', removed: false, best: 1, latest: 1, hits: [hit('s1', 'h1')] }],
        removedHits: 0, capped: false, machines: {},
      })),
      cancelSearch: vi.fn(async () => {}),
      onSearchEvent: (cb) => { emit = cb; },
    };
    (globalThis as { window?: unknown }).window = { inbox };
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as { window?: unknown }).window;
  });

  it('drops events for the stopped search, keeps query, filters and sel, and cancels it', async () => {
    const st = await import('../../../src/renderer/search/state.js');
    st.setQuery('migration');
    await vi.advanceTimersByTimeAsync(150);
    expect(inbox.search).toHaveBeenCalledTimes(1);
    const n = inbox.search.mock.calls[0][0] as number;
    expect(st.getState().results?.id).toBe(n);
    st.setSel('h1');

    const before = st.getState();
    const query = before.query, filters = { ...before.filters }, sel = before.sel, results = before.results;
    st.stop();

    expect(inbox.cancelSearch).toHaveBeenCalledWith(n);
    emit({ id: n, machine: 'local', hits: [hit('s2', 'late')], removedHits: 0, status: { state: 'done', n: 1 } });
    const after = st.getState();
    expect(after.results).toBe(results);
    expect(after.results?.groups.map((g) => g.sessionId)).toEqual(['s1']);
    expect(after.query).toBe(query);
    expect(after.filters).toEqual(filters);
    expect(after.sel).toBe(sel);
  });

  it('a filter set while the typed query waits searches once, with both: the pending debounce goes', async () => {
    const st = await import('../../../src/renderer/search/state.js');
    st.setQuery('migration');
    st.setFilters({ removed: true }); // before the 150 ms debounce
    await vi.advanceTimersByTimeAsync(500);
    expect(inbox.search).toHaveBeenCalledTimes(1);
    expect(inbox.search.mock.calls[0].slice(1)).toEqual(['migration', expect.objectContaining({ removed: true })]);
  });

  it('type, stop before the search runs, reopen: resume() searches the new query', async () => {
    const st = await import('../../../src/renderer/search/state.js');
    st.setQuery('migration');
    await vi.advanceTimersByTimeAsync(150);
    expect(inbox.search).toHaveBeenCalledTimes(1);

    st.setQuery('database'); // Esc before the 150 ms debounce
    st.stop();
    await vi.advanceTimersByTimeAsync(500);
    expect(inbox.search).toHaveBeenCalledTimes(1);

    st.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(inbox.search).toHaveBeenCalledTimes(2);
    expect(inbox.search.mock.calls[1][1]).toBe('database');
    expect(st.getState().results?.id).toBe(inbox.search.mock.calls[1][0]);
  });

  it('resume() after a finished search does not search again, over two close and reopen cycles', async () => {
    const st = await import('../../../src/renderer/search/state.js');
    st.setQuery('migration');
    await vi.advanceTimersByTimeAsync(150);
    for (let i = 0; i < 2; i++) {
      st.stop(); // the previous stop() bumped state.id, so the finished results' id no longer matches it
      st.resume();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(inbox.search).toHaveBeenCalledTimes(1);
  });

  it('a search after stop() still merges its events', async () => {
    const st = await import('../../../src/renderer/search/state.js');
    st.setQuery('migration');
    await vi.advanceTimersByTimeAsync(150);
    st.stop();
    st.refresh();
    await vi.advanceTimersByTimeAsync(0);
    const m = inbox.search.mock.calls[1][0] as number;
    emit({ id: m, machine: 'local', hits: [hit('s2', 'late')], removedHits: 0, status: { state: 'done', n: 1 } });
    expect(st.getState().results?.groups.map((g) => g.sessionId).sort()).toEqual(['s1', 's2']);
  });

  it('stop() while the previous search is being cancelled: the new search is never sent', async () => {
    const st = await import('../../../src/renderer/search/state.js');
    let release!: () => void;
    st.setQuery('migration');
    await vi.advanceTimersByTimeAsync(150);
    inbox.cancelSearch.mockImplementationOnce(() => new Promise<void>((r) => { release = r; }));
    st.setQuery('database');
    await vi.advanceTimersByTimeAsync(150); // search() is now awaiting cancelSearch(id - 1)
    st.stop();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(inbox.search).toHaveBeenCalledTimes(1);
  });

  it('an event Core sends inside start(), before the results land (a machine with no runner), is merged when they do', async () => {
    const st = await import('../../../src/renderer/search/state.js');
    const failed = { state: 'failed', n: 0, error: 'This machine has no connection.' } as const;
    inbox.search.mockImplementationOnce(async (id: number): Promise<SearchResults> => {
      emit({ id, machine: 'build-box', hits: [], removedHits: 0, status: failed }); // over IPC this lands first
      return {
        id, groups: [{ sessionId: 's1', machine: 'local', removed: false, best: 1, latest: 1, hits: [hit('s1', 'h1')] }], removedHits: 0, capped: false,
        machines: { local: { state: 'done', n: 1 }, 'build-box': { state: 'searching', n: 0, done: 0, total: null } },
      };
    });
    st.setQuery('migration');
    await vi.advanceTimersByTimeAsync(150);
    expect(st.getState().results?.machines['build-box']).toEqual(failed);
    // The next search starts with nothing held over
    st.setQuery('database');
    await vi.advanceTimersByTimeAsync(150);
    expect(st.getState().results?.machines).toEqual({});
  });

  it('expandMore shows the whole group and selects its first new hit', async () => {
    const st = await import('../../../src/renderer/search/state.js');
    inbox.search.mockImplementationOnce(async (id: number): Promise<SearchResults> => ({
      id, groups: [{ sessionId: 's1', machine: 'local', removed: false, best: 1, latest: 1, hits: ['a', 'b', 'c', 'd', 'e'].map((k) => hit('s1', k)) }],
      removedHits: 0, capped: false, machines: {},
    }));
    st.setQuery('migration');
    await vi.advanceTimersByTimeAsync(150);
    const more = st.rows(st.getState().results!, st.getState().expanded, 'full').find((r) => r.type === 'more')!;
    expect(more.key).toBe('more-s1');
    st.setSel(more.key);
    st.expandMore('s1', 'full');
    expect(st.getState().sel).toBe('d');
    expect(st.rows(st.getState().results!, st.getState().expanded, 'full').some((r) => r.type === 'more')).toBe(false);
  });
});
